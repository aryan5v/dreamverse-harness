/**
 * Owned-server ledger for the OpenCode provider. Every `opencode serve` process
 * group this deployment starts is recorded under a private directory together
 * with the harness process that owns it; a later boot reaps only entries whose
 * owner process is gone, so a crashed harness does not leave orphaned servers
 * behind while a concurrently running harness keeps its own. Entries are
 * written through a rename so a concurrent reader never sees a partial file.
 *
 * @module @deepseek-ai/dsh-external-harness-opencode/ledger
 */

import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** One owned OpenCode server process group recorded in the ledger. */
export interface OpencodeServerEntry {
  /** Ledger record generation; a future incompatible layout bumps this. */
  readonly version: 1
  /** Process id of the harness instance that owns the server. */
  readonly owner: number
  /** Process id of the spawned `opencode serve`; the detached process-group id. */
  readonly pgid: number
  /** Port the server listens on. */
  readonly port: number
  /** Executable that was spawned. */
  readonly command: string
  /** Argument vector the executable received. */
  readonly args: readonly string[]
  /** ISO timestamp of the spawn, for diagnostics. */
  readonly startedAt: string
}

/**
 * True when a process with this id exists.
 * @param pid - process id to probe.
 * @returns whether the process exists or is running under another user.
 */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error: unknown) {
    // ESRCH means the process is gone; any other failure (EPERM) means it exists.
    return (error as { code?: string }).code !== 'ESRCH'
  }
}

/**
 * True when a process group still has at least one member.
 * @param pgid - process-group id to probe.
 * @returns whether the group has a live member.
 */
export function isProcessGroupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * Stop one process group, ignoring a group that already exited.
 * @param pgid - process-group id to signal.
 */
export function killProcessGroup(pgid: number): void {
  try {
    process.kill(-pgid, 'SIGKILL')
  } catch {
    // ESRCH means every member already exited; the ledger entry is still cleared.
  }
}

/** Parse one ledger file, or undefined when it is missing or malformed. */
function readEntry(path: string): OpencodeServerEntry | undefined {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown
    if (typeof parsed !== 'object' || parsed === null) return undefined
    const record = parsed as Record<string, unknown>
    return typeof record['owner'] === 'number' &&
        typeof record['pgid'] === 'number' &&
        typeof record['port'] === 'number'
      ? parsed as OpencodeServerEntry
      : undefined
  } catch {
    return undefined
  }
}

/**
 * Ledger of the OpenCode server process groups this deployment owns.
 * All operations are synchronous and best-effort; a concurrent process racing
 * the same directory only ever loses a stale entry.
 */
export class OpencodeServerLedger {
  /** @param directory - directory holding one `<pgid>.json` file per owned server. */
  constructor(private readonly directory: string) {}

  /**
   * Record one newly spawned server.
   * @param entry - the server's owner, process-group identity, and launch details.
   */
  track(entry: OpencodeServerEntry): void {
    mkdirSync(this.directory, { recursive: true })
    const target = join(this.directory, `${entry.pgid}.json`)
    const temporary = `${target}.tmp`
    writeFileSync(temporary, JSON.stringify(entry))
    renameSync(temporary, target)
  }

  /**
   * Remove one server's entry.
   * @param pgid - process-group id whose entry no longer describes a live server.
   */
  forget(pgid: number): void {
    try {
      unlinkSync(join(this.directory, `${pgid}.json`))
    } catch {
      // The entry was already removed or never written.
    }
  }

  /**
   * Kill every recorded process group whose owning harness process is gone and
   * clear those entries. Entries owned by a live process are left untouched.
   * @returns the process-group ids that were alive and signalled.
   */
  reapOrphans(): number[] {
    let names: string[]
    try {
      names = readdirSync(this.directory)
    } catch {
      // No ledger directory yet means no owned server has ever been recorded.
      return []
    }
    const reaped: number[] = []
    for (const name of names) {
      const match = /^(\d+)\.json$/.exec(name)
      if (match === null) continue
      const entry = readEntry(join(this.directory, name))
      if (entry !== undefined && entry.owner !== process.pid && isProcessAlive(entry.owner)) continue
      if (entry !== undefined && isProcessGroupAlive(entry.pgid)) {
        killProcessGroup(entry.pgid)
        reaped.push(entry.pgid)
      }
      this.forget(Number(match[1]))
    }
    return reaped
  }
}
