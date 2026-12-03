/**
 * Function plugin registering the `codex` external-harness provider: the
 * user's installed Codex through the official app-server JSON-RPC protocol,
 * with the deployment's MCP tools, developer instructions, permission level,
 * and optional Codex home injected per conversation.
 *
 * @module @deepseek-ai/dsh-external-harness-codex
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { ExternalHarnessProvider, ExternalHarnessRun, ExternalHarnessSpec } from '@deepseek-ai/dsh-external-harness'
import { startCodexRun } from './run.ts'

/** Registry name and conversation-operator id for this provider. */
export const providerName = 'codex'

/** Provider plugin name used by Cordis diagnostics and the Loader. */
export const name = 'external-harness-codex'

/** Services required before the provider can register. */
export const inject = ['externalHarness', 'subprocess']

/** Plugin configuration. */
export interface Config {
  /**
   * Explicit Codex home directory exported to the CLI as `CODEX_HOME` for
   * account isolation. When absent, the user's own `codex login` home is used.
   */
  codexHome?: string
}

/** Validated provider configuration. */
export const Config: z<Config> = z.object({
  codexHome: z.string().min(1),
})

/** Start one Codex turn with the deployment's Codex home. */
function startTurn(
  ctx: Context,
  config: Config,
  spec: ExternalHarnessSpec,
): Promise<ExternalHarnessRun> {
  return startCodexRun(spec, {
    spawn: spawnSpec => ctx.subprocess.spawn(spawnSpec),
    ...config.codexHome === undefined ? {} : { codexHome: config.codexHome },
    onError: (error: unknown) => {
      ctx.logger.warn(`external-harness-codex: ${error instanceof Error ? error.message : String(error)}`)
    },
  })
}

/**
 * Register the Codex provider on `ctx.externalHarness`.
 * @param ctx - context carrying the external-harness registry and subprocess service.
 * @param config - optional Codex home directory.
 */
export function apply(ctx: Context, config: Config): void {
  const provider: ExternalHarnessProvider = {
    name: providerName,
    displayName: 'Codex',
    capabilities: { resume: true, steer: false, approvals: true },
    start: spec => startTurn(ctx, config, spec),
  }
  ctx.effect(
    () => ctx.externalHarness.registerProvider(provider),
    'externalHarnessCodex.register()',
  )
}
