/**
 * Function plugin that bridges the external-harness registry to the agent
 * registry: for every provider on `ctx.externalHarness`, it registers one
 * conversation operator named after the provider, so a Session whose durable
 * `agentPreset` is `operator:<provider>` runs its turns on that harness.
 *
 * @module @deepseek-ai/dsh-operator-external
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { AgentFactory } from '@deepseek-ai/dsh-agent'
import type { ExternalHarnessProvider } from '@deepseek-ai/dsh-external-harness'
import { createOperatorFactory } from './lifecycle.ts'
import type { ExternalHarnessPermissionMode } from './agent.ts'

export type { ExternalHarnessPermissionMode } from './agent.ts'
export { OperatorAgent, OperatorInbox } from './agent.ts'
export type { OperatorInitialState } from './agent.ts'
export type { McpGrant, McpHost } from './types.ts'

/** Plugin name used by Cordis diagnostics and the Loader. */
export const name = 'operator-external'

/** Services required before operator registration begins. */
export const inject = ['agents', 'sessions', 'externalHarness']

/** Operator plugin configuration. */
export interface Config {
  /**
   * Permission level requested from every provider run this plugin starts:
   * `supervised` asks the conversation's approval service per tool call,
   * `auto-edit` accepts file edits natively, and `full` bypasses native
   * permission checks. Mapped by each provider onto its own native mode.
   */
  permissionMode: ExternalHarnessPermissionMode
}

/** Validated operator plugin configuration with its deployment default. */
export const Config: z<Config> = z.object({
  permissionMode: z.union(['supervised', 'auto-edit', 'full'] as const).default('supervised'),
})

/**
 * Register one operator per external-harness provider, including providers
 * mounted after this plugin.
 * @param ctx - context carrying the agent and external-harness registries.
 * @param config - the permission level every operator passes to its provider.
 */
export function apply(ctx: Context, config: Config): void {
  const register = (provider: ExternalHarnessProvider): void => {
    if (ctx.agents.operators().includes(provider.name)) return
    const factory: AgentFactory = createOperatorFactory({
      ctx,
      provider,
      permissionMode: config.permissionMode,
    })
    ctx.effect(
      () => ctx.agents.registerOperator(provider.name, factory),
      `operatorExternal.register(${provider.name})`,
    )
  }
  for (const provider of ctx.externalHarness.providers()) register(provider)
  ctx.on('external-harness/provider-added', (provider) => { register(provider) })
}
