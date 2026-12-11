/**
 * Function plugin registering the `opencode` external-harness provider: the
 * user's installed OpenCode CLI, detected on the host, spawned as an owned
 * `opencode serve` process group on its own stored sign-in, and driven through
 * its HTTP API, with the deployment's MCP tools and permission level injected
 * per conversation.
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
import { LocalCli, subprocessCliHost } from '@deepseek-ai/dsh-external-harness'
import type {
  ExternalHarnessProvider,
  ExternalHarnessRun,
  ExternalHarnessSpec,
  LocalCliAuth,
  LocalCliRunResult,
} from '@deepseek-ai/dsh-external-harness'
// Side-effect type import: declaration-merges `ctx.subprocess` used for CLI probes.
import type {} from '@deepseek-ai/dsh-subprocess'
import { OpencodeServerLedger } from './ledger.ts'
import { startOpencodeRun } from './run.ts'

/** Registry name and conversation-operator id for this provider. */
export const providerName = 'opencode'

/** Provider plugin name used by Cordis diagnostics and the Loader. */
export const name = 'external-harness-opencode'

/** Services required before the provider can register. */
export const inject = ['externalHarness', 'subprocess']

/** Plugin configuration. */
export interface Config {
  /** Explicit path to the `opencode` executable; when unset, `opencode` is looked up on `PATH`, then in {@link searchDirectories}. */
  opencodePath?: string
  /** Directories searched for `opencode` after `PATH`; a leading `~` expands to the user's home. */
  searchDirectories: string[]
  /** Deadline of each read-only status probe (`--version`, `auth list`), in milliseconds. */
  probeTimeoutMs: number
  /** Deadline of `opencode upgrade`, in milliseconds. */
  updateTimeoutMs: number
  /**
   * Optional credential reference resolved through `ctx.credentials` and
   * exported to the server as `OPENCODE_API_KEY`. Unset, or resolving to
   * nothing, runs the server on the user's own `opencode auth login`.
   */
  credentialRef?: string
  /** Optional `provider/model` the session and prompts run on; OpenCode's own choice is used when unset. */
  model?: string
  /** How long an owned `opencode serve` may take to answer its health endpoint. */
  serverStartTimeoutMs: number
  /** Directory holding the owned-server ledger used to reap orphans after a crash. */
  ledgerDirectory: string
}

/** Validated provider configuration with its deployment defaults. */
export const Config: z<Partial<Config>, Config> = z.object({
  opencodePath: z.string().min(1),
  searchDirectories: z.array(z.string().min(1)).default(['~/.opencode/bin', '~/.local/bin', '/opt/homebrew/bin', '/usr/local/bin']),
  probeTimeoutMs: z.natural().min(1).default(10_000),
  updateTimeoutMs: z.natural().min(1).default(300_000),
  credentialRef: z.string().min(1),
  model: z.string().pattern(/^[^/]+\/[^/]+$/),
  serverStartTimeoutMs: z.natural().min(1).default(20_000),
  ledgerDirectory: z.string().min(1).default(join(tmpdir(), 'dsh-external-harness-opencode')),
})

/**
 * Read `opencode auth list`, which prints one `●  <provider> <type>` line per
 * stored credential. The provider names form the plan label.
 * @param result - the probe's exit facts and combined output.
 * @returns the sign-in facts.
 */
export function parseOpencodeAuth(result: LocalCliRunResult): LocalCliAuth {
  const providers = result.output.split('\n')
    .map(line => /^[│\s]*●\s+(.+?)(?:\s+(?:api|oauth|wellknown))?\s*$/.exec(line)?.[1])
    .filter(name => name !== undefined)
  if (result.exitCode !== 0 || providers.length === 0) return { signedIn: false }
  return { signedIn: true, plan: providers.join(', ') }
}

/** Resolve the configured credential into the server environment, when one is configured and present. */
async function resolveCredentialEnv(ctx: Context, config: Config): Promise<Record<string, string>> {
  const credentials = ctx.get('credentials')
  if (credentials === undefined || config.credentialRef === undefined) return {}
  const resolved = await credentials.resolve(brandString<CredentialRef>(config.credentialRef))
  return resolved === undefined ? {} : { OPENCODE_API_KEY: resolved.value }
}

/** Start one OpenCode turn on the detected CLI, requiring its own sign-in unless a credential resolved. */
async function startTurn(
  ctx: Context,
  config: Config,
  cli: LocalCli,
  ledger: OpencodeServerLedger,
  spec: ExternalHarnessSpec,
): Promise<ExternalHarnessRun> {
  const credentialEnv = await resolveCredentialEnv(ctx, config)
  const executable = await cli.ready(Object.keys(credentialEnv).length === 0)
  return startOpencodeRun(spec, {
    opencodePath: executable,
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
 * @param ctx - context carrying the external-harness registry and subprocess service.
 * @param config - optional executable path and credential reference, search directories, probe deadlines,
 *   optional model, server timeout, and ledger directory.
 */
export function apply(ctx: Context, config: Config): void {
  const ledger = new OpencodeServerLedger(config.ledgerDirectory)
  // Reap servers whose owning harness process is gone before accepting new runs.
  const reaped = ledger.reapOrphans()
  if (reaped.length > 0) {
    ctx.logger.info(`external-harness-opencode: reaped ${reaped.length} orphaned server process group(s)`)
  }
  const cli = new LocalCli({
    displayName: 'OpenCode',
    command: 'opencode',
    ...config.opencodePath === undefined ? {} : { configuredPath: config.opencodePath },
    searchDirectories: config.searchDirectories,
    probeTimeoutMs: config.probeTimeoutMs,
    updateTimeoutMs: config.updateTimeoutMs,
    authArgs: ['auth', 'list'],
    parseAuth: parseOpencodeAuth,
    updateArgs: ['upgrade'],
    loginArgs: ['auth', 'login'],
  }, subprocessCliHost(ctx.subprocess), process.env['PATH'])
  const provider: ExternalHarnessProvider = {
    name: providerName,
    displayName: 'OpenCode',
    capabilities: { resume: true, steer: false, approvals: true },
    cli,
    start: spec => startTurn(ctx, config, cli, ledger, spec),
  }
  ctx.effect(
    () => ctx.externalHarness.registerProvider(provider),
    'externalHarnessOpencode.register()',
  )
}
