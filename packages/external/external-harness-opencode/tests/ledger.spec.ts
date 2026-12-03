import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  isProcessAlive,
  isProcessGroupAlive,
  killProcessGroup,
  OpencodeServerLedger,
} from '../src/ledger.ts'
import type { OpencodeServerEntry } from '../src/ledger.ts'

const children: ChildProcess[] = []
const directories: string[] = []

afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.pid !== undefined) killProcessGroup(child.pid)
    child.unref()
  }
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
  vi.restoreAllMocks()
})

/** Start a detached sleeper and return its process-group id. */
async function spawnSleeper(): Promise<number> {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    detached: true,
    stdio: 'ignore',
  })
  await new Promise<void>((resolve, reject) => {
    child.once('spawn', resolve)
    child.once('error', reject)
  })
  children.push(child)
  return child.pid as number
}

/** Wait until a predicate holds, polling briefly. */
async function eventually(predicate: () => boolean): Promise<boolean> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (predicate()) return true
    await new Promise((resolve) => { setTimeout(resolve, 10) })
  }
  return predicate()
}

/** Build one ledger entry. */
function entry(overrides: Partial<OpencodeServerEntry> = {}): OpencodeServerEntry {
  return {
    version: 1,
    owner: 999_999_999,
    pgid: 999_998,
    port: 4096,
    command: 'opencode',
    args: ['serve'],
    startedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

/** Create a tracked temporary ledger directory. */
function ledgerDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-opencode-ledger-'))
  directories.push(directory)
  return directory
}

describe('process helpers', () => {
  it('reports a live process, a missing process, and a permission failure', () => {
    expect(isProcessAlive(process.pid)).toBe(true)
    expect(isProcessAlive(999_999_999)).toBe(false)

    const kill = vi.spyOn(process, 'kill')
    kill.mockImplementation(() => { throw Object.assign(new Error('denied'), { code: 'EPERM' }) })
    expect(isProcessAlive(123)).toBe(true)
    kill.mockImplementation(() => { throw Object.assign(new Error('gone'), { code: 'ESRCH' }) })
    expect(isProcessAlive(123)).toBe(false)
  })

  it('detects and stops a live process group and ignores a missing one', async () => {
    const pgid = await spawnSleeper()
    expect(isProcessGroupAlive(pgid)).toBe(true)
    killProcessGroup(pgid)
    expect(await eventually(() => !isProcessGroupAlive(pgid))).toBe(true)

    expect(isProcessGroupAlive(999_999_999)).toBe(false)
    expect(() => { killProcessGroup(999_999_999) }).not.toThrow()
  })
})

describe('OpencodeServerLedger', () => {
  it('writes, forgets, and tolerates forgetting a missing entry', () => {
    const directory = ledgerDirectory()
    const ledger = new OpencodeServerLedger(directory)
    ledger.track(entry({ pgid: 4242 }))
    expect(existsSync(join(directory, '4242.json'))).toBe(true)
    ledger.forget(4242)
    expect(existsSync(join(directory, '4242.json'))).toBe(false)
    expect(() => { ledger.forget(4242) }).not.toThrow()
  })

  it('returns no reaps when the ledger directory does not exist yet', () => {
    const ledger = new OpencodeServerLedger(join(tmpdir(), 'dsh-opencode-ledger-absent'))
    expect(ledger.reapOrphans()).toEqual([])
  })

  it('skips unrelated and malformed entries', () => {
    const directory = ledgerDirectory()
    writeFileSync(join(directory, 'README'), '')
    writeFileSync(join(directory, '999.json'), '{not json')
    const ledger = new OpencodeServerLedger(directory)
    expect(ledger.reapOrphans()).toEqual([])
    expect(existsSync(join(directory, '999.json'))).toBe(false)
    expect(existsSync(join(directory, 'README'))).toBe(true)
  })

  it('drops entries that are not objects or lack the required identity', () => {
    const directory = ledgerDirectory()
    writeFileSync(join(directory, '111.json'), '42')
    writeFileSync(join(directory, '112.json'), 'null')
    writeFileSync(join(directory, '113.json'), JSON.stringify({ pgid: 1, port: 2 }))
    writeFileSync(join(directory, '114.json'), JSON.stringify({ owner: 1 }))
    const ledger = new OpencodeServerLedger(directory)
    expect(ledger.reapOrphans()).toEqual([])
    for (const name of ['111.json', '112.json', '113.json', '114.json']) {
      expect(existsSync(join(directory, name))).toBe(false)
    }
  })
  it('kills a live group whose owning harness is gone and clears its entry', async () => {
    const directory = ledgerDirectory()
    const pgid = await spawnSleeper()
    const ledger = new OpencodeServerLedger(directory)
    ledger.track(entry({ owner: 999_999_999, pgid }))
    expect(ledger.reapOrphans()).toEqual([pgid])
    expect(existsSync(join(directory, `${pgid}.json`))).toBe(false)
    expect(await eventually(() => !isProcessGroupAlive(pgid))).toBe(true)
  })

  it('leaves a group owned by another live harness alone', async () => {
    const directory = ledgerDirectory()
    const owner = await spawnSleeper()
    const pgid = await spawnSleeper()
    const ledger = new OpencodeServerLedger(directory)
    ledger.track(entry({ owner, pgid }))
    expect(ledger.reapOrphans()).toEqual([])
    expect(existsSync(join(directory, `${pgid}.json`))).toBe(true)
    expect(isProcessGroupAlive(pgid)).toBe(true)
  })

  it('kills a live group recorded for this harness and drops a dead group entry', async () => {
    const directory = ledgerDirectory()
    const livePgid = await spawnSleeper()
    const ledger = new OpencodeServerLedger(directory)
    ledger.track(entry({ owner: process.pid, pgid: livePgid }))
    ledger.track(entry({ owner: 999_999_999, pgid: 999_998 }))
    expect(ledger.reapOrphans()).toEqual([livePgid])
    expect(existsSync(join(directory, `${livePgid}.json`))).toBe(false)
    expect(existsSync(join(directory, '999998.json'))).toBe(false)
  })
})
