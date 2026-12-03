import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { findFreePort, startOwnedOpencodeServer } from '../src/server.ts'
import { OpencodeServerLedger } from '../src/ledger.ts'

/** One fake net server used by the mocked `node:net` factory. */
interface FakeNetServer {
  once(event: string, handler: (error: Error) => void): FakeNetServer
  listen(port: number, host: string, listener: () => void): FakeNetServer
  address(): AddressInfo | null
  close(listener: () => void): FakeNetServer
}

/** One fake child process used by the mocked `node:child_process` factory. */
interface FakeChild {
  pid?: number
  stdout: { on(event: string, listener: (chunk: Buffer) => void): void }
  stderr: { on(event: string, listener: (chunk: Buffer) => void): void }
  once(event: string, handler: (argument?: unknown) => void): FakeChild
}

const state: { server?: FakeNetServer | undefined; child?: FakeChild | undefined } = vi.hoisted(() => ({}))

vi.mock('node:net', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:net')>()
  return { ...actual, createServer: () => state.server ?? actual.createServer() }
})

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return { ...actual, spawn: () => state.child }
})

const roots: string[] = []

afterEach(() => {
  state.server = undefined
  state.child = undefined
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** Reserve a tracked temporary directory. */
function root(): string {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-opencode-failures-'))
  roots.push(directory)
  return directory
}

/** Build a fake net server with one behavior. */
function fakeNetServer(behavior: 'ready' | 'error' | 'no-address'): FakeNetServer {
  const handlers = new Map<string, (error: Error) => void>()
  const server: FakeNetServer = {
    once(event, handler) {
      handlers.set(event, handler)
      return server
    },
    listen(_port, _host, listener) {
      if (behavior === 'error') handlers.get('error')?.(new Error('bind failed'))
      else listener()
      return server
    },
    address() {
      return behavior === 'no-address' ? null : { address: '127.0.0.1', family: 'IPv4', port: 4321 }
    },
    close(listener) {
      listener()
      return server
    },
  }
  return server
}

/** Build a fake child that either reports a spawn failure or a spawn without a pid. */
function fakeChild(behavior: 'error' | 'spawn-no-pid', failure: unknown = new Error('ENOENT')): FakeChild {
  const handlers = new Map<string, (argument?: unknown) => void>()
  const child: FakeChild = {
    stdout: { on: () => {} },
    stderr: { on: () => {} },
    once(event, handler) {
      handlers.set(event, handler)
      if (event === 'error' && behavior === 'error') queueMicrotask(() => { handler(failure) })
      if (event === 'spawn' && behavior === 'spawn-no-pid') queueMicrotask(() => { handler() })
      return child
    },
  }
  return child
}

describe('findFreePort failures', () => {
  it('rejects when the probe server cannot listen', async () => {
    state.server = fakeNetServer('error')
    await expect(findFreePort()).rejects.toThrow('bind failed')
  })

  it('rejects when the probe bound no TCP address', async () => {
    state.server = fakeNetServer('no-address')
    await expect(findFreePort()).rejects.toThrow('OpenCode port probe did not bind a TCP address')
  })
})

describe('startOwnedOpencodeServer failures', () => {
  it('reports a spawn error with the executable name', async () => {
    state.server = fakeNetServer('ready')
    state.child = fakeChild('error')
    await expect(startOwnedOpencodeServer({
      command: '/missing/opencode',
      cwd: root(),
      env: {},
      timeoutMs: 50,
      ledger: new OpencodeServerLedger(join(root(), 'ledger')),
    })).rejects.toThrow('cannot start OpenCode server "/missing/opencode": ENOENT')
  })

  it('renders a non-Error spawn failure as its string form', async () => {
    state.server = fakeNetServer('ready')
    state.child = fakeChild('error', 'plain spawn failure')
    await expect(startOwnedOpencodeServer({
      command: '/missing/opencode',
      cwd: root(),
      env: {},
      timeoutMs: 50,
      ledger: new OpencodeServerLedger(join(root(), 'ledger')),
    })).rejects.toThrow('cannot start OpenCode server "/missing/opencode": plain spawn failure')
  })

  it('reports a spawn that returned no process id', async () => {
    state.server = fakeNetServer('ready')
    state.child = fakeChild('spawn-no-pid')
    await expect(startOwnedOpencodeServer({
      command: '/missing/opencode',
      cwd: root(),
      env: {},
      timeoutMs: 50,
      ledger: new OpencodeServerLedger(join(root(), 'ledger')),
    })).rejects.toThrow('failed to spawn OpenCode server process "/missing/opencode"')
  })
})
