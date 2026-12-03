/**
 * Function plugin registering the `opencode` external-harness provider: the
 * user's installed OpenCode CLI, spawned as an owned `opencode serve` process
 * group and driven through its HTTP API, with the deployment's MCP tools and
 * permission level injected per conversation.
 *
 * @module @deepseek-ai/dsh-external-harness-opencode
 */

import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CredentialRef } from '@deepseek-ai/dsh-credentials'
// Side-effect type import: declaration-merges `ctx.credentials` used for the key ref.
import type {} from '@deepseek-ai/dsh-credentials'
import type { ExternalHarnessProvider, ExternalHarnessRun, ExternalHarnessSpec } from '@deepseek-ai/dsh-external-harness'
import { OpencodeServerLedger } from './ledger.ts'
import { startOpencodeRun } from './run.ts'

/** Registry name and conversation-operator id for this provider. */
export const providerName = 'opencode'

/** Provider plugin name used by Cordis diagnostics and the Loader. */
export const name = 'external-harness-opencode'

/** Services required before the provider can register. */
export const inject = ['externalHarness']

/** Plugin configuration. */
export interface Config {
  /** OpenCode executable name on `PATH` or an absolute path to it. */
  opencodePath: string
  /**
   * Credential reference resolved through `ctx.credentials` and exported to the
   * server as `OPENCODE_API_KEY`. When it resolves to nothing, the user's own
   * `opencode auth login` remains authoritative.
   */
  credentialRef: string
  /** Optional `provider/model` the session and prompts run on; OpenCode's own choice is used when unset. */
  model?: string
  /** How long an owned `opencode serve` may take to answer its health endpoint. */
  serverStartTimeoutMs: number
  /** Directory holding the owned-server ledger used to reap orphans after a crash. */
  ledgerDirectory: string
}

/** Validated provider configuration with its deployment defaults. */
export const Config: z<Config> = z.object({
  opencodePath: z.string().min(1).default('opencode'),
  credentialRef: z.string().min(1).default('OPENCODE_API_KEY'),
  model: z.string().pattern(/^[^/]+\/[^/]+$/),
  serverStartTimeoutMs: z.natural().min(1).default(20_000),
  ledgerDirectory: z.string().min(1).default(join(tmpdir(), 'dsh-external-harness-opencode')),
})

/** Resolve the configured credential into the server environment, when present. */
async function resolveCredentialEnv(ctx: Context, config: Config): Promise<Record<string, string>> {
  const credentials = ctx.get('credentials')
  if (credentials === undefined) return {}
  const resolved = await credentials.resolve(brandString<CredentialRef>(config.credentialRef))
  return resolved === undefined ? {} : { OPENCODE_API_KEY: resolved.value }
}

/** Start one OpenCode turn with the deployment credential and validated executable path. */
async function startTurn(
  ctx: Context,
  config: Config,
  ledger: OpencodeServerLedger,
  spec: ExternalHarnessSpec,
): Promise<ExternalHarnessRun> {
  const credentialEnv = await resolveCredentialEnv(ctx, config)
  return startOpencodeRun(spec, {
    opencodePath: config.opencodePath,
    credentialEnv,
    serverStartTimeoutMs: config.serverStartTimeoutMs,
    ledger,
    ...config.model === undefined ? {} : { model: config.model },
    onError: (error: unknown) => {
      ctx.logger.warn(`external-harness-opencode: ${String(error)}`)
    },
  })
}

/**
 * Register the OpenCode provider on `ctx.externalHarness`.
 * @param ctx - context carrying the external-harness registry.
 * @param config - executable path, credential reference, optional model, timeout, and ledger directory.
 */
export function apply(ctx: Context, config: Config): void {
  const ledger = new OpencodeServerLedger(config.ledgerDirectory)
  // Reap servers whose owning harness process is gone before accepting new runs.
  const reaped = ledger.reapOrphans()
  if (reaped.length > 0) {
    ctx.logger.info(`external-harness-opencode: reaped ${reaped.length} orphaned server process group(s)`)
  }
  const provider: ExternalHarnessProvider = {
    name: providerName,
    displayName: 'OpenCode',
    capabilities: { resume: true, steer: false, approvals: true },
    start: spec => startTurn(ctx, config, ledger, spec),
  }
  ctx.effect(
    () => ctx.externalHarness.registerProvider(provider),
    'externalHarnessOpencode.register()',
  )
}
