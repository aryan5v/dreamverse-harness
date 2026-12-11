// @vitest-environment jsdom
/** The coding agents store: validated reads, re-probes on request, and fixed update runs. */
import { expect, it, vi } from 'vitest'
import {
  CODING_AGENTS_PATH, CODING_AGENT_UPDATE_PATH, agentReady, createCodingAgents, parseCodingAgent, type CodingAgent,
} from '../src/client/coding-agents.ts'

const CLAUDE: CodingAgent = {
  id: 'claude-code', displayName: 'Claude Code', installed: true, version: '2.1.337', signedIn: true, plan: 'Max',
  loginCommand: 'claude auth login', updateCommand: 'claude update',
}

const CODEX: CodingAgent = { ...CLAUDE, id: 'codex', displayName: 'Codex', loginCommand: 'codex login', updateCommand: 'codex update' }

/** Resolve once the store published a snapshot other than loading. */
function settled(store: ReturnType<typeof createCodingAgents>): Promise<void> {
  return new Promise((resolve) => {
    const stop = store.subscribe(() => { stop(); resolve() })
  })
}

it('validates each reported agent and drops malformed ones', () => {
  expect(parseCodingAgent(CLAUDE)).toEqual(CLAUDE)
  expect(parseCodingAgent({ ...CLAUDE, version: '', plan: 3 })).toEqual({
    id: 'claude-code', displayName: 'Claude Code', installed: true, signedIn: true, loginCommand: 'claude auth login', updateCommand: 'claude update',
  })
  for (const value of [null, 'x', { ...CLAUDE, id: '' }, { ...CLAUDE, installed: 'yes' }, { ...CLAUDE, signedIn: undefined }, { ...CLAUDE, loginCommand: 1 }]) {
    expect(parseCodingAgent(value)).toBeUndefined()
  }
  expect(agentReady(CLAUDE)).toBe(true)
  expect(agentReady({ ...CLAUDE, signedIn: false })).toBe(false)
  expect(agentReady({ ...CLAUDE, installed: false })).toBe(false)
})

it('reads once on first subscription, then probes again on refresh', async () => {
  const request = vi.fn(async (_path: string) => Response.json({ data: [CLAUDE, { id: 'broken' }] }))
  const store = createCodingAgents(request)
  expect(store.getSnapshot()).toEqual({ status: 'loading' })
  await settled(store)
  expect(store.getSnapshot()).toEqual({ status: 'ready', agents: [CLAUDE] })
  expect(request).toHaveBeenCalledWith(CODING_AGENTS_PATH)
  const stop = store.subscribe(() => {})
  stop()
  expect(request).toHaveBeenCalledTimes(1)
  await store.refresh(true)
  expect(request).toHaveBeenLastCalledWith(`${CODING_AGENTS_PATH}?refresh=1`)
})

it('reports a host without the routes, a non-JSON body, or an unreachable host as unavailable', async () => {
  for (const answer of [
    async () => new Response('missing', { status: 404 }),
    async () => new Response('not json'),
    async () => Response.json({ data: 'nope' }),
    async () => { throw new TypeError('offline') },
  ]) {
    const store = createCodingAgents(answer)
    await store.refresh(false)
    expect(store.getSnapshot()).toEqual({ status: 'unavailable' })
  }
})

it('runs one update by agent id and stores the fresh status it returns', async () => {
  const updated = { ...CLAUDE, version: '2.1.338' }
  const request = vi.fn(async (path: string, _init?: RequestInit) => path === CODING_AGENT_UPDATE_PATH
    ? Response.json({ data: { ok: true, output: 'Updated', agent: updated } })
    : Response.json({ data: [CLAUDE, CODEX] }))
  const store = createCodingAgents(request)
  await store.refresh(false)
  await expect(store.update('claude-code')).resolves.toEqual({ ok: true, output: 'Updated' })
  expect(request).toHaveBeenLastCalledWith(CODING_AGENT_UPDATE_PATH, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"id":"claude-code"}',
  })
  expect(store.getSnapshot()).toEqual({ status: 'ready', agents: [updated, CODEX] })
})

it('reports a refused, malformed, or unreachable update without changing the list', async () => {
  const answers: Array<() => Promise<Response>> = [
    async () => Response.json({ error: 'Choose an installed coding agent.' }, { status: 400 }),
    async () => Response.json({ data: { ok: false, output: 7 } }),
    async () => Response.json(null),
    async () => new Response('oops', { status: 500 }),
    async () => { throw new TypeError('offline') },
  ]
  const results = []
  for (const answer of answers) results.push(await createCodingAgents(answer).update('claude-code'))
  expect(results).toEqual([
    { ok: false, output: 'Choose an installed coding agent.' },
    { ok: false, output: '' },
    { ok: false, output: '' },
    { ok: false, output: '' },
    { ok: false, output: '' },
  ])
})

it('uses the browser fetch by default and keeps an update result before the first read', async () => {
  const fetch = vi.fn(async (_path: string, _init?: RequestInit) => Response.json({ data: { ok: true, output: '', agent: CLAUDE } }))
  vi.stubGlobal('fetch', fetch)
  try {
    const store = createCodingAgents()
    await expect(store.update('claude-code')).resolves.toEqual({ ok: true, output: '' })
    expect(fetch).toHaveBeenCalledWith(CODING_AGENT_UPDATE_PATH, expect.objectContaining({ method: 'POST' }))
    expect(store.getSnapshot()).toEqual({ status: 'loading' })
  } finally {
    vi.unstubAllGlobals()
  }
})
