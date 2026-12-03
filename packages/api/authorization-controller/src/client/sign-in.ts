/**
 * Reusable sign-in state for one offered flow. The store follows the
 * `authorization` Remote attempt for a single credential key: what the human
 * must read (notices with a page link and code), the question awaiting an
 * answer, the settled outcome, and sign-out. A configuration surface renders
 * these frames; the store owns no markup and no credential value.
 * @module @deepseek-ai/dsh-api-authorization-controller/client
 */

import type { RemoteResult, RemoteStreamHandle } from '@deepseek-ai/dsh-typert-protocol'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type {
  AuthorizationAttemptFrame, AuthorizationBeginRequest, AuthorizationFlowView, AuthorizationNotice,
  AuthorizationPromptId, AuthorizationPromptView,
} from '../types.ts'

/**
 * The `authorization` Remote methods this store calls. Matches the generated
 * namespace without importing it, so a consumer renders from the store without
 * loading the client gateway.
 */
export interface AuthorizationRemote {
  /** Offered flows that are registered now. */
  list(): Promise<RemoteResult<AuthorizationFlowView[]>>
  /**
   * Start one attempt and stream its frames.
   * @param request - the credential key and optional method.
   * @param signal - aborts this browser's attempt.
   */
  begin(request: AuthorizationBeginRequest, signal?: AbortSignal): RemoteStreamHandle<AuthorizationAttemptFrame, never>
  /**
   * Answer the open prompt.
   * @param key - credential key.
   * @param id - prompt id from the stream.
   * @param value - the typed or selected answer.
   */
  answer(key: string, id: AuthorizationPromptId, value: string): Promise<RemoteResult<void>>
  /**
   * Decline the open prompt.
   * @param key - credential key.
   * @param id - prompt id from the stream.
   */
  decline(key: string, id: AuthorizationPromptId): Promise<RemoteResult<void>>
  /**
   * Withdraw a running attempt.
   * @param key - credential key.
   */
  cancel(key: string): Promise<RemoteResult<void>>
  /**
   * Delete the stored credential.
   * @param key - credential key.
   */
  signOut(key: string): Promise<RemoteResult<void>>
}

/** The prompt an attempt is waiting on. */
export interface OpenSignInPrompt {
  /** The prompt id the Host minted for this attempt. */
  readonly id: AuthorizationPromptId
  /** The question as the browser renders it. */
  readonly prompt: AuthorizationPromptView
}

/** One flow's attempt as this browser started it. */
export type SignInAttempt =
  /** Streaming: what the human has been told so far and the question awaiting an answer. */
  | { readonly status: 'running'; readonly notices: readonly AuthorizationNotice[]; readonly prompt?: OpenSignInPrompt }
  /** Ended with the Host's diagnostic; cleared by the next start. */
  | { readonly status: 'failed'; readonly message: string }

/** What a surface renders a flow's sign-in from. */
export interface SignInState {
  /** `idle` until the first list, so an unopened surface fetches nothing. */
  readonly status: 'idle' | 'loading' | 'ready'
  /** The offered flow this store follows, from the latest successful list. */
  readonly flow: AuthorizationFlowView | undefined
  /** This browser's attempt for the flow, if any. */
  readonly attempt: SignInAttempt | undefined
  /** The latest refused list, answer, or sign-out, until the next success. */
  readonly error: string | null
}

/**
 * The flow key a provider card signs in with.
 * @param settingsNs - the card's settings namespace.
 * @param provider - the card's route id.
 * @returns the credential key the Host's flow writes.
 */
export function signInKey(settingsNs: string, provider: string): string {
  return `${settingsNs}/${provider}`
}

/** One flow's sign-in lifecycle. A surface mounts one store per key it renders. */
export class SignInStore {
  /** The snapshot the surface renders from. */
  readonly store: SnapshotStore<SignInState> = createSnapshotStore<SignInState>({
    status: 'idle', flow: undefined, attempt: undefined, error: null,
  })

  private running: AbortController | undefined
  /** Latest list wins; an older answer never overwrites a newer one. */
  private generation = 0

  /**
   * @param remote - the bound `authorization` namespace.
   * @param key - the credential key (`<scope>/<id>`) whose flow this store follows.
   */
  constructor(private readonly remote: AuthorizationRemote, private readonly key: string) {}

  /**
   * Refresh the offered flow and its signed-in state.
   * @returns nothing; the snapshot carries the outcome.
   */
  async load(): Promise<void> {
    const generation = ++this.generation
    if (this.store.getSnapshot().status === 'idle') this.patch({ status: 'loading' })
    const response = await this.remote.list()
    if (generation !== this.generation) return
    if (!response.ok) {
      this.patch({ status: 'ready', error: response.error.message })
      return
    }
    this.patch({ status: 'ready', flow: response.value.find(flow => flow.key === this.key), error: null })
  }

