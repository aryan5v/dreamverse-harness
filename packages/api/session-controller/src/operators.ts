/** Projection of the registered conversation operators into the browser operator list. */

import type { Context } from '@deepseek-ai/cordis'
import type { SessionOperatorInfo } from './types.ts'

/** The part of `ctx.externalHarness` that names a provider; the service is optional, so only its face is declared. */
interface ProviderDirectory {
  get(name: string): { readonly displayName: string } | undefined
}

/**
 * Title-case an operator id for display: `claude-code` becomes `Claude Code`.
 * @param id - the operator id.
 * @returns the id with each `-`/`_` separated word capitalised.
 */
function titleCase(id: string): string {
  return id.split(/[-_]+/).filter(word => word !== '').map(word => word.slice(0, 1).toUpperCase() + word.slice(1)).join(' ')
}

/**
 * List the operators a conversation can run on. An operator registered for an external-harness provider reports that
 * provider's display name; any other operator reports its title-cased id.
 * @param ctx - Host context carrying the agent registry and, optionally, the external-harness service.
 * @returns one entry per registered operator, in registration order.
 */
export function listOperators(ctx: Context): readonly SessionOperatorInfo[] {
  // The service is declared by a package this one does not depend on, so its name is outside the typed `Context` keys.
  const lookup: (name: string) => unknown = name => (ctx as { get(name: string): unknown }).get(name)
  const directory = lookup('externalHarness') as ProviderDirectory | undefined
  return ctx.agents.operators().map((id) => {
    const provider = directory?.get(id)
    return { id, displayName: provider === undefined ? titleCase(id) : provider.displayName }
  })
}
