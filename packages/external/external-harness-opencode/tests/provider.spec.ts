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
import { fakeCliSubprocess } from '../../external-harness/tests/fake-cli.ts'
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
    ...overrides.opencodePath === undefined ? {} : { opencodePath: overrides.opencodePath },
    searchDirectories: [],
    probeTimeoutMs: 1000,
    updateTimeoutMs: 1000,
    ...overrides.credentialRef === undefined ? {} : { credentialRef: overrides.credentialRef },
    serverStartTimeoutMs: overrides.serverStartTimeoutMs ?? 1000,
    ledgerDirectory,
    ...overrides.model === undefined ? {} : { model: overrides.model },
  }
}

/** `opencode auth list` with one stored credential, as OpenCode 1.19.6 prints it after escape sequences are removed. */
const AUTH_LIST = '┌  Credentials ~/.local/share/opencode/auth.json\n│\n●  OpenCode Go api\n│\n└  1 credentials\n'

/** A context with the registry and a fake host CLI at `path` (absent means not installed). */
async function context(path: string | undefined, auth = AUTH_LIST): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(ExternalHarnessService)
  ctx.provide('subprocess', fakeCliSubprocess(path, { '--version': { output: '1.19.6\n' }, 'auth list': { output: auth } }) as never)
  return ctx
}

describe('parseOpencodeAuth', () => {
  it('names the providers with stored credentials as the plan', () => {
    const two = AUTH_LIST.replace('└  1 credentials', '●  Anthropic oauth\n│\n└  2 credentials')
    expect(OpencodePlugin.parseOpencodeAuth({ exitCode: 0, timedOut: false, output: AUTH_LIST })).toEqual({ signedIn: true, plan: 'OpenCode Go' })
    expect(OpencodePlugin.parseOpencodeAuth({ exitCode: 0, timedOut: false, output: two })).toEqual({ signedIn: true, plan: 'OpenCode Go, Anthropic' })
  })

  it('reads an empty list or a failed probe as signed out', () => {
    expect(OpencodePlugin.parseOpencodeAuth({ exitCode: 0, timedOut: false, output: '┌  Credentials\n└  0 credentials\n' })).toEqual({ signedIn: false })
    expect(OpencodePlugin.parseOpencodeAuth({ exitCode: 1, timedOut: false, output: AUTH_LIST })).toEqual({ signedIn: false })
  })
})

describe('opencode provider plugin', () => {
  it('registers the opencode provider with its declared capabilities', async () => {
    const ctx = await context('/home/u/.opencode/bin/opencode')
    await ctx.plugin(OpencodePlugin, config(join(root(), 'ledger')))
    const provider = ctx.externalHarness.get('opencode')
    expect(provider).toMatchObject({
      name: 'opencode',
      displayName: 'OpenCode',
      capabilities: { resume: true, steer: false, approvals: true },
    })
    await expect(provider?.cli?.status(false)).resolves.toEqual({
      installed: true, path: '/home/u/.opencode/bin/opencode', version: '1.19.6', signedIn: true, plan: 'OpenCode Go',
    })
    expect(provider?.cli?.loginCommand).toEqual(['opencode', 'auth', 'login'])
    expect(provider?.cli?.updateCommand).toEqual(['opencode', 'upgrade'])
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
    const ctx = await context(undefined)
    const logged: string[] = []
    ctx.logger.info = ((message: unknown) => { logged.push(String(message)) }) as typeof ctx.logger.info
    await ctx.plugin(OpencodePlugin, config(ledgerDirectory))
    expect(logged.some(message => message.includes('reaped 1 orphaned'))).toBe(true)
    expect(existsSync(join(ledgerDirectory, `${pgid}.json`))).toBe(false)
    expect(await eventually(() => !isProcessGroupAlive(pgid))).toBe(true)
  })

  it.skipIf(windows)('resolves the credential reference and runs a turn on the spawned fixture', async () => {
    const directory = root()
    const ctx = await context(fakeOpencodeCommand(directory), '└  0 credentials\n')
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
    const bare = await context(fakeOpencodeCommand(directory))
    await bare.plugin(OpencodePlugin, config(join(directory, 'ledger'), {
      serverStartTimeoutMs: 5000,
    }))
    const bareRun = await bare.externalHarness.get('opencode')?.start(spec())
    expect(bareRun).toBeDefined()
    await bareRun?.dispose()

    const empty = await context(fakeOpencodeCommand(directory))
    empty.provide('credentials', { resolve: async () => undefined } as never)
    await empty.plugin(OpencodePlugin, config(join(directory, 'ledger'), {
      credentialRef: 'OPENCODE_API_KEY',
      serverStartTimeoutMs: 5000,
    }))
    const emptyRun = await empty.externalHarness.get('opencode')?.start(spec())
    expect(emptyRun).toBeDefined()
    await emptyRun?.dispose()
  })

  it('refuses to start a missing or signed-out CLI with the command to run', async () => {
    const missing = await context(undefined)
    await missing.plugin(OpencodePlugin, config(join(root(), 'ledger')))
    await expect(missing.externalHarness.get('opencode')?.start(spec()))
      .rejects.toThrow('OpenCode is not installed on this computer: install it, then run `opencode auth login` in a terminal.')
    const signedOut = await context('/opt/opencode', '└  0 credentials\n')
    await signedOut.plugin(OpencodePlugin, config(join(root(), 'ledger')))
    await expect(signedOut.externalHarness.get('opencode')?.start(spec()))
      .rejects.toThrow('OpenCode is signed out: run `opencode auth login` in a terminal, then try again.')
  })

  it.skipIf(windows)('stops the owned server when the prompt is refused', async () => {
    const directory = root()
    const ledgerDirectory = join(directory, 'ledger')
    const ctx = await context(fakeOpencodeCommand(directory))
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
    const ctx = await context(fakeOpencodeCommand(directory))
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
