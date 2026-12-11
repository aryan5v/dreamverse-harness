/**
 * One external-harness turn on the installed Codex app-server: spawn the
 * detected `codex` executable, complete the JSON-RPC handshake, open or resume the
 * native thread, start the turn, and publish the normalized event stream only
 * after the turn id is authoritative. Teardown releases the managed process
 * range to quiescence.
 *
 * @module @deepseek-ai/dsh-external-harness-codex/run
 */

import type { ExternalHarnessEvent, ExternalHarnessRun, ExternalHarnessSpec } from '@deepseek-ai/dsh-external-harness'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { CodexAppServerWire } from './wire.ts'
import type { CodexAutoSandbox } from './wire.ts'

/** Fixed grace between process-termination tiers for one app-server run. */
export const DEFAULT_DISPOSE_GRACE_MS = 3_000

/**
 * The app-server command of the installed Codex CLI.
 * @param executable - absolute path of the detected `codex` executable.
 * @returns the executable and the fixed app-server arguments.
 */
export function codexAppServerArgv(executable: string): string[] {
  return [executable, 'app-server', '--stdio']
}

/** Fully resolved inputs for one app-server run. */
export interface CodexRunOptions {
  /** Shared subprocess service spawn operation. */
  readonly spawn: (spec: SubprocessSpawnSpec) => SubprocessHandle
  /** Absolute path of the installed `codex` executable. */
  readonly executable: string
  /** The sandbox mode the `auto` permission level runs in. */
  readonly autoSandbox: CodexAutoSandbox
  /** Optional Codex home directory exported as `CODEX_HOME` for account isolation. */
  readonly codexHome?: string
  /** Host diagnostic sink for best-effort teardown and interrupt failures. */
  readonly onError?: (error: unknown) => void
}

function normalizeError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value))
}

/** Release the app-server connection, terminate its process range, and await quiescence. */
async function releaseChild(
  child: SubprocessHandle,
  stdin: NonNullable<SubprocessHandle['stdin']>,
  wire: CodexAppServerWire,
  onError: ((error: unknown) => void) | undefined,
): Promise<void> {
  wire.close()
  try {
    stdin.end()
  } catch (error: unknown) {
    // A concurrently closed stdin does not change range ownership below.
    onError?.(error)
  }
  child.terminate()
  try {
    await child.waitForExit()
    await child.done.catch(() => {})
  } catch (error: unknown) {
    onError?.(error)
  }
}

/** One live app-server turn: the wire's event stream and the owned process range. */
class CodexExternalRun implements ExternalHarnessRun {
  private disposed = false

  /**
   * @param wire - the app-server protocol connection and event channel.
   * @param child - the shared-service handle that owns the process range.
   * @param stdin - the child's stdin, closed during release.
   * @param detach - removes the caller-abort listener installed at start.
   * @param onError - host diagnostic sink for best-effort release failures.
   */
  constructor(
    private readonly wire: CodexAppServerWire,
    private readonly child: SubprocessHandle,
    private readonly stdin: NonNullable<SubprocessHandle['stdin']>,
    private readonly detach: () => void,
    private readonly onError: ((error: unknown) => void) | undefined,
  ) {}

  /** The native Codex thread id once the thread was created or resumed. */
  nativeId(): string | undefined {
    return this.wire.nativeId()
  }

  /** The turn's normalized events. */
  get events(): AsyncIterable<ExternalHarnessEvent> {
    return this.wire.events
  }

  /** Ask the app-server to stop the running turn. */
  interrupt(): Promise<void> {
    return this.wire.interrupt()
  }

  /** Close the protocol, terminate the process range, and await quiescence. Idempotent. */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.detach()
    await releaseChild(this.child, this.stdin, this.wire, this.onError)
  }
}

/**
 * Start one external-harness turn on the installed Codex app-server.
 * @param spec - the resolved workspace, prompt, resume id, MCP grant, permission level, and abort signal.
 * @param options - the subprocess spawn operation, executable, auto sandbox, optional Codex home, and diagnostic sink.
 * @returns the live run after the thread and turn were accepted.
 */
export async function startCodexRun(
  spec: ExternalHarnessSpec,
  options: CodexRunOptions,
): Promise<ExternalHarnessRun> {
  if (spec.signal.aborted) {
    throw new Error('external-harness-codex: the turn was aborted before app-server startup')
  }
  let child: SubprocessHandle
  try {
    child = options.spawn({
      argv: codexAppServerArgv(options.executable),
      cwd: spec.cwd,
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
      graceMs: DEFAULT_DISPOSE_GRACE_MS,
      env: {
        ...options.codexHome === undefined ? {} : { CODEX_HOME: options.codexHome },
        ...spec.env,
      },
    })
  } catch (error: unknown) {
    throw normalizeError(error)
  }
  const stdout = child.stdout as NonNullable<SubprocessHandle['stdout']>
  const stdin = child.stdin as NonNullable<SubprocessHandle['stdin']>
  const stderr = child.stderr as NonNullable<SubprocessHandle['stderr']>
  const wire = new CodexAppServerWire({
    input: stdout,
    output: stdin,
    permissionMode: spec.permissionMode,
    autoSandbox: options.autoSandbox,
    approve: spec.approve,
    ...options.onError === undefined ? {} : { onError: options.onError },
    ...spec.mcp === null ? {} : { mcpServer: spec.mcp.name },
  })
  // Draining stderr keeps a noisy app-server from blocking on a full pipe.
  stderr.resume()
  const onAbort = (): void => { void wire.interrupt() }
  const detach = (): void => { spec.signal.removeEventListener('abort', onAbort) }
  spec.signal.addEventListener('abort', onAbort, { once: true })

  try {
    wire.start()
    await wire.initialize(spec.signal)
    await wire.openThread(spec, spec.signal)
    await wire.startTurn(spec.prompt, spec.signal)
  } catch (error: unknown) {
    detach()
    await releaseChild(child, stdin, wire, options.onError)
    throw normalizeError(error)
  }
  return new CodexExternalRun(wire, child, stdin, detach, options.onError)
}
