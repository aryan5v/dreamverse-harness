/**
 * Function plugin registering the `codex` external-harness provider: the
 * user's installed Codex CLI, detected on the host and driven through its
 * app-server JSON-RPC protocol on its own login, with the deployment's MCP
 * tools, developer instructions, permission level, and optional Codex home
 * injected per conversation.
 *
 * @module @deepseek-ai/dsh-external-harness-codex
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { LocalCli, subprocessCliHost } from '@deepseek-ai/dsh-external-harness'
import type {
  ExternalHarnessProvider,
  ExternalHarnessRun,
  ExternalHarnessSpec,
  LocalCliAuth,
  LocalCliRunResult,
} from '@deepseek-ai/dsh-external-harness'
import { startCodexRun } from './run.ts'
import type { CodexAutoSandbox } from './wire.ts'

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
  /** Explicit path to the `codex` executable; when unset, `codex` is looked up on `PATH`, then in {@link searchDirectories}. */
  codexPath?: string
  /** Directories searched for `codex` after `PATH`; a leading `~` expands to the user's home. */
  searchDirectories: string[]
  /** Deadline of each read-only status probe (`--version`, `login status`), in milliseconds. */
  probeTimeoutMs: number
  /** Deadline of `codex update`, in milliseconds. */
  updateTimeoutMs: number
  /**
   * Sandbox of the `auto` permission level, whose approval requests go to
   * Codex's automatic reviewer: `danger-full-access` gives commands the whole
   * machine; `workspace-write` confines them to the project and sends every
   * escalation to the reviewer.
   */
  autoSandbox: CodexAutoSandbox
}

/** Validated provider configuration with its deployment defaults. */
export const Config: z<Partial<Config>, Config> = z.object({
  codexHome: z.string().min(1),
  codexPath: z.string().min(1),
  searchDirectories: z.array(z.string().min(1)).default(['~/.local/bin', '/opt/homebrew/bin', '/usr/local/bin']),
  probeTimeoutMs: z.natural().min(1).default(10_000),
  updateTimeoutMs: z.natural().min(1).default(300_000),
  autoSandbox: z.union(['workspace-write', 'danger-full-access'] as const).default('danger-full-access'),
})

/**
 * Read `codex login status`, which prints one sentence such as
 * `Logged in using ChatGPT` or `Not logged in`.
 * @param result - the probe's exit facts and combined output.
 * @returns the sign-in facts, with the sign-in method as the plan label.
 */
export function parseCodexAuth(result: LocalCliRunResult): LocalCliAuth {
  const method = /^Logged in using (?:an? )?(.+)$/m.exec(result.output)?.[1]?.trim()
  if (result.exitCode !== 0 || method === undefined) return { signedIn: false }
  return { signedIn: true, plan: method.charAt(0).toUpperCase() + method.slice(1) }
}

/** Start one Codex turn on the detected CLI and its own login. */
async function startTurn(
  ctx: Context,
  config: Config,
  cli: LocalCli,
  spec: ExternalHarnessSpec,
): Promise<ExternalHarnessRun> {
  const executable = await cli.ready(true)
  return startCodexRun(spec, {
    spawn: spawnSpec => ctx.subprocess.spawn(spawnSpec),
    executable,
    autoSandbox: config.autoSandbox,
    ...config.codexHome === undefined ? {} : { codexHome: config.codexHome },
    onError: (error: unknown) => {
      ctx.logger.warn(`external-harness-codex: ${error instanceof Error ? error.message : String(error)}`)
    },
  })
}

/**
 * Register the Codex provider on `ctx.externalHarness`.
 * @param ctx - context carrying the external-harness registry and subprocess service.
 * @param config - optional Codex home and CLI path, search directories, probe deadlines, and the auto sandbox.
 */
export function apply(ctx: Context, config: Config): void {
  const cli = new LocalCli({
    displayName: 'Codex',
    command: 'codex',
    ...config.codexPath === undefined ? {} : { configuredPath: config.codexPath },
    searchDirectories: config.searchDirectories,
    ...config.codexHome === undefined ? {} : { env: { CODEX_HOME: config.codexHome } },
    probeTimeoutMs: config.probeTimeoutMs,
    updateTimeoutMs: config.updateTimeoutMs,
    authArgs: ['login', 'status'],
    parseAuth: parseCodexAuth,
    updateArgs: ['update'],
    loginArgs: ['login'],
  }, subprocessCliHost(ctx.subprocess), process.env['PATH'])
  const provider: ExternalHarnessProvider = {
    name: providerName,
    displayName: 'Codex',
    capabilities: { resume: true, steer: false, approvals: true },
    cli,
    start: spec => startTurn(ctx, config, cli, spec),
  }
  ctx.effect(
    () => ctx.externalHarness.registerProvider(provider),
    'externalHarnessCodex.register()',
  )
}
