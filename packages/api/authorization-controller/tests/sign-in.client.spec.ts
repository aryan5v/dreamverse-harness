/** Provider sign-in: the reusable per-flow store over a scripted `authorization` namespace. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import type { RemoteResult, RemoteStreamHandle } from '@deepseek-ai/dsh-typert-protocol'
import type {
  AuthorizationAttemptFrame, AuthorizationFlowView, AuthorizationPromptId, CredentialKey,
} from '../src/types.ts'
import { createSignInStore, SignInStore, signInKey } from '../src/client/sign-in.ts'
import type { AuthorizationRemote } from '../src/client/sign-in.ts'

afterEach(() => { vi.restoreAllMocks() })

const KEY = 'llm-pi-ai/openai-codex'
const PROMPT = 'p1' as AuthorizationPromptId

/** Retry an assertion across microtasks until the store has consumed queued frames. */
async function waitFor(assert: () => void): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      assert()
      return
    } catch {
      await new Promise(resolve => setTimeout(resolve, 0))
    }
  }
  assert()
}

/** One scripted attempt stream: the test pushes frames, then ends or fails it. */
class Attempt implements RemoteStreamHandle<AuthorizationAttemptFrame, never> {
  private readonly queue: AuthorizationAttemptFrame[] = []
  private wake: (() => void) | undefined
  private outcome: { error?: unknown } | undefined

  constructor(private readonly signal: AbortSignal | undefined) {
    signal?.addEventListener('abort', () => { this.wake?.() })
  }

  push(frame: AuthorizationAttemptFrame): void {
    this.queue.push(frame)
    this.wake?.()
  }

  finish(error?: unknown): void {
    this.outcome = error === undefined ? {} : { error }
    this.wake?.()
  }

  send(): void {}
  end(): void {}
  dispose(): void {}

  async *[Symbol.asyncIterator](): AsyncIterator<AuthorizationAttemptFrame> {
    for (;;) {
      const frame = this.queue.shift()
      if (frame !== undefined) {
        yield frame
        continue
      }
      if (this.signal?.aborted === true) return
      if (this.outcome !== undefined) {
        if ('error' in this.outcome) throw this.outcome.error
        return
      }
      await new Promise<void>((resolve) => { this.wake = resolve })
    }
  }
}

function flow(overrides: Partial<AuthorizationFlowView> = {}): AuthorizationFlowView {
  return {
    key: KEY as CredentialKey, label: 'ChatGPT', methods: [], inFlight: false, signedIn: false, ...overrides,
  }
}

const done: RemoteResult<void> = { ok: true, value: undefined }
const refused: RemoteResult<void> = {
  ok: false, error: new RemoteError('authorization/no-prompt', 'no such prompt', { key: KEY, id: PROMPT }),
}
const unavailable = (message: string): RemoteResult<AuthorizationFlowView[]> =>
  ({ ok: false, error: new RemoteError('gateway/internal', message, {}) })

function scripted() {
  const attempts: Attempt[] = []
  const remote = {
    list: vi.fn((): Promise<RemoteResult<AuthorizationFlowView[]>> => Promise.resolve({ ok: true, value: [flow()] })),
    begin: vi.fn((_request: { key: string; method?: string }, signal?: AbortSignal) => {
      const attempt = new Attempt(signal)
      attempts.push(attempt)
      return attempt
    }),
    answer: vi.fn((_key: string, _id: AuthorizationPromptId, _value: string) => Promise.resolve(done)),
    decline: vi.fn((_key: string, _id: AuthorizationPromptId) => Promise.resolve(done)),
    cancel: vi.fn((_key: string) => Promise.resolve(done)),
    signOut: vi.fn((_key: string) => Promise.resolve(done)),
  } satisfies AuthorizationRemote
  const store = createSignInStore(remote, KEY)
  return { remote, store, attempts, latest: (): Attempt => attempts.at(-1)! }
}

const snapshot = (store: SignInStore) => store.store.getSnapshot()

