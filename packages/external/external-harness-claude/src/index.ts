/**
 * Function plugin registering the `claude-code` external-harness provider: the
 * user's installed Claude Code CLI, detected on the host and driven through the
 * official Agent SDK on its own login, with the deployment's MCP tools and
 * permission level injected per conversation.
 *
 * @module @deepseek-ai/dsh-external-harness-claude
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CredentialRef } from '@deepseek-ai/dsh-credentials'
// Side-effect type import: declaration-merges `ctx.credentials` used for the token ref.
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
import { startClaudeCodeRun } from './run.ts'

/** Registry name and conversation-operator id for this provider. */
export const providerName = 'claude-code'

/** Provider plugin name used by Cordis diagnostics and the Loader. */
export const name = 'external-harness-claude'

/** Services required before the provider can register. */
export const inject = ['externalHarness', 'subprocess']

/** Plugin configuration. */
export interface Config {
  /**
   * Optional credential reference resolved through `ctx.credentials` and
   * exported to the CLI as `CLAUDE_CODE_OAUTH_TOKEN`. Unset, or resolving to
   * nothing, runs the CLI on its own `claude auth login`.
   */
  credentialRef?: string
  /** Explicit path to the Claude Code executable; when unset, `claude` is looked up on `PATH`, then in {@link searchDirectories}. */
  pathToClaudeCodeExecutable?: string
  /** Directories searched for `claude` after `PATH`; a leading `~` expands to the user's home. */
  searchDirectories: string[]
  /** Deadline of each read-only status probe (`--version`, `auth status`), in milliseconds. */
  probeTimeoutMs: number
  /** Deadline of `claude update`, in milliseconds. */
  updateTimeoutMs: number
}

/** Validated provider configuration with its deployment defaults. */
export const Config: z<Partial<Config>, Config> = z.object({
  credentialRef: z.string().min(1),
  pathToClaudeCodeExecutable: z.string().min(1),
  searchDirectories: z.array(z.string().min(1)).default(['~/.local/bin', '~/.claude/local', '/opt/homebrew/bin', '/usr/local/bin']),
  probeTimeoutMs: z.natural().min(1).default(10_000),
  updateTimeoutMs: z.natural().min(1).default(300_000),
})

/**
 * Read `claude auth status --json`. Only the sign-in flag and the plan label
 * are kept; the email, organization, and other account fields are dropped.
 * @param result - the probe's exit facts and combined output.
 * @returns the sign-in facts.
 */
export function parseClaudeAuth(result: LocalCliRunResult): LocalCliAuth {
  const json = result.output.slice(result.output.indexOf('{'), result.output.lastIndexOf('}') + 1)
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch (_notJson: unknown) {
    // A CLI too old for `--json`, or one that printed an error, reports no usable sign-in.
    return { signedIn: false }
  }
  if (typeof parsed !== 'object' || parsed === null || Reflect.get(parsed, 'loggedIn') !== true) return { signedIn: false }
  const subscription: unknown = Reflect.get(parsed, 'subscriptionType')
  const method: unknown = Reflect.get(parsed, 'authMethod')
  const plan = typeof subscription === 'string' && subscription !== ''
    ? subscription.slice(0, 1).toUpperCase() + subscription.slice(1)
    : typeof method === 'string' && method !== '' ? method : undefined
  return plan === undefined ? { signedIn: true } : { signedIn: true, plan }
}

/** Resolve the configured credential into the CLI environment, when one is configured and present. */
async function resolveCredentialEnv(ctx: Context, config: Config): Promise<Record<string, string>> {
  const credentials = ctx.get('credentials')
  if (credentials === undefined || config.credentialRef === undefined) return {}
  const resolved = await credentials.resolve(brandString<CredentialRef>(config.credentialRef))
  return resolved === undefined ? {} : { CLAUDE_CODE_OAUTH_TOKEN: resolved.value }
}

/** Start one Claude Code turn on the detected CLI, requiring its own login unless a credential resolved. */
async function startTurn(
  ctx: Context,
  config: Config,
  cli: LocalCli,
  spec: ExternalHarnessSpec,
): Promise<ExternalHarnessRun> {
  const credentialEnv = await resolveCredentialEnv(ctx, config)
  const executable = await cli.ready(Object.keys(credentialEnv).length === 0)
  return startClaudeCodeRun(spec, {
    credentialEnv,
    pathToClaudeCodeExecutable: executable,
    onError: (error: unknown) => {
      ctx.logger.warn(`external-harness-claude: ${error instanceof Error ? error.message : String(error)}`)
    },
  })
}

/**
 * Register the Claude Code provider on `ctx.externalHarness`.
 * @param ctx - context carrying the external-harness registry and subprocess service.
 * @param config - optional credential reference and CLI path, search directories, and probe deadlines.
 */
export function apply(ctx: Context, config: Config): void {
  const cli = new LocalCli({
    displayName: 'Claude Code',
    command: 'claude',
    ...config.pathToClaudeCodeExecutable === undefined ? {} : { configuredPath: config.pathToClaudeCodeExecutable },
    searchDirectories: config.searchDirectories,
    probeTimeoutMs: config.probeTimeoutMs,
    updateTimeoutMs: config.updateTimeoutMs,
    authArgs: ['auth', 'status', '--json'],
    parseAuth: parseClaudeAuth,
    updateArgs: ['update'],
    loginArgs: ['auth', 'login'],
  }, subprocessCliHost(ctx.subprocess), process.env['PATH'])
  const provider: ExternalHarnessProvider = {
    name: providerName,
    displayName: 'Claude Code',
    capabilities: { resume: true, steer: false, approvals: true },
    cli,
    start: spec => startTurn(ctx, config, cli, spec),
  }
  ctx.effect(
    () => ctx.externalHarness.registerProvider(provider),
    'externalHarnessClaude.register()',
  )
}
