import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { OpencodeServerLedger } from '../src/ledger.ts'
import { findFreePort, OPENCODE_HOSTNAME, startOwnedOpencodeServer } from '../src/server.ts'
import type { OwnedOpencodeServer } from '../src/server.ts'
import { fakeOpencodeCommand, makeTempRoot, writeShim } from './fixtures/fake-binary.ts'

const roots: string[] = []
const servers: OwnedOpencodeServer[] = []

afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** Reserve a tracked temporary root. */
function root(): string {
  const directory = makeTempRoot('dsh-opencode-server-')
  roots.push(directory)
  return directory
}

/** Environment with the parent PATH so the shebang shim can find Node. */
function baseEnv(extra: Record<string, string> = {}): Record<string, string> {
  return { PATH: process.env.PATH ?? '', ...extra }
}

describe('findFreePort', () => {
  it('reserves a usable loopback port', async () => {
    const port = await findFreePort()
    expect(port).toBeGreaterThan(0)
    expect(OPENCODE_HOSTNAME).toBe('127.0.0.1')
  })
})

describe.skipIf(process.platform === 'win32')('startOwnedOpencodeServer', () => {
  it('starts the fixture, records the ledger entry, and stops idempotently', async () => {
    const directory = root()
    const ledger = new OpencodeServerLedger(join(directory, 'ledger'))
    const server = await startOwnedOpencodeServer({
      command: fakeOpencodeCommand(directory),
      cwd: directory,
      env: baseEnv({ FAKE_OPENCODE_SCENARIO: 'text' }),
      timeoutMs: 5000,
      ledger,
    })
    servers.push(server)
    expect(server.connection.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    expect(server.connection.password.length).toBeGreaterThan(16)
    expect(existsSync(join(directory, 'ledger', `${server.pgid}.json`))).toBe(true)
    await server.stop()
    expect(existsSync(join(directory, 'ledger', `${server.pgid}.json`))).toBe(false)
    await server.stop()
  })

  it('reports a missing executable clearly', async () => {
    const directory = root()
    await expect(startOwnedOpencodeServer({
      command: join(directory, 'no-such-opencode'),
      cwd: directory,
      env: baseEnv(),
      timeoutMs: 1000,
      ledger: new OpencodeServerLedger(join(directory, 'ledger')),
    })).rejects.toThrow(/cannot start OpenCode server/)
  })

  it('reports a server that exits before becoming ready', async () => {
    const directory = root()
    const command = writeShim(directory, 'opencode-exit', 'process.stderr.write("boom\\n"); process.exit(3)')
    await expect(startOwnedOpencodeServer({
      command,
      cwd: directory,
      env: baseEnv(),
      timeoutMs: 5000,
      ledger: new OpencodeServerLedger(join(directory, 'ledger')),
    })).rejects.toThrow(/exited before becoming ready \(code 3\)/)
  })

  it('times out when the server never becomes ready', async () => {
    const directory = root()
    await expect(startOwnedOpencodeServer({
      command: fakeOpencodeCommand(directory),
      cwd: directory,
      env: baseEnv({ FAKE_OPENCODE_SCENARIO: 'hang' }),
      timeoutMs: 200,
      ledger: new OpencodeServerLedger(join(directory, 'ledger')),
    })).rejects.toThrow(/did not become ready within 200ms/)
  })
})
