/**
 * Local CLI detection shared by external-harness providers: locate the
 * installed executable (configured path first, else `PATH` plus configured
 * well-known directories), read its version and sign-in state with bounded
 * read-only probes, cache the result until an explicit refresh, and run the
 * CLI's own fixed update command.
 *
 * @module @deepseek-ai/dsh-external-harness/cli
 */

import { homedir } from 'node:os'
import { delimiter } from 'node:path'
import { expandHomePath } from '@deepseek-ai/dsh-home-paths'
import type { SubprocessHandle, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type { ExternalHarnessCli, ExternalHarnessCliCommandResult, ExternalHarnessCliStatus } from './types.ts'

/** In-memory cap on each collected probe or update stream, in bytes. */
const OUTPUT_MAX_BYTES = 64 * 1024

/** Characters of combined output an update result keeps. */
const OUTPUT_TAIL_CHARS = 2000

/** Grace between the termination tiers of a probe that overran its deadline. */
const TERMINATE_GRACE_MS = 1000

/** Terminal escape sequences (colors, cursor movement) that CLIs print even into pipes. */
const ANSI_PATTERN = /\u001B\[[0-?]*[ -/]*[@-~]/g

/** One finished command: exit facts and its combined output, reported independently. */
export interface LocalCliRunResult {
  /** Exit code; null when the process died from a signal or never exited before its deadline. */
  readonly exitCode: number | null
  /** Whether the deadline fired before the process exited. */
  readonly timedOut: boolean
  /** Combined stdout and stderr with terminal escape sequences removed. */
  readonly output: string
}

/** The host operations a {@link LocalCli} needs: executable lookup and bounded command runs. */
export interface LocalCliHost {
  /**
   * Resolve an executable.
   * @param command - an absolute path or a bare name looked up on `searchPath`.
   * @param searchPath - the `PATH` value bare names are resolved against.
   * @returns the absolute executable path, or undefined when nothing executable is there.
   */
  resolve(command: string, searchPath: string): Promise<string | undefined>
  /**
   * Run one command to completion with a deadline.
   * @param argv - the executable path and its arguments; never shell-interpreted.
   * @param env - explicit child environment entries, including the `PATH` script shebangs resolve their interpreter on.
   * @param timeoutMs - the deadline after which the process is terminated.
   * @returns exit facts and combined output.
   */
  run(argv: readonly string[], env: Readonly<Record<string, string>>, timeoutMs: number): Promise<LocalCliRunResult>
}

/** The sign-in facts one auth probe reports. */
export interface LocalCliAuth {
  /** Whether the CLI reported a usable sign-in. */
  readonly signedIn: boolean
  /** Subscription or sign-in method label, without account identifiers. */
  readonly plan?: string
}

/** Fully resolved description of one CLI. */
export interface LocalCliSpec {
  /** Product name used in actionable errors (for example `Claude Code`). */
  readonly displayName: string
  /** Bare executable name looked up when no path is configured (for example `claude`). */
  readonly command: string
  /** Explicit executable path; when set, no search happens. */
  readonly configuredPath?: string
  /** Directories searched after `PATH`; a leading `~` expands to the user's home. */
  readonly searchDirectories: readonly string[]
  /** Explicit environment entries every probe and update sees (for example `CODEX_HOME`). */
  readonly env?: Readonly<Record<string, string>>
  /** Deadline of each read-only probe, in milliseconds. */
  readonly probeTimeoutMs: number
  /** Deadline of the update command, in milliseconds. */
  readonly updateTimeoutMs: number
  /** Arguments of the read-only sign-in probe. */
  readonly authArgs: readonly string[]
  /**
   * Read the sign-in probe's result.
   * @param result - the probe's exit facts and combined output.
   * @returns the sign-in facts.
   */
  readonly parseAuth: (result: LocalCliRunResult) => LocalCliAuth
  /** Arguments of the CLI's own update command. */
  readonly updateArgs: readonly string[]
  /** Arguments of the CLI's own sign-in command. */
  readonly loginArgs: readonly string[]
}

/**
 * Remove terminal escape sequences from CLI output.
 * @param text - raw output.
 * @returns the text without escape sequences.
 */
export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, '')
}

/**
 * Build the search path for bare executable names: the ambient `PATH`, then
 * each configured directory with `~` expanded.
 * @param ambient - the current `PATH` value, possibly absent.
 * @param directories - the configured well-known directories.
 * @returns the joined search path.
 */
export function cliSearchPath(ambient: string | undefined, directories: readonly string[]): string {
  const entries = [...(ambient ?? '').split(delimiter), ...directories.map(expandHomePath)]
  return [...new Set(entries.filter(entry => entry !== ''))].join(delimiter)
}

/**
 * Read the first dotted version number a `--version` probe printed.
 * @param output - the probe output.
 * @returns the version, or undefined when none was printed.
 */
export function parseVersion(output: string): string | undefined {
  return /\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?/.exec(output)?.[0]
}

/**
 * A provider's installed CLI: cached status, readiness checks with actionable
 * errors, and the fixed update command.
 */
export class LocalCli implements ExternalHarnessCli {
  private cached: Promise<ExternalHarnessCliStatus> | undefined
  private readonly searchPath: string
  private readonly env: Readonly<Record<string, string>>

  /**
   * @param spec - the CLI's names, search directories, deadlines, and fixed commands.
   * @param host - executable lookup and bounded command runs.
   * @param ambientPath - the `PATH` searched before the configured directories.
   */
  constructor(
    private readonly spec: LocalCliSpec,
    private readonly host: LocalCliHost,
    ambientPath: string | undefined,
  ) {
    this.searchPath = cliSearchPath(ambientPath, spec.searchDirectories)
    this.env = { ...spec.env, PATH: this.searchPath }
  }

