/**
 * The coding agents installed on the host: the Claude Code, Codex and OpenCode CLIs a conversation can run on, as the
 * host's `/api/external-harness/clis` routes report them. One store reads them on first use, probes them again on
 * request, and runs one CLI's own update command. The routes accept no command text; the update route takes only an
 * agent id.
 *
 * @module @dv/ui-kit/coding-agents
 */

/** The route that lists the agents; `?refresh=1` probes them again. */
export const CODING_AGENTS_PATH = 'api/external-harness/clis'

/** The route that runs one agent's update command. */
export const CODING_AGENT_UPDATE_PATH = 'api/external-harness/clis/update'

/** One coding agent CLI as the host detected it. */
export interface CodingAgent {
  /** The operator id the agent runs conversations under (`claude-code`, `codex`, `opencode`). */
  readonly id: string
  readonly displayName: string
  readonly installed: boolean
  readonly version?: string
  readonly signedIn: boolean
  /** Subscription or sign-in method label, such as `Max` or `ChatGPT`. */
  readonly plan?: string
  /** The command a user runs in a terminal to sign the CLI in. */
  readonly loginCommand: string
  /** The command the Update action runs on the host. */
  readonly updateCommand: string
}

/** What the store holds: nothing yet, the agents, or a host that reports none. */
export type CodingAgentsSnapshot =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly agents: readonly CodingAgent[] }
  | { readonly status: 'unavailable' }

/** The result of one update run. */
export interface CodingAgentUpdate {
  readonly ok: boolean
  /** The update command's output tail, or the sentence that says why it did not run. */
  readonly output: string
}

/** The coding agents store. */
export interface CodingAgents {
  getSnapshot(this: void): CodingAgentsSnapshot
  /**
   * Listen for changes; the first listener starts the first read.
   * @param listener - called after every change.
   * @returns the unsubscribe function.
   */
  subscribe(this: void, listener: () => void): () => void
  /**
   * Read the agents again.
   * @param probe - whether the host probes the CLIs again instead of answering from its cache.
   */
  refresh(this: void, probe: boolean): Promise<void>
  /**
   * Run one agent's update command on the host, then store the agent's fresh status.
   * @param id - the agent id.
   * @returns whether the update succeeded, with its output.
   */
  update(this: void, id: string): Promise<CodingAgentUpdate>
}

/** The fetch operation the store calls; the browser's `fetch` by default. */
export type CodingAgentsRequest = (path: string, init?: RequestInit) => Promise<Response>

/**
 * Whether an agent can run a conversation now.
 * @param agent - the agent.
 * @returns true when the CLI is installed and signed in.
 */
export function agentReady(agent: CodingAgent): boolean {
  return agent.installed && agent.signedIn
}

const optionalString = (value: unknown): string | undefined => typeof value === 'string' && value !== '' ? value : undefined

/**
 * Validate one agent the host reported.
 * @param value - one parsed JSON entry.
 * @returns the agent, or undefined when a required field is missing or mistyped.
 */
export function parseCodingAgent(value: unknown): CodingAgent | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const field = (name: string): unknown => Reflect.get(value, name)
  const [id, displayName, loginCommand, updateCommand] = ['id', 'displayName', 'loginCommand', 'updateCommand'].map(name => optionalString(field(name)))
  const installed = field('installed')
  const signedIn = field('signedIn')
  if (id === undefined || displayName === undefined || loginCommand === undefined || updateCommand === undefined
    || typeof installed !== 'boolean' || typeof signedIn !== 'boolean') return undefined
  const version = optionalString(field('version'))
  const plan = optionalString(field('plan'))
  return {
    id, displayName, installed, signedIn, loginCommand, updateCommand,
    ...version === undefined ? {} : { version },
    ...plan === undefined ? {} : { plan },
  }
}

/** Read a JSON body, or undefined when it is not JSON. */
async function json(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch (_notJson: unknown) {
    // A body that is not JSON carries no data; callers treat it like a refused request.
    return undefined
  }
}

/** The `data` member of a JSON envelope, or undefined. */
const dataOf = (body: unknown): unknown => typeof body === 'object' && body !== null ? Reflect.get(body, 'data') : undefined

/**
 * Create the store.
 * @param request - the fetch operation; the browser's `fetch` by default.
 * @returns the store.
 */
export function createCodingAgents(request: CodingAgentsRequest = (path, init) => fetch(path, init)): CodingAgents {
  let snapshot: CodingAgentsSnapshot = { status: 'loading' }
  let started = false
  const listeners = new Set<() => void>()
  const publish = (next: CodingAgentsSnapshot): void => {
    snapshot = next
    for (const listener of [...listeners]) listener()
  }
  const refresh = async (probe: boolean): Promise<void> => {
    started = true
    try {
      const response = await request(probe ? `${CODING_AGENTS_PATH}?refresh=1` : CODING_AGENTS_PATH)
      const data = response.ok ? dataOf(await json(response)) : undefined
      publish(Array.isArray(data)
        ? { status: 'ready', agents: data.map(parseCodingAgent).filter(agent => agent !== undefined) }
        : { status: 'unavailable' })
    } catch (_offline: unknown) {
      // An unreachable host reports no agents; the next refresh reads again.
      publish({ status: 'unavailable' })
    }
  }
  const update = async (id: string): Promise<CodingAgentUpdate> => {
    let body: unknown
    try {
      const response = await request(CODING_AGENT_UPDATE_PATH, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }),
      })
      body = await json(response)
    } catch (_offline: unknown) {
      // The host could not be reached; the row reports it in place.
      return { ok: false, output: '' }
    }
    const data = dataOf(body)
    const error = typeof body === 'object' && body !== null ? optionalString(Reflect.get(body, 'error')) : undefined
    if (typeof data !== 'object' || data === null) return { ok: false, output: error ?? '' }
    const agent = parseCodingAgent(Reflect.get(data, 'agent'))
    if (agent !== undefined && snapshot.status === 'ready') {
      publish({ status: 'ready', agents: snapshot.agents.map(current => current.id === agent.id ? agent : current) })
    }
    return { ok: Reflect.get(data, 'ok') === true, output: optionalString(Reflect.get(data, 'output')) ?? '' }
  }
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      if (!started) void refresh(false)
      return () => { listeners.delete(listener) }
    },
    refresh,
    update,
  }
}
