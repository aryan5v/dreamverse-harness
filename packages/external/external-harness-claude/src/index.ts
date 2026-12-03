/**
 * Function plugin registering the `claude-code` external-harness provider: the
 * user's installed Claude Code CLI, driven through the official Agent SDK, with
 * the deployment's MCP tools and permission level injected per conversation.
 *
 * @module @deepseek-ai/dsh-external-harness-claude
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CredentialRef } from '@deepseek-ai/dsh-credentials'
// Side-effect type import: declaration-merges `ctx.credentials` used for the token ref.
import type {} from '@deepseek-ai/dsh-credentials'
import type { ExternalHarnessProvider, ExternalHarnessRun, ExternalHarnessSpec } from '@deepseek-ai/dsh-external-harness'
import { startClaudeCodeRun } from './run.ts'

/** Registry name and conversation-operator id for this provider. */
export const providerName = 'claude-code'

/** Provider plugin name used by Cordis diagnostics and the Loader. */
export const name = 'external-harness-claude'

/** Services required before the provider can register. */
export const inject = ['externalHarness']

/** Plugin configuration. */
export interface Config {
  /**
   * Credential reference resolved through `ctx.credentials` and exported to
   * the CLI as `CLAUDE_CODE_OAUTH_TOKEN`. When it resolves to nothing, the
   * provider relies on the user's own `claude` login.
   */
  credentialRef: string
  /** Explicit path to the Claude Code executable; omission uses the SDK's own resolution. */
  pathToClaudeCodeExecutable?: string
}

/** Validated provider configuration with its deployment default. */
export const Config: z<Config> = z.object({
  credentialRef: z.string().min(1).default('ANTHROPIC_OAUTH_TOKEN'),
  pathToClaudeCodeExecutable: z.string().min(1),
})

/** Resolve the configured credential into the CLI environment, when present. */
async function resolveCredentialEnv(ctx: Context, config: Config): Promise<Record<string, string>> {
  const credentials = ctx.get('credentials')
  if (credentials === undefined) return {}
  const resolved = await credentials.resolve(brandString<CredentialRef>(config.credentialRef))
  return resolved === undefined ? {} : { CLAUDE_CODE_OAUTH_TOKEN: resolved.value }
}

/** Start one Claude Code turn with the deployment credential and CLI path. */
async function startTurn(
  ctx: Context,
  config: Config,
  spec: ExternalHarnessSpec,
): Promise<ExternalHarnessRun> {
  const credentialEnv = await resolveCredentialEnv(ctx, config)
  return startClaudeCodeRun(spec, {
    credentialEnv,
    ...config.pathToClaudeCodeExecutable === undefined
      ? {}
      : { pathToClaudeCodeExecutable: config.pathToClaudeCodeExecutable },
    onError: (error: unknown) => {
      ctx.logger.warn(`external-harness-claude: ${error instanceof Error ? error.message : String(error)}`)
    },
  })
}

/**
 * Register the Claude Code provider on `ctx.externalHarness`.
 * @param ctx - context carrying the external-harness registry.
 * @param config - credential reference and optional CLI executable path.
 */
export function apply(ctx: Context, config: Config): void {
  const provider: ExternalHarnessProvider = {
    name: providerName,
    displayName: 'Claude Code',
    capabilities: { resume: true, steer: false, approvals: true },
    start: spec => startTurn(ctx, config, spec),
  }
  ctx.effect(
    () => ctx.externalHarness.registerProvider(provider),
    'externalHarnessClaude.register()',
  )
}