  /**
   * Start an attempt unless this browser already runs one for the flow.
   * @returns nothing; the snapshot carries the attempt.
   */
  start(): void {
    if (this.running !== undefined) return
    const controller = new AbortController()
    this.running = controller
    this.patch({ attempt: { status: 'running', notices: [] } })
    void this.follow(controller)
  }

  /**
   * Answer the attempt's open prompt.
   * @param value - the typed text, or the chosen option id.
   * @returns after the Host accepted or refused the answer.
   */
  async answer(value: string): Promise<void> {
    const open = this.takePrompt()
    if (open === undefined) return
    const response = await this.remote.answer(this.key, open.id, value)
    if (!response.ok) this.patch({ error: response.error.message })
  }

  /**
   * Decline the attempt's open prompt; the attempt settles as cancelled.
   * @returns after the Host accepted or refused the decline.
   */
  async decline(): Promise<void> {
    const open = this.takePrompt()
    if (open === undefined) return
    const response = await this.remote.decline(this.key, open.id)
    if (!response.ok) this.patch({ error: response.error.message })
  }

  /**
   * Withdraw the flow's attempt: this browser's own by closing its stream,
   * else one another browser started.
   * @returns after the withdrawal was sent.
   */
  async cancel(): Promise<void> {
    const own = this.running
    if (own !== undefined) {
      own.abort()
      this.running = undefined
      this.patch({ attempt: undefined })
      return
    }
    const response = await this.remote.cancel(this.key)
    if (!response.ok) this.patch({ error: response.error.message })
    await this.load()
  }

  /**
   * Delete the flow's stored credential.
   * @returns after the deletion and the refreshed flow.
   */
  async signOut(): Promise<void> {
    const response = await this.remote.signOut(this.key)
    if (!response.ok) {
      this.patch({ error: response.error.message })
      return
    }
    await this.load()
  }

  /** Withdraw the attempt this browser runs and ignore lists in flight. */
  dispose(): void {
    this.generation++
    this.running?.abort()
    this.running = undefined
  }

  /** A withdrawn attempt writes nothing more, so a restart under the same key starts clean. */
  private async follow(controller: AbortController): Promise<void> {
    let failure: string | undefined
    try {
      for await (const frame of this.remote.begin({ key: this.key }, controller.signal)) {
        if (controller.signal.aborted) break
        this.onFrame(frame)
      }
    } catch (error: unknown) {
      failure = error instanceof Error ? error.message : String(error)
    }
    if (controller.signal.aborted) return
    this.running = undefined
    this.patch({ attempt: failure === undefined ? undefined : { status: 'failed', message: failure } })
    await this.load()
  }

  private onFrame(frame: AuthorizationAttemptFrame): void {
    const attempt = this.store.getSnapshot().attempt
    /* v8 ignore next -- frames arrive only while this browser's attempt is running */
    if (attempt?.status !== 'running') return
    switch (frame.type) {
      case 'notice':
        this.patch({ attempt: { ...attempt, notices: [...attempt.notices, frame.notice] } })
        return
      case 'prompt':
        this.patch({ attempt: { ...attempt, prompt: { id: frame.id, prompt: frame.prompt } } })
        return
      case 'prompt-withdrawn':
        if (attempt.prompt?.id === frame.id) this.patch({ attempt: { status: 'running', notices: attempt.notices } })
        return
      case 'settled':
        this.patch({ attempt: undefined })
        return
      /* v8 ignore next 2 -- closed-union backstop after generated Remote validation */
      default:
        assertNever(frame, 'authorization attempt frame')
    }
  }

  /** Remove and return the open prompt, so a second click cannot answer it twice. */
  private takePrompt(): OpenSignInPrompt | undefined {
    const attempt = this.store.getSnapshot().attempt
    if (attempt?.status !== 'running' || attempt.prompt === undefined) return undefined
    this.patch({ attempt: { status: 'running', notices: attempt.notices } })
    return attempt.prompt
  }

  private patch(next: Partial<SignInState>): void {
    this.store.set({ ...this.store.getSnapshot(), ...next })
  }
}

/**
 * Create the sign-in store for one offered flow.
 * @param remote - the bound `authorization` namespace.
 * @param flowKey - credential key (`<scope>/<id>`) whose flow the surface renders.
 * @returns the store; dispose it with its owning surface.
 */
export function createSignInStore(remote: AuthorizationRemote, flowKey: string): SignInStore {
  return new SignInStore(remote, flowKey)
}