  /** The command a user runs in a terminal to sign the CLI in. */
  get loginCommand(): readonly string[] {
    return [this.spec.command, ...this.spec.loginArgs]
  }

  /** The command {@link update} runs. */
  get updateCommand(): readonly string[] {
    return [this.spec.command, ...this.spec.updateArgs]
  }

  /**
   * Read the CLI status, probing on first use and after an explicit refresh.
   * @param refresh - whether to discard the cached status and probe again.
   * @returns the cached or freshly probed status.
   */
  status(refresh: boolean): Promise<ExternalHarnessCliStatus> {
    if (refresh || this.cached === undefined) this.cached = this.probe()
    return this.cached
  }

  /**
   * Run the CLI's own update command, then discard the cached status.
   * @returns whether the update succeeded, with its output tail.
   */
  async update(): Promise<ExternalHarnessCliCommandResult> {
    const status = await this.status(false)
    if (status.path === undefined) {
      return { ok: false, output: `${this.spec.displayName} is not installed.` }
    }
    const result = await this.host.run([status.path, ...this.spec.updateArgs], this.env, this.spec.updateTimeoutMs)
    this.cached = undefined
    const tail = result.output.trim().slice(-OUTPUT_TAIL_CHARS)
    const output = result.timedOut ? `${tail}\nStopped after ${this.spec.updateTimeoutMs} ms.`.trim() : tail
    return { ok: !result.timedOut && result.exitCode === 0, output }
  }

  /**
   * Resolve the executable a run starts, failing with one actionable sentence
   * when the CLI is missing or, when `requireSignIn`, signed out. A negative
   * cached status is probed again first, so a sign-in made since the last
   * probe counts.
   * @param requireSignIn - whether the run relies on the CLI's own sign-in.
   * @returns the absolute executable path.
   * @throws Error naming the command to run when the CLI is missing or signed out.
   */
  async ready(requireSignIn: boolean): Promise<string> {
    let status = await this.status(false)
    if (status.path === undefined || (requireSignIn && !status.signedIn)) status = await this.status(true)
    const login = this.loginCommand.join(' ')
    if (status.path === undefined) {
      throw new Error(`${this.spec.displayName} is not installed on this computer: install it, then run \`${login}\` in a terminal.`)
    }
    if (requireSignIn && !status.signedIn) {
      throw new Error(`${this.spec.displayName} is signed out: run \`${login}\` in a terminal, then try again.`)
    }
    return status.path
  }

  private async probe(): Promise<ExternalHarnessCliStatus> {
    const path = await this.host.resolve(this.spec.configuredPath ?? this.spec.command, this.searchPath)
    if (path === undefined) return { installed: false, signedIn: false }
    const [version, auth] = await Promise.all([
      this.host.run([path, '--version'], this.env, this.spec.probeTimeoutMs),
      this.host.run([path, ...this.spec.authArgs], this.env, this.spec.probeTimeoutMs),
    ])
    const versionText = parseVersion(version.output)
    const signIn = auth.timedOut ? { signedIn: false } : this.spec.parseAuth(auth)
    return {
      installed: true,
      path,
      ...versionText === undefined ? {} : { version: versionText },
      signedIn: signIn.signedIn,
      ...signIn.plan === undefined ? {} : { plan: signIn.plan },
    }
  }
}

/**
 * Bind {@link LocalCliHost} to the shared subprocess service. Probes run in
 * the user's home directory with the service's credential-scrubbed
 * environment, the given entries, and `NO_COLOR`.
 * @param subprocess - the shared subprocess service.
 * @returns the host operations.
 */
export function subprocessCliHost(subprocess: Pick<SubprocessRuntime, 'resolveExecutable' | 'spawn'>): LocalCliHost {
  return {
    async resolve(command, searchPath) {
      try {
        return await subprocess.resolveExecutable(command, { PATH: searchPath })
      } catch (_notFound: unknown) {
        // A missing or non-executable file is the "not installed" status this lookup reports.
        return undefined
      }
    },
    async run(argv, env, timeoutMs) {
      const deadline = AbortSignal.timeout(timeoutMs)
      let handle: SubprocessHandle
      try {
        handle = subprocess.spawn({
          argv,
          cwd: homedir(),
          stdio: { stdin: 'ignore', stdout: { maxBytes: OUTPUT_MAX_BYTES }, stderr: { maxBytes: OUTPUT_MAX_BYTES } },
          graceMs: TERMINATE_GRACE_MS,
          signal: deadline,
          env: { ...env, NO_COLOR: '1' },
        })
      } catch (refused: unknown) {
        // The service refused the spawn before any process existed; the caller reads it as a failed run.
        return { exitCode: null, timedOut: false, output: refused instanceof Error ? refused.message : String(refused) }
      }
      let exitCode: number | null = null
      try {
        exitCode = (await handle.done).exitCode
      } catch (_spawnFailure: unknown) {
        // A command that could not start reports no exit code; its output, if any, stays readable below.
      }
      /* v8 ignore start -- collect-mode stdio always yields both readers. */
      const stdout = handle.collected.stdout?.readFrom(0).text ?? ''
      const stderr = handle.collected.stderr?.readFrom(0).text ?? ''
      /* v8 ignore stop */
      return { exitCode, timedOut: deadline.aborted, output: stripAnsi(`${stdout}${stderr}`) }
    },
  }
}
