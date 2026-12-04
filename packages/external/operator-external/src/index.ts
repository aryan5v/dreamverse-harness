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
import { resolveMcpExposure } from './exposure.ts'
import type { McpToolExposure } from './exposure.ts'

export type { ExternalHarnessPermissionMode } from './agent.ts'
export { OperatorAgent, OperatorInbox } from './agent.ts'
export type { OperatorInitialState } from './agent.ts'
export type { McpExposure, McpGrant, McpHost } from './types.ts'
export { isExposedTool, resolveMcpExposure } from './exposure.ts'
export type { McpToolExposure } from './exposure.ts'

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
  /**
   * How each conversation's MCP grant lists the allowed tools: `all` lists
   * every allowed tool with its full definition; `deferred` lists only
   * {@link directTools} plus the MCP host's `find_tools` and `call_tool`
   * gateway tools, through which the harness searches, describes, and runs
   * every other allowed tool.
   */
  toolExposure: McpToolExposure
  /**
   * Allowed tool names listed with full definitions under `deferred`
   * exposure; ignored under `all`. Every entry must be a tool the grant
   * allows (`dv_*` or `skill`).
   */
  directTools: string[]
}

/** Validated operator plugin configuration with its deployment defaults. */
export const Config: z<Config> = z.object({
  permissionMode: z.union(['supervised', 'auto-edit', 'full'] as const).default('supervised'),
  toolExposure: z.union(['all', 'deferred'] as const).default('deferred'),
  directTools: z.array(z.string()).default([]),
})

/**
 * Register one operator per external-harness provider, including providers
 * mounted after this plugin.
 * @param ctx - context carrying the agent and external-harness registries.
 * @param config - the permission level and MCP tool exposure every operator uses.
 * @throws Error when `directTools` names a tool the grant filter rejects.
 */
export function apply(ctx: Context, config: Config): void {
  const exposure = resolveMcpExposure(config.toolExposure, config.directTools)
  const register = (provider: ExternalHarnessProvider): void => {
    if (ctx.agents.operators().includes(provider.name)) return
    const factory: AgentFactory = createOperatorFactory({
      ctx,
      provider,
      permissionMode: config.permissionMode,
      exposure,
    })
    ctx.effect(
      () => ctx.agents.registerOperator(provider.name, factory),
      `operatorExternal.register(${provider.name})`,
    )
  }
  for (const provider of ctx.externalHarness.providers()) register(provider)
  ctx.on('external-harness/provider-added', (provider) => { register(provider) })
}
