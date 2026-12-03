/**
 * Owned `opencode serve` process lifecycle for the OpenCode provider. The
 * provider spawns the user's installed binary as a detached process group on a
 * loopback port, records it in the owned-server ledger, waits for its health
 * endpoint, and stops the whole group on teardown. It never connects to a
 * server it did not spawn, so MCP injection cannot leak into another client's
 * server.
 *
 * @module @deepseek-ai/dsh-external-harness-opencode/server
 */

import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import { checkHealth } from './client.ts'
import type { OpencodeConnection } from './client.ts'
import { killProcessGroup, OpencodeServerLedger } from './ledger.ts'

/** Loopback host every owned server binds. */
export const OPENCODE_HOSTNAME = '127.0.0.1'

/** Delay between readiness probes while the server starts. */
const READY_POLL_INTERVAL_MS = 50

/** Cap on the startup diagnostics retained for a failed spawn. */
const STARTUP_OUTPUT_LIMIT = 4096

/** One spawned `opencode serve` process group and its connection details. */
export interface OwnedOpencodeServer {
  /** Loopback connection for the server. */
  readonly connection: OpencodeConnection
  /** Process-group id of the detached server. */
  readonly pgid: number
  /** Stop the process group and clear its ledger entry. Idempotent. */
  stop(): Promise<void>
}

/** Resolved inputs for one owned-server spawn. */
export interface StartOwnedServerInput {
  /** Executable to spawn (the validated `opencodePath`). */
  readonly command: string
  /** Working directory the server starts in. */
  readonly cwd: string
  /** Credential-scrubbed environment layered with the deployment's credentials. */
  readonly env: Record<string, string>
  /** How long to wait for the health endpoint before failing. */
  readonly timeoutMs: number
  /** Ledger that records the spawned process group. */
  readonly ledger: OpencodeServerLedger
}

/** Human-readable message for an unknown thrown value. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Sleep for one readiness interval. */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}

/**
 * Reserve a free loopback TCP port.
 * @returns the port number the operating system assigned.
 */
export function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, OPENCODE_HOSTNAME, () => {
      const address = probe.address()
      if (address === null || typeof address === 'string') {
        probe.close(() => { reject(new Error('OpenCode port probe did not bind a TCP address')) })
        return
      }
      probe.close(() => { resolve(address.port) })
    })
  })
}

/**
 * Spawn one owned `opencode serve`, wait for it to answer its health probe, and
 * return the live process group.
 * @param input - executable, workspace, environment, timeout, and ledger.
 * @returns the running server after its health endpoint answered.
 * @throws when the executable cannot start, exits early, or never becomes ready.
 */
export async function startOwnedOpencodeServer(input: StartOwnedServerInput): Promise<OwnedOpencodeServer> {
  const port = await findFreePort()
  const password = randomBytes(32).toString('base64url')
  const args = ['serve', `--hostname=${OPENCODE_HOSTNAME}`, `--port=${port}`]
  const child = spawn(input.command, args, {
    cwd: input.cwd,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...input.env, OPENCODE_SERVER_PASSWORD: password },
  })
  let output = ''
  const capture = (chunk: Buffer): void => {
    output = `${output}${chunk.toString()}`.slice(-STARTUP_OUTPUT_LIMIT)
  }
  child.stdout.on('data', capture)
  child.stderr.on('data', capture)
  let exitCode: number | null | undefined
  child.once('exit', (code) => { exitCode = code })
  const spawned = new Promise<void>((resolve, reject) => {
    child.once('error', (error) => {
      reject(new Error(`cannot start OpenCode server "${input.command}": ${messageOf(error)}`))
    })
    child.once('spawn', () => { resolve() })
  })
  await spawned
  const pid = child.pid
  if (pid === undefined) {
    throw new Error(`failed to spawn OpenCode server process "${input.command}"`)
  }
  // The entry is written before readiness so a crash between spawn and ready is reapable.
  input.ledger.track({
    version: 1,
    owner: process.pid,
    pgid: pid,
    port,
    command: input.command,
    args,
    startedAt: new Date().toISOString(),
  })
  let stopped = false
  const stop = (): Promise<void> => {
    if (stopped) return Promise.resolve()
    stopped = true
    killProcessGroup(pid)
    input.ledger.forget(pid)
    return Promise.resolve()
  }
  const diagnostics = (): string => output.trim().length === 0 ? '' : `\n${output.trim()}`
  const connection: OpencodeConnection = { baseUrl: `http://${OPENCODE_HOSTNAME}:${port}`, password }
  const probe = new AbortController()
  const deadline = Date.now() + input.timeoutMs
  for (;;) {
    if (exitCode !== undefined) {
      probe.abort()
      await stop()
      throw new Error(`OpenCode server exited before becoming ready (code ${String(exitCode)}).${diagnostics()}`)
    }
    if (await checkHealth(connection, probe.signal)) break
    if (Date.now() >= deadline) {
      probe.abort()
      await stop()
      throw new Error(`OpenCode server did not become ready within ${input.timeoutMs}ms.${diagnostics()}`)
    }
    await delay(READY_POLL_INTERVAL_MS)
  }
  return { connection, pgid: pid, stop }
}
