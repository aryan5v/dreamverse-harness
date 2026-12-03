/**
 * The ChatGPT sign-in store. It drives the Remote `authorization` namespace of the authorization controller (PR #94,
 * `@deepseek-ai/dsh-api-authorization-controller`) through the minimal interface below, so the card does not import
 * the controller package. When the controller lands in this workspace, replace this file with its `SignInStore`; the
 * card reads only {@link ChatGptSignIn}.
 *
 * @module @dv/ui-subscriptions/sign-in
 */

/** The credential record the Codex flow writes: `<settings namespace>/<route>`. */
export const CHATGPT_FLOW_KEY = 'llm-pi-ai/openai-codex'

/** A message the flow shows the user: an instruction, with a page to open or a code to enter. */
export interface SignInNotice {
  message: string
  url?: string
  code?: string
}

/** A question the flow waits on. */
export type SignInPrompt =
  | { id: string; kind: 'text' | 'secret'; message: string; placeholder?: string }
  | { id: string; kind: 'select'; message: string; options: readonly { id: string; label: string; description?: string }[]; preferred?: string }

/** A prompt without its id, which the frame carries beside it. */
export type SignInPromptBody = SignInPrompt extends infer P ? P extends { id: string } ? Omit<P, 'id'> : never : never

/** One frame of an attempt stream. `settled` is the last frame. */
export type SignInFrame =
  | { type: 'notice'; notice: SignInNotice }
  | { type: 'prompt'; id: string; prompt: SignInPromptBody }
  | { type: 'prompt-withdrawn'; id: string }
  | { type: 'settled'; status: 'authorized' | 'cancelled' }

/** The `authorization` Remote methods the store calls. Results follow the Remote `{ ok }` convention. */
export interface AuthorizationRemote {
  list(): Promise<{ ok: true; value: readonly { key: string; label: string; signedIn: boolean; inFlight: boolean }[] }
    | { ok: false; error: { message: string } }>
  begin(request: { key: string }, signal?: AbortSignal): AsyncIterable<SignInFrame>
  answer(key: string, id: string, value: string): Promise<{ ok: boolean; error?: { message: string } }>
  decline(key: string, id: string): Promise<{ ok: boolean; error?: { message: string } }>
  cancel(key: string): Promise<{ ok: boolean; error?: { message: string } }>
  signOut(key: string): Promise<{ ok: boolean; error?: { message: string } }>
}

/** What the card renders the sign-in from. */
export interface SignInState {
  /** The host offers the ChatGPT flow. False until the first list answers, and when the host has no controller. */
  offered: boolean
  signedIn: boolean
  /** Another browser runs an attempt. */
  inFlight: boolean
  attempt: { status: 'running'; notices: readonly SignInNotice[]; prompt?: SignInPrompt } | { status: 'failed'; message: string } | undefined
  /** The latest refused call, until the next success. */
  error: string | null
}

/** The sign-in as the card uses it. */
export interface ChatGptSignIn {
  getSnapshot(this: void): SignInState
  subscribe(this: void, listener: () => void): () => void
  /** Read the offered flows and the signed-in state. */
  load(this: void): Promise<void>
  /** Start an attempt unless this browser runs one. */
  start(this: void): void
  answer(this: void, value: string): Promise<void>
  decline(this: void): Promise<void>
  cancel(this: void): Promise<void>
  signOut(this: void): Promise<void>
  /** Withdraw this browser's attempt. */
  dispose(this: void): void
}

const INITIAL: SignInState = { offered: false, signedIn: false, inFlight: false, attempt: undefined, error: null }

/**
 * Create the store.
 * @param remote - the bound `authorization` namespace, or undefined when the host mounts none.
 * @param onAuthorized - called once an attempt settles as authorized, before the state reloads.
 * @returns the store.
 */
export function createChatGptSignIn(remote: AuthorizationRemote | undefined, onAuthorized: () => Promise<void>): ChatGptSignIn {
  let state = INITIAL
  let controller: AbortController | undefined
  const listeners = new Set<() => void>()
  const patch = (next: Partial<SignInState>): void => {
    state = { ...state, ...next }
    for (const listener of [...listeners]) listener()
  }
  const refused = (response: { ok: boolean; error?: { message: string } }): boolean => {
    if (!response.ok) patch({ error: response.error?.message ?? 'The host refused the request.' })
    return !response.ok
  }
  const load = async (): Promise<void> => {
    if (remote === undefined) return
    const response = await remote.list()
    if (!response.ok) {
      patch({ error: response.error.message })
      return
    }
    const flow = response.value.find(candidate => candidate.key === CHATGPT_FLOW_KEY)
    patch({ offered: flow !== undefined, signedIn: flow?.signedIn === true, inFlight: flow?.inFlight === true, error: null })
  }
  const onFrame = (frame: SignInFrame): void => {
    const attempt = state.attempt
    /* v8 ignore next -- frames arrive only while this browser's own attempt is running; a withdrawn attempt stops reading first */
    if (attempt?.status !== 'running') return
    if (frame.type === 'notice') patch({ attempt: { ...attempt, notices: [...attempt.notices, frame.notice] } })
    else if (frame.type === 'prompt') patch({ attempt: { ...attempt, prompt: { ...frame.prompt, id: frame.id } } })
    else if (frame.type === 'prompt-withdrawn' && attempt.prompt?.id === frame.id) patch({ attempt: { status: 'running', notices: attempt.notices } })
  }
  const follow = async (api: AuthorizationRemote, own: AbortController): Promise<void> => {
    let failure: string | undefined
    let authorized = false
    try {
      for await (const frame of api.begin({ key: CHATGPT_FLOW_KEY }, own.signal)) {
        if (own.signal.aborted) break
        if (frame.type === 'settled') authorized = frame.status === 'authorized'
        else onFrame(frame)
      }
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error)
    }
    if (own.signal.aborted) return
    controller = undefined
    patch({ attempt: failure === undefined ? undefined : { status: 'failed', message: failure } })
    let routeFailure: string | undefined
    if (authorized) {
      try {
        await onAuthorized()
      } catch (error) {
        routeFailure = error instanceof Error ? error.message : String(error)
      }
    }
    await load()
    if (routeFailure !== undefined) patch({ error: routeFailure })
  }
  const take = (): SignInPrompt | undefined => {
    const attempt = state.attempt
    if (attempt?.status !== 'running' || attempt.prompt === undefined) return undefined
    patch({ attempt: { status: 'running', notices: attempt.notices } })
    return attempt.prompt
  }
  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    load,
    start() {
      if (remote === undefined || controller !== undefined) return
      const own = new AbortController()
      controller = own
      patch({ attempt: { status: 'running', notices: [] }, error: null })
      void follow(remote, own)
    },
    async answer(value) {
      const open = take()
      if (remote !== undefined && open !== undefined) refused(await remote.answer(CHATGPT_FLOW_KEY, open.id, value))
    },
    async decline() {
      const open = take()
      if (remote !== undefined && open !== undefined) refused(await remote.decline(CHATGPT_FLOW_KEY, open.id))
    },
    async cancel() {
      if (remote === undefined) return
      if (controller !== undefined) {
        controller.abort()
        controller = undefined
        patch({ attempt: undefined })
        return
      }
      refused(await remote.cancel(CHATGPT_FLOW_KEY))
      await load()
    },
    async signOut() {
      if (remote === undefined) return
      if (!refused(await remote.signOut(CHATGPT_FLOW_KEY))) await load()
    },
    dispose() {
      controller?.abort()
      controller = undefined
    },
  }
}
