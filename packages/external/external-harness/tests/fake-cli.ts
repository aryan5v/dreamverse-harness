/** Fake subprocess service for local CLI probes: a fixed executable lookup and fixed output per argument list. */
import type { SubprocessHandle, SubprocessOutcome, SubprocessRuntime, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'

/** One scripted command result. */
export interface FakeCliOutput {
  readonly output: string
  readonly exitCode?: number
}

/** The fake service plus the spawn requests it received. */
export type FakeCliSubprocess = Pick<SubprocessRuntime, 'resolveExecutable' | 'spawn'> & {
  readonly spawned: SubprocessSpawnSpec[]
}

/**
 * A collected-output handle whose outcome and streams are fixed.
 * @param done - the outcome promise.
 * @param stdout - collected stdout text.
 * @param stderr - collected stderr text.
 * @returns the handle.
 */
export function collectedHandle(done: Promise<SubprocessOutcome>, stdout: string, stderr = ''): SubprocessHandle {
  const reader = (text: string) => ({ readFrom: () => ({ text, nextOffset: text.length, lossy: false }) })
  return {
    control: undefined,
    stdin: undefined,
    stdout: undefined,
    stderr: undefined,
    collected: { stdout: reader(stdout), stderr: reader(stderr) },
    done,
    terminate: () => {},
    waitForExit: async () => true,
  }
}

/**
 * Build a fake subprocess service. Lookups resolve to `path` (or fail when absent); a spawn answers with the output
 * scripted for its arguments after the executable, or empty output with exit code 0.
 * @param path - the executable every lookup resolves to; absent means not installed.
 * @param outputs - scripted results keyed by the space-joined arguments.
 * @returns the fake service.
 */
export function fakeCliSubprocess(path: string | undefined, outputs: Record<string, FakeCliOutput> = {}): FakeCliSubprocess {
  const spawned: SubprocessSpawnSpec[] = []
  return {
    spawned,
    resolveExecutable: async (command: string) => {
      if (path === undefined) throw new Error(`${command} was not found`)
      return path
    },
    spawn: (spec: SubprocessSpawnSpec) => {
      spawned.push(spec)
      const scripted = outputs[spec.argv.slice(1).join(' ')] ?? { output: '' }
      return collectedHandle(Promise.resolve({ exitCode: scripted.exitCode ?? 0, signal: null }), scripted.output)
    },
  }
}
