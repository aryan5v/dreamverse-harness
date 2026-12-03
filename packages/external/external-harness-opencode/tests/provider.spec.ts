import { existsSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import ExternalHarnessService from '@deepseek-ai/dsh-external-harness'
import type { ExternalHarnessEvent, ExternalHarnessSpec } from '@deepseek-ai/dsh-external-harness'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as OpencodePlugin from '../src/index.ts'
import type { Config } from '../src/index.ts'
import { isProcessGroupAlive, killProcessGroup, OpencodeServerLedger } from '../src/ledger.ts'
import { fakeOpencodeCommand, makeTempRoot } from './fixtures/fake-binary.ts'

const roots: string[] = []
const children: ChildProcess[] = []

afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.pid !== undefined) killProcessGroup(child.pid)
    child.unref()
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** Reserve a tracked temporary root. */
function root(): string {
  const directory = makeTempRoot('dsh-opencode-provider-')
  roots.push(directory)
  return directory
}

/** Build one resolved start spec. */
function spec(overrides: Partial<ExternalHarnessSpec> = {}): ExternalHarnessSpec {
  return {
    sessionId: SessionId('session-1'),
    cwd: root(),
    prompt: 'hello',
    permissionMode: 'supervised',
    mcp: null,
    env: { FAKE_OPENCODE_SCENARIO: 'text' },
    signal: new AbortController().signal,
    approve: async () => 'allow',
    ...overrides,
  }
}