describe('SignInStore', () => {
  it('names a card flow by settings namespace and route id and builds a store per key', () => {
    expect(signInKey('llm-pi-ai', 'openai-codex')).toBe(KEY)
    const { remote } = scripted()
    expect(createSignInStore(remote, KEY)).toBeInstanceOf(SignInStore)
  })

  it('lists the matching flow, keeps the latest answer, and records a refused list', async () => {
    const { remote, store } = scripted()
    expect(snapshot(store).status).toBe('idle')
    remote.list.mockResolvedValueOnce({ ok: true, value: [] })
    const first = store.load()
    expect(snapshot(store).status).toBe('loading')
    remote.list.mockResolvedValueOnce({ ok: true, value: [flow({ signedIn: true })] })
    const second = store.load()
    await Promise.all([first, second])
    expect(snapshot(store)).toMatchObject({ status: 'ready', flow: { signedIn: true }, error: null })
    remote.list.mockResolvedValueOnce({ ok: true, value: [flow({ key: 'other/route' as CredentialKey })] })
    await store.load()
    expect(snapshot(store)).toMatchObject({ status: 'ready', flow: undefined, error: null })
    remote.list.mockResolvedValueOnce(unavailable('offline'))
    await store.load()
    expect(snapshot(store)).toMatchObject({ status: 'ready', flow: undefined, error: 'offline' })
  })

  it('follows notices and prompts, answers once, and relists when the attempt settles', async () => {
    const { remote, store, latest } = scripted()
    store.start()
    store.start()
    expect(remote.begin).toHaveBeenCalledTimes(1)
    expect(remote.begin.mock.calls[0]![0]).toEqual({ key: KEY })
    expect(snapshot(store).attempt).toEqual({ status: 'running', notices: [] })
    latest().push({ type: 'notice', notice: { message: 'Open the page', url: 'https://auth.example/device', code: 'AB-12' } })
    latest().push({ type: 'prompt', id: PROMPT, prompt: { kind: 'text', message: 'Code?' } })
    await waitFor(() => { expect(snapshot(store).attempt).toMatchObject({ prompt: { id: PROMPT } }) })
    await Promise.all([store.answer('one'), store.answer('two')])
    expect(remote.answer).toHaveBeenCalledTimes(1)
    expect(remote.answer).toHaveBeenCalledWith(KEY, PROMPT, 'one')
    expect(snapshot(store).attempt).toEqual({
      status: 'running', notices: [{ message: 'Open the page', url: 'https://auth.example/device', code: 'AB-12' }],
    })
    latest().push({ type: 'settled', status: 'authorized' })
    latest().finish()
    await waitFor(() => { expect(remote.list).toHaveBeenCalledTimes(1) })
    expect(snapshot(store).attempt).toBeUndefined()
  })

  it('drops a withdrawn prompt and ignores a withdrawal of another one', async () => {
    const { store, latest } = scripted()
    store.start()
    latest().push({ type: 'prompt', id: PROMPT, prompt: { kind: 'secret', message: 'Paste' } })
    latest().push({ type: 'prompt-withdrawn', id: 'other' as AuthorizationPromptId })
    await waitFor(() => { expect(snapshot(store).attempt).toMatchObject({ prompt: { id: PROMPT } }) })
    latest().push({ type: 'prompt-withdrawn', id: PROMPT })
    await waitFor(() => { expect(snapshot(store).attempt).toEqual({ status: 'running', notices: [] }) })
  })

  it('records the refusal of an answer or a decline', async () => {
    const { remote, store, latest } = scripted()
    remote.answer.mockResolvedValueOnce(refused)
    remote.decline.mockResolvedValueOnce(refused)
    store.start()
    latest().push({ type: 'prompt', id: PROMPT, prompt: { kind: 'text', message: 'Code?' } })
    await waitFor(() => { expect(snapshot(store).attempt).toHaveProperty('prompt') })
    await store.answer('x')
    expect(snapshot(store).error).toBe('no such prompt')
    latest().push({ type: 'prompt', id: PROMPT, prompt: { kind: 'text', message: 'Code?' } })
    await waitFor(() => { expect(snapshot(store).attempt).toHaveProperty('prompt') })
    await store.decline()
    expect(remote.decline).toHaveBeenCalledWith(KEY, PROMPT)
    expect(snapshot(store).error).toBe('no such prompt')
    latest().push({ type: 'prompt', id: PROMPT, prompt: { kind: 'text', message: 'Code?' } })
    await waitFor(() => { expect(snapshot(store).attempt).toHaveProperty('prompt') })
    await store.decline()
    expect(remote.decline).toHaveBeenCalledTimes(2)
  })

  it('sends nothing without an open prompt', async () => {
    const { remote, store } = scripted()
    await store.decline()
    await store.answer('x')
    store.start()
    await store.decline()
    await store.answer('x')
    expect(remote.decline).not.toHaveBeenCalled()
    expect(remote.answer).not.toHaveBeenCalled()
  })

  it('reports a failed attempt with its message and starts clean on retry', async () => {
    const { remote, store, latest } = scripted()
    store.start()
    latest().finish(new RemoteError('authorization/failed', 'Login timed out', { key: KEY }))
    await waitFor(() => { expect(snapshot(store).attempt).toEqual({ status: 'failed', message: 'Login timed out' }) })
    await waitFor(() => { expect(remote.list).toHaveBeenCalledTimes(1) })
    store.start()
    expect(snapshot(store).attempt).toEqual({ status: 'running', notices: [] })
    latest().finish('carrier lost')
    await waitFor(() => { expect(snapshot(store).attempt).toEqual({ status: 'failed', message: 'carrier lost' }) })
  })

  it('cancels its own attempt by closing the stream; the withdrawn stream writes nothing more', async () => {
    const { remote, store, attempts } = scripted()
    store.start()
    attempts[0]!.push({ type: 'notice', notice: { message: 'late' } })
    await store.cancel()
    expect(snapshot(store).attempt).toBeUndefined()
    store.start()
    expect(attempts).toHaveLength(2)
    attempts[0]!.finish(new Error('late'))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(snapshot(store).attempt).toEqual({ status: 'running', notices: [] })
    expect(remote.cancel).not.toHaveBeenCalled()
    expect(remote.list).not.toHaveBeenCalled()
  })

  it('cancels another window\'s attempt through the Host and relists', async () => {
    const { remote, store } = scripted()
    await store.cancel()
    expect(remote.cancel).toHaveBeenCalledWith(KEY)
    expect(remote.list).toHaveBeenCalledTimes(1)
    remote.cancel.mockResolvedValueOnce(refused)
    remote.list.mockResolvedValueOnce(unavailable('still refused'))
    await store.cancel()
    expect(snapshot(store).error).toBe('still refused')
    remote.cancel.mockResolvedValueOnce(refused)
    remote.list.mockResolvedValueOnce({ ok: true, value: [flow()] })
    await store.cancel()
    expect(snapshot(store).error).toBeNull()
  })

  it('signs out and relists, or records the refusal', async () => {
    const { remote, store } = scripted()
    await store.signOut()
    expect(remote.signOut).toHaveBeenCalledWith(KEY)
    expect(remote.list).toHaveBeenCalledTimes(1)
    remote.signOut.mockResolvedValueOnce(refused)
    await store.signOut()
    expect(snapshot(store).error).toBe('no such prompt')
    expect(remote.list).toHaveBeenCalledTimes(1)
  })

  it('withdraws the attempt and ignores lists in flight on dispose', async () => {
    const { remote, store, latest } = scripted()
    store.start()
    const load = store.load()
    store.dispose()
    await load
    latest().finish(new Error('closed'))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(snapshot(store)).toMatchObject({ status: 'loading', flow: undefined })
    expect(snapshot(store).attempt).toEqual({ status: 'running', notices: [] })
    expect(remote.list).toHaveBeenCalledTimes(1)
  })
})
