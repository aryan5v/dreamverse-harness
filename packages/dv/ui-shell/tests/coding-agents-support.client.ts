/** A coding agents store over scripted host answers, for the Models page specs. */
import { vi } from 'vitest'
import { createCodingAgents, type CodingAgent } from '@dv/ui-kit/coding-agents.ts'

/** Claude Code as the host reports a signed-in Max install. */
export const CLAUDE_AGENT: CodingAgent = {
  id: 'claude-code', displayName: 'Claude Code', installed: true, version: '2.1.337', signedIn: true, plan: 'Max',
  loginCommand: 'claude auth login', updateCommand: 'claude update',
}

/** Codex installed but signed out. */
export const CODEX_AGENT: CodingAgent = {
  id: 'codex', displayName: 'Codex', installed: true, version: '0.162.1', signedIn: false,
  loginCommand: 'codex login', updateCommand: 'codex update',
}

/** OpenCode not installed. */
export const OPENCODE_AGENT: CodingAgent = {
  id: 'opencode', displayName: 'OpenCode', installed: false, signedIn: false,
  loginCommand: 'opencode auth login', updateCommand: 'opencode upgrade',
}

/**
 * Build a store whose list route answers `agents` (or 404 for `unavailable`) and whose update route answers `update`.
 * @param agents - the listed agents.
 * @param update - the update route's JSON body.
 * @returns the store and the recorded requests.
 */
export function agentsStore(agents: readonly CodingAgent[] | 'unavailable' = [], update: unknown = { data: { ok: true, output: 'done' } }) {
  const request = vi.fn(async (path: string, _init?: RequestInit) => {
    if (path.endsWith('/update')) return Response.json(update)
    return agents === 'unavailable' ? new Response('missing', { status: 404 }) : Response.json({ data: agents })
  })
  return { store: createCodingAgents(request), request }
}