/** Start a detached sleeper and return its process-group id. */
async function spawnSleeper(): Promise<number> {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' })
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

/** Read the process-group id from the single ledger entry in a directory. */
function ledgerPgid(directory: string): number {
  const name = readdirSync(directory).find(entry => entry.endsWith('.json'))
  if (name === undefined) throw new Error('the ledger directory holds no entry')
  return Number(name.slice(0, -'.json'.length))
}

const windows = process.platform === 'win32'

/** Build a full validated plugin configuration. */
function config(ledgerDirectory: string, overrides: Partial<Config> = {}): Config {
  return {
    opencodePath: overrides.opencodePath ?? 'opencode',
    credentialRef: overrides.credentialRef ?? 'OPENCODE_API_KEY',
    serverStartTimeoutMs: overrides.serverStartTimeoutMs ?? 1000,
    ledgerDirectory,
    ...overrides.model === undefined ? {} : { model: overrides.model },
  }
}

describe('opencode provider plugin', () => {
  it('registers the opencode provider with its declared capabilities', async () => {
    const ctx = new Context()
    await ctx.plugin(ExternalHarnessService)
    await ctx.plugin(OpencodePlugin, config(join(root(), 'ledger')))
    expect(ctx.externalHarness.get('opencode')).toMatchObject({
      name: 'opencode',
      displayName: 'OpenCode',
      capabilities: { resume: true, steer: false, approvals: true },
    })
  })

  it('reaps orphaned server groups recorded by a dead harness and logs the count', async () => {
    const directory = root()
    const ledgerDirectory = join(directory, 'ledger')
    const pgid = await spawnSleeper()
    new OpencodeServerLedger(ledgerDirectory).track({
      version: 1,
      owner: 999_999_999,
      pgid,
      port: 4096,
      command: 'opencode',
      args: ['serve'],
      startedAt: '2026-01-01T00:00:00.000Z',
    })
    const ctx = new Context()
    await ctx.plugin(ExternalHarnessService)
    const logged: string[] = []
    ctx.logger.info = ((message: unknown) => { logged.push(String(message)) }) as typeof ctx.logger.info
    await ctx.plugin(OpencodePlugin, config(ledgerDirectory))
    expect(logged.some(message => message.includes('reaped 1 orphaned'))).toBe(true)
    expect(existsSync(join(ledgerDirectory, `${pgid}.json`))).toBe(false)
    expect(await eventually(() => !isProcessGroupAlive(pgid))).toBe(true)
  })

  it.skipIf(windows)('resolves the credential reference and runs a turn on the spawned fixture', async () => {
    const directory = root()
    const ctx = new Context()
    await ctx.plugin(ExternalHarnessService)
    const resolve = vi.fn(async () => ({ value: 'key-value', source: 'env' }))
    ctx.provide('credentials', { resolve } as never)
    await ctx.plugin(OpencodePlugin, config(join(directory, 'ledger'), {
      opencodePath: fakeOpencodeCommand(directory),
      credentialRef: 'MY_KEY',
      model: 'anthropic/claude',
      serverStartTimeoutMs: 5000,
    }))
    const run = await ctx.externalHarness.get('opencode')?.start(spec())
    expect(resolve).toHaveBeenCalledWith('MY_KEY')
    const events: ExternalHarnessEvent[] = []
    for await (const event of run?.events ?? []) events.push(event)
    expect(events).toEqual([
      { type: 'turn-started', nativeId: 'ses_fixture' },
      { type: 'text-delta', text: 'Hello' },
      { type: 'text-delta', text: ' world' },
      { type: 'tool-call', callId: 'call_1', name: 'bash', input: { command: 'ls' } },
      { type: 'tool-result', callId: 'call_1', output: 'ok', isError: false },
      { type: 'turn-completed', usage: { inputTokens: 10, outputTokens: 20 } },
    ])
    await run?.dispose()
  })

  it.skipIf(windows)('starts without a credentials service and without a resolving reference', async () => {
    const directory = root()
    const bare = new Context()
    await bare.plugin(ExternalHarnessService)
    await bare.plugin(OpencodePlugin, config(join(directory, 'ledger'), {
      opencodePath: fakeOpencodeCommand(directory),
      serverStartTimeoutMs: 5000,
    }))
    const bareRun = await bare.externalHarness.get('opencode')?.start(spec())
    expect(bareRun).toBeDefined()
    await bareRun?.dispose()

    const empty = new Context()
    await empty.plugin(ExternalHarnessService)
    empty.provide('credentials', { resolve: async () => undefined } as never)
    await empty.plugin(OpencodePlugin, config(join(directory, 'ledger'), {
      opencodePath: fakeOpencodeCommand(directory),
      serverStartTimeoutMs: 5000,
    }))
    const emptyRun = await empty.externalHarness.get('opencode')?.start(spec())
    expect(emptyRun).toBeDefined()
    await emptyRun?.dispose()
  })

  it.skipIf(windows)('reports a clear error when the opencode binary is missing', async () => {
    const directory = root()
    const ctx = new Context()
    await ctx.plugin(ExternalHarnessService)
    await ctx.plugin(OpencodePlugin, config(join(directory, 'ledger'), {
      opencodePath: join(directory, 'no-such-opencode'),
      serverStartTimeoutMs: 500,
    }))
    await expect(ctx.externalHarness.get('opencode')?.start(spec())).rejects.toThrow(/cannot start OpenCode server/)
  })

  it.skipIf(windows)('stops the owned server when the prompt is refused', async () => {
    const directory = root()
    const ledgerDirectory = join(directory, 'ledger')
    const ctx = new Context()
    await ctx.plugin(ExternalHarnessService)
    await ctx.plugin(OpencodePlugin, config(ledgerDirectory, {
      opencodePath: fakeOpencodeCommand(directory),
      serverStartTimeoutMs: 5000,
    }))
    await expect(ctx.externalHarness.get('opencode')?.start(spec({
      env: { FAKE_OPENCODE_SCENARIO: 'text', FAKE_OPENCODE_PROMPT_STATUS: '500' },
    }))).rejects.toThrow('OpenCode session.prompt_async failed with HTTP 500')
    expect(readdirSync(ledgerDirectory)).toEqual([])
  })

  it.skipIf(windows)('logs a failed interrupt through the provider diagnostic sink', async () => {
    const directory = root()
    const ledgerDirectory = join(directory, 'ledger')
    const ctx = new Context()
    await ctx.plugin(ExternalHarnessService)
    const warnings: string[] = []
    ctx.logger.warn = ((message: unknown) => { warnings.push(String(message)) }) as typeof ctx.logger.warn
    await ctx.plugin(OpencodePlugin, config(ledgerDirectory, {
      opencodePath: fakeOpencodeCommand(directory),
      serverStartTimeoutMs: 5000,
    }))
    const run = await ctx.externalHarness.get('opencode')?.start(spec())
    killProcessGroup(ledgerPgid(ledgerDirectory))
    await run?.interrupt()
    expect(warnings.some(message => message.includes('external-harness-opencode:'))).toBe(true)
    await run?.dispose()
  })
})
