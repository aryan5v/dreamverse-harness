import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import ExternalHarnessService from '@deepseek-ai/dsh-external-harness'
import type { ExternalHarnessRun, ExternalHarnessSpec } from '@deepseek-ai/dsh-external-harness'
import { SessionId } from '@deepseek-ai/dsh-session'
import type {
  SubprocessHandle,
  SubprocessOutcome,
  SubprocessSpawnSpec,
} from '@deepseek-ai/dsh-subprocess'
import * as CodexPlugin from '../src/index.ts'
import { fakeCliSubprocess } from '../../external-harness/tests/fake-cli.ts'
import {
  codexAppServerArgv,
  DEFAULT_DISPOSE_GRACE_MS,
  startCodexRun,
  type CodexRunOptions,
} from '../src/run.ts'
import { CodexAppServerWire, ExternalHarnessEventChannel, threadPermissionParams } from '../src/wire.ts'

type JsonObject = Record<string, unknown>

/** Fixed executable and auto sandbox every direct run receives. */
const RUN_DEFAULTS = { executable: '/opt/codex', autoSandbox: 'danger-full-access' } as const

/**
 * A subprocess service whose lookups find `/opt/codex`, whose probes answer like a signed-in Codex 0.162.1, and whose
 * app-server spawn returns the given child.
 */
function codexHost(child: FakeChild | undefined, login = { output: 'Logged in using ChatGPT\n', exitCode: 0 }) {
  const probes = fakeCliSubprocess('/opt/codex', { '--version': { output: 'codex-cli 0.162.1\n' }, 'login status': login })
  const spawn = vi.fn<(spec: SubprocessSpawnSpec) => SubprocessHandle>((spawnSpec) => {
    if (spawnSpec.argv[1] === 'app-server' && child !== undefined) return child.handle
    return probes.spawn(spawnSpec)
  })
  return { resolveExecutable: probes.resolveExecutable, spawn }
}

function spec(overrides: Partial<ExternalHarnessSpec> = {}): ExternalHarnessSpec {
  return {
    sessionId: SessionId('session-1'),
    cwd: '/tmp/project',
    prompt: 'do the task',
    permissionMode: 'supervised',
    mcp: null,
    signal: new AbortController().signal,
    approve: async () => 'allow',
    ...overrides,
  }
}

class ProtocolPeer {
  private buffer = ''
  private readonly frames: JsonObject[] = []
  private readonly wakeups = new Set<() => void>()

  constructor(
    input: PassThrough,
    private readonly output: PassThrough,
  ) {
    input.on('data', (chunk: Buffer | string) => {
      this.buffer += chunk.toString()
      for (;;) {
        const newline = this.buffer.indexOf('\n')
        if (newline < 0) break
        const line = this.buffer.slice(0, newline)
        this.buffer = this.buffer.slice(newline + 1)
        if (line.trim().length > 0) this.frames.push(JSON.parse(line) as JsonObject)
      }
      for (const wake of this.wakeups) wake()
      this.wakeups.clear()
    })
  }

  async next(predicate: (frame: JsonObject) => boolean): Promise<JsonObject> {
    for (;;) {
      const index = this.frames.findIndex(predicate)
      if (index >= 0) return this.frames.splice(index, 1)[0]!
      await new Promise<void>((resolve) => { this.wakeups.add(resolve) })
    }
  }

  nextMethod(method: string): Promise<JsonObject> {
    return this.next(frame => frame.method === method)
  }

  nextResponse(id: unknown): Promise<JsonObject> {
    return this.next(frame => frame.id === id && frame.method === undefined)
  }

  send(...frames: readonly JsonObject[]): void {
    this.output.write(`${frames.map(frame => JSON.stringify(frame)).join('\n')}\n`)
  }

  respond(requestFrame: JsonObject, result: unknown): void {
    this.send({ id: requestFrame.id, result })
  }
}

interface FakeChildOptions {
  readonly doneError?: Error
  readonly waitForExitError?: Error
  readonly stdinEndError?: unknown
}

interface FakeChild {
  readonly handle: SubprocessHandle
  readonly peer: ProtocolPeer
  readonly fromChild: PassThrough
  readonly toChild: PassThrough
  readonly stderr: PassThrough
  readonly fail: (error: Error) => void
  readonly terminate: ReturnType<typeof vi.fn>
}

function fakeChild(options: FakeChildOptions = {}): FakeChild {
  const fromChild = new PassThrough()
  const toChild = new PassThrough()
  const stderr = new PassThrough()
  const peer = new ProtocolPeer(toChild, fromChild)
  let exited = false
  let resolveDone!: (outcome: SubprocessOutcome) => void
  let rejectDone!: (error: Error) => void
  const done = new Promise<SubprocessOutcome>((resolve, reject) => {
    resolveDone = resolve
    rejectDone = reject
  })
  const settle = (outcome: SubprocessOutcome = { exitCode: 0, signal: null }): void => {
    if (exited) return
    exited = true
    resolveDone(outcome)
  }
  const fail = (error: Error): void => {
    if (exited) return
    exited = true
    rejectDone(error)
  }
  if (options.doneError !== undefined) fail(options.doneError)
  if (options.stdinEndError !== undefined) {
    toChild.end = (() => { throw options.stdinEndError }) as typeof toChild.end
  }
  const terminate = vi.fn(() => { settle() })
  const waitForExit = vi.fn(async () => {
    if (options.waitForExitError !== undefined) throw options.waitForExitError
    if (!exited) await done.catch(() => {})
    return true
  })
  const handle: SubprocessHandle = {
    control: undefined,
    stdin: toChild,
    stdout: fromChild,
    stderr,
    collected: {},
    done,
    terminate,
    waitForExit,
  }
  return { handle, peer, fromChild, toChild, stderr, fail, terminate }
}

/** The app-server spawn among a plugin's probe and run spawns. */
function appServerSpawn(spawn: ReturnType<typeof codexHost>['spawn']): SubprocessSpawnSpec | undefined {
  return spawn.mock.calls.map(call => call[0]).find(spawned => spawned.argv[1] === 'app-server')
}

async function nextTask(): Promise<void> {
  await new Promise<void>((resolve) => { setImmediate(resolve) })
}

async function drain(run: ExternalHarnessRun): Promise<unknown[]> {
  const events: unknown[] = []
  for await (const event of run.events) events.push(event)
  return events
}

/** Drive the mandatory handshake for one already-started run. */
async function drive(child: FakeChild, starting: Promise<ExternalHarnessRun>): Promise<ExternalHarnessRun> {
  const initialize = await child.peer.nextMethod('initialize')
  child.peer.respond(initialize, { userAgent: 'codex-cli 0.153.4' })
  await child.peer.nextMethod('initialized')
  const thread = await child.peer.nextMethod('thread/start')
  child.peer.respond(thread, { thread: { id: 'thread-1', ephemeral: false } })
  const turn = await child.peer.nextMethod('turn/start')
  child.peer.respond(turn, { turn: { id: 'turn-1' } })
  return starting
}

interface StartedRun {
  readonly child: FakeChild
  readonly run: ExternalHarnessRun
  readonly spawn: ReturnType<typeof vi.fn<(spec: SubprocessSpawnSpec) => SubprocessHandle>>
  readonly threadRequest: JsonObject
  readonly turnRequest: JsonObject
}

async function startRun(
  overrides: Partial<ExternalHarnessSpec> = {},
  runOptions: Partial<CodexRunOptions> = {},
): Promise<StartedRun> {
  const child = fakeChild()
  const spawn = vi.fn<(spec: SubprocessSpawnSpec) => SubprocessHandle>(() => child.handle)
  const starting = startCodexRun(spec(overrides), { ...RUN_DEFAULTS, spawn, ...runOptions })
  const method = overrides.resumeId === undefined ? 'thread/start' : 'thread/resume'
  const initialize = await child.peer.nextMethod('initialize')
  child.peer.respond(initialize, { userAgent: 'codex-cli 0.153.4' })
  await child.peer.nextMethod('initialized')
  const threadRequest = await child.peer.nextMethod(method)
  child.peer.respond(threadRequest, { thread: { id: 'thread-1', ephemeral: false } })
  const turnRequest = await child.peer.nextMethod('turn/start')
  child.peer.respond(turnRequest, { turn: { id: 'turn-1' } })
  const run = await starting
  return { child, run, spawn, threadRequest, turnRequest }
}

function turnCompleted(
  status: unknown,
  turnId = 'turn-1',
  threadId = 'thread-1',
  error: unknown = null,
): JsonObject {
  return { method: 'turn/completed', params: { threadId, turn: { id: turnId, status, error } } }
}

function item(
  type: string,
  fields: JsonObject,
  phase: 'item/started' | 'item/completed' = 'item/completed',
): JsonObject {
  return {
    method: phase,
    params: { threadId: 'thread-1', turnId: 'turn-1', item: { type, id: 'item-1', ...fields } },
  }
}

function delta(method: string, text: unknown): JsonObject {
  return { method, params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'm1', delta: text } }
}

describe('package contract', () => {
  it('launches the installed codex app-server over stdio and ships no bundled codex', () => {
    const root = fileURLToPath(new URL('..', import.meta.url))
    const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
    }
    expect(manifest.dependencies).toHaveProperty('@deepseek-ai/dsh-sdk-protocol', 'workspace:*')
    expect(manifest.dependencies).not.toHaveProperty('@openai/codex')
    expect(codexAppServerArgv('/opt/codex')).toEqual(['/opt/codex', 'app-server', '--stdio'])
    expect(DEFAULT_DISPOSE_GRACE_MS).toBe(3_000)
  })

  it('keeps the function-plugin namespace shape', () => {
    expect('default' in CodexPlugin).toBe(false)
    expect(CodexPlugin.name).toBe('external-harness-codex')
    expect(CodexPlugin.providerName).toBe('codex')
    expect(CodexPlugin.inject).toEqual(['externalHarness', 'subprocess'])
  })
})

describe('ExternalHarnessEventChannel', () => {
  it('retains a backlog pushed before the consumer arrives and ends after it drains', async () => {
    const channel = new ExternalHarnessEventChannel()
    channel.push({ type: 'text-delta', text: 'one' })
    channel.close()
    channel.close()
    const events: unknown[] = []
    for await (const event of channel) events.push(event)
    expect(events).toEqual([{ type: 'text-delta', text: 'one' }])
  })

  it('wakes a waiting consumer, then drops pushes after close', async () => {
    const channel = new ExternalHarnessEventChannel()
    const events: unknown[] = []
    const collecting = (async () => {
      for await (const event of channel) events.push(event)
    })()
    await nextTask()
    channel.push({ type: 'text-delta', text: 'late' })
    channel.close()
    await collecting
    channel.push({ type: 'text-delta', text: 'dropped' })
    expect(events).toEqual([{ type: 'text-delta', text: 'late' }])
  })
})

describe('threadPermissionParams', () => {
  it('maps every operator level onto the native Codex fields', () => {
    expect(threadPermissionParams('supervised', 'danger-full-access')).toEqual({ approvalPolicy: 'on-request', sandbox: 'workspace-write' })
    expect(threadPermissionParams('auto-edit', 'danger-full-access')).toEqual({ approvalPolicy: 'on-failure', sandbox: 'workspace-write' })
    expect(threadPermissionParams('auto', 'danger-full-access'))
      .toEqual({ approvalPolicy: 'on-request', approvalsReviewer: 'auto_review', sandbox: 'danger-full-access' })
    expect(threadPermissionParams('auto', 'workspace-write'))
      .toEqual({ approvalPolicy: 'on-request', approvalsReviewer: 'auto_review', sandbox: 'workspace-write' })
    expect(threadPermissionParams('full', 'workspace-write')).toEqual({ approvalPolicy: 'never', sandbox: 'danger-full-access' })
  })
})

describe('CodexAppServerWire lifecycle', () => {
  it('starts and closes idempotently without a native id', () => {
    const wire = new CodexAppServerWire({
      autoSandbox: 'danger-full-access',
      input: new PassThrough(),
      output: new PassThrough(),
      permissionMode: 'supervised',
      approve: async () => 'allow',
    })
    expect(wire.nativeId()).toBeUndefined()
    wire.start()
    wire.close()
    wire.close()
    expect(wire.nativeId()).toBeUndefined()
  })
})

describe('parseCodexAuth', () => {
  it('reads the sign-in method of a signed-in CLI as its plan', () => {
    expect(CodexPlugin.parseCodexAuth({ exitCode: 0, timedOut: false, output: 'Logged in using ChatGPT\n' }))
      .toEqual({ signedIn: true, plan: 'ChatGPT' })
    expect(CodexPlugin.parseCodexAuth({ exitCode: 0, timedOut: false, output: 'Logged in using an API key - sk-***\n' }))
      .toEqual({ signedIn: true, plan: 'API key - sk-***' })
  })

  it('reads a signed-out or failing probe as signed out', () => {
    expect(CodexPlugin.parseCodexAuth({ exitCode: 1, timedOut: false, output: 'Not logged in\n' })).toEqual({ signedIn: false })
    expect(CodexPlugin.parseCodexAuth({ exitCode: 1, timedOut: false, output: 'Logged in using ChatGPT\n' })).toEqual({ signedIn: false })
  })
})

describe('codex provider plugin', () => {
  it('reports the installed CLI and probes with the configured Codex home', async () => {
    const ctx = new Context()
    await ctx.plugin(ExternalHarnessService)
    const host = codexHost(undefined)
    ctx.provide('subprocess', host as never)
    await ctx.plugin(CodexPlugin, { codexHome: '/opt/codex-home', codexPath: '/opt/codex' })
    const cli = ctx.externalHarness.get('codex')?.cli
    await expect(cli?.status(false)).resolves.toEqual({
      installed: true, path: '/opt/codex', version: '0.162.1', signedIn: true, plan: 'ChatGPT',
    })
    expect(cli?.loginCommand).toEqual(['codex', 'login'])
    expect(cli?.updateCommand).toEqual(['codex', 'update'])
    expect(host.spawn.mock.calls[1]?.[0]).toMatchObject({ argv: ['/opt/codex', 'login', 'status'], env: { CODEX_HOME: '/opt/codex-home' } })
    expect(CodexPlugin.Config({}).autoSandbox).toBe('danger-full-access')
    // @ts-expect-error -- an unsupported sandbox is rejected at load.
    expect(() => CodexPlugin.Config({ autoSandbox: 'read-only' })).toThrow()
    await ctx.fiber.dispose()
  })

  it('refuses to start a signed-out CLI with the command to run', async () => {
    const ctx = new Context()
    await ctx.plugin(ExternalHarnessService)
    const host = codexHost(undefined, { output: 'Not logged in\n', exitCode: 1 })
    ctx.provide('subprocess', host as never)
    await ctx.plugin(CodexPlugin, {})
    await expect(ctx.externalHarness.get('codex')!.start(spec()))
      .rejects.toThrow('Codex is signed out: run `codex login` in a terminal, then try again.')
    expect(appServerSpawn(host.spawn)).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('registers and unregisters the codex provider', async () => {
    const ctx = new Context()
    await ctx.plugin(ExternalHarnessService)
    ctx.provide('subprocess', codexHost(undefined) as never)
    const fiber = await ctx.plugin(CodexPlugin, {})
    expect(ctx.externalHarness.get('codex')).toMatchObject({
      name: 'codex',
      displayName: 'Codex',
      capabilities: { resume: true, steer: false, approvals: true },
    })
    await fiber.dispose()
    expect(ctx.externalHarness.get('codex')).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('validates the config and passes codexHome to the child environment', async () => {
    expect(CodexPlugin.Config({ codexHome: '/opt/codex-home' }).codexHome).toBe('/opt/codex-home')
    expect(CodexPlugin.Config({}).codexHome).toBeUndefined()
    expect(() => CodexPlugin.Config({ codexHome: '' })).toThrow()

    const ctx = new Context()
    await ctx.plugin(ExternalHarnessService)
    const child = fakeChild()
    const { spawn, resolveExecutable } = codexHost(child)
    ctx.provide('subprocess', { spawn, resolveExecutable } as never)
    CodexPlugin.apply(ctx, CodexPlugin.Config({ codexHome: '/opt/codex-home' }))
    const starting = ctx.externalHarness.get('codex')!.start(spec())
    const run = await drive(child, starting)
    expect(appServerSpawn(spawn)).toMatchObject({ argv: ['/opt/codex', 'app-server', '--stdio'], env: { CODEX_HOME: '/opt/codex-home' } })
    await run.dispose()
    await ctx.fiber.dispose()
  })

  it('starts without a codexHome and logs an Error release failure', async () => {
    const ctx = new Context()
    await ctx.plugin(ExternalHarnessService)
    const child = fakeChild({ waitForExitError: new Error('named release failure') })
    const { spawn, resolveExecutable } = codexHost(child)
    ctx.provide('subprocess', { spawn, resolveExecutable } as never)
    const warnings: string[] = []
    ctx.logger.warn = ((message: unknown) => { warnings.push(String(message)) }) as typeof ctx.logger.warn
    await ctx.plugin(CodexPlugin, {})
    const starting = ctx.externalHarness.get('codex')!.start(spec())
    const run = await drive(child, starting)
    expect(appServerSpawn(spawn)).toMatchObject({ env: {} })
    await run.dispose()
    expect(warnings.some(message => message.includes('named release failure'))).toBe(true)
    await ctx.fiber.dispose()
  })

  it('logs a plain non-Error release failure', async () => {
    const ctx = new Context()
    await ctx.plugin(ExternalHarnessService)
    const child = fakeChild({ stdinEndError: 'plain release failure' })
    const { spawn, resolveExecutable } = codexHost(child)
    ctx.provide('subprocess', { spawn, resolveExecutable } as never)
    const warnings: string[] = []
    ctx.logger.warn = ((message: unknown) => { warnings.push(String(message)) }) as typeof ctx.logger.warn
    await ctx.plugin(CodexPlugin, {})
    const starting = ctx.externalHarness.get('codex')!.start(spec())
    const run = await drive(child, starting)
    await run.dispose()
    expect(warnings.some(message => message.includes('plain release failure'))).toBe(true)
    await ctx.fiber.dispose()
  })
})

describe('startCodexRun handshake and options', () => {
  it('creates a durable thread with the supervised permission fields', async () => {
    const { run, spawn, turnRequest, threadRequest } = await startRun()
    expect(threadRequest.params).toEqual({
      cwd: '/tmp/project',
      approvalPolicy: 'on-request',
      sandbox: 'workspace-write',
    })
    expect(threadRequest.params).not.toHaveProperty('ephemeral')
    expect(turnRequest.params).toEqual({
      threadId: 'thread-1',
      input: [{ type: 'text', text: 'do the task', text_elements: [] }],
    })
    expect(spawn.mock.calls[0]?.[0]).toMatchObject({ cwd: '/tmp/project', graceMs: DEFAULT_DISPOSE_GRACE_MS })
    expect(run.nativeId()).toBe('thread-1')
    await run.dispose()
  })

  it('resumes the recorded thread and passes the MCP grant and developer instructions', async () => {
    const { run, threadRequest } = await startRun({
      resumeId: 'thread-9',
      instructions: 'be careful',
      mcp: { name: 'dv', url: 'http://127.0.0.1:9/mcp', headers: { Authorization: 'Bearer t' } },
    })
    expect(threadRequest.method).toBe('thread/resume')
    expect(threadRequest.params).toEqual({
      cwd: '/tmp/project',
      approvalPolicy: 'on-request',
      sandbox: 'workspace-write',
      developerInstructions: 'be careful',
      threadId: 'thread-9',
      config: {
        mcp_servers: {
          dv: {
            url: 'http://127.0.0.1:9/mcp',
            http_headers: { Authorization: 'Bearer t' },
            tool_timeout_sec: 600,
          },
        },
      },
    })
    await run.dispose()
  })

  it.each([
    ['auto-edit', { approvalPolicy: 'on-failure', sandbox: 'workspace-write' }],
    ['auto', { approvalPolicy: 'on-request', approvalsReviewer: 'auto_review', sandbox: 'danger-full-access' }],
    ['full', { approvalPolicy: 'never', sandbox: 'danger-full-access' }],
  ] as const)('maps %s onto native thread fields', async (permissionMode, expected) => {
    const { run, threadRequest } = await startRun({ permissionMode })
    expect(threadRequest.params).toMatchObject(expected)
    await run.dispose()
  })

  it('layers CODEX_HOME under the spec environment', async () => {
    const { run, spawn } = await startRun({ env: { EXTRA: '1' } }, { codexHome: '/opt/codex-home' })
    expect(spawn.mock.calls[0]?.[0]).toMatchObject({
      env: { CODEX_HOME: '/opt/codex-home', EXTRA: '1' },
    })
    await run.dispose()
  })

  it('rejects an already aborted turn before spawning', async () => {
    const controller = new AbortController()
    controller.abort()
    const spawn = vi.fn<(spec: SubprocessSpawnSpec) => SubprocessHandle>()
    await expect(startCodexRun(spec({ signal: controller.signal }), { ...RUN_DEFAULTS, spawn }))
      .rejects.toThrow('aborted before app-server startup')
    expect(spawn).not.toHaveBeenCalled()
  })

  it('normalizes a non-Error spawn failure', async () => {
    await expect(startCodexRun(spec(), { ...RUN_DEFAULTS, spawn: () => { throw 'no app-server' } }))
      .rejects.toThrow('no app-server')
  })

  it('releases the child when the thread response is invalid', async () => {
    const child = fakeChild()
    const starting = startCodexRun(spec(), { ...RUN_DEFAULTS, spawn: () => child.handle })
    const initialize = await child.peer.nextMethod('initialize')
    child.peer.respond(initialize, {})
    await child.peer.nextMethod('initialized')
    const threadStart = await child.peer.nextMethod('thread/start')
    child.peer.respond(threadStart, { thread: {} })
    await expect(starting).rejects.toThrow('invalid thread/start thread id')
    expect(child.terminate).toHaveBeenCalledTimes(1)
  })

  it('releases the child when the turn response is invalid', async () => {
    const child = fakeChild()
    const starting = startCodexRun(spec(), { ...RUN_DEFAULTS, spawn: () => child.handle })
    const initialize = await child.peer.nextMethod('initialize')
    child.peer.respond(initialize, {})
    await child.peer.nextMethod('initialized')
    const threadStart = await child.peer.nextMethod('thread/start')
    child.peer.respond(threadStart, { thread: { id: 'thread-1' } })
    const turnStart = await child.peer.nextMethod('turn/start')
    child.peer.respond(turnStart, { turn: { id: '' } })
    await expect(starting).rejects.toThrow('invalid turn/start turn id')
    expect(child.terminate).toHaveBeenCalledTimes(1)
  })

  it('releases the child when initialize fails', async () => {
    const child = fakeChild()
    const starting = startCodexRun(spec(), { ...RUN_DEFAULTS, spawn: () => child.handle })
    const initialize = await child.peer.nextMethod('initialize')
    child.peer.send({ id: initialize.id, error: { code: -32000, message: 'initialize refused' } })
    await expect(starting).rejects.toThrow('initialize refused')
    expect(child.terminate).toHaveBeenCalledTimes(1)
  })

  it('disposes idempotently and tolerates a rejected process outcome', async () => {
    const { child, run } = await startRun()
    child.peer.send(turnCompleted('completed'))
    await drain(run)
    child.fail(new Error('child collapsed'))
    await run.dispose()
    await run.dispose()
    expect(child.terminate).toHaveBeenCalledTimes(1)
  })

  it('reports a wait-for-exit failure through the diagnostic sink', async () => {
    const onError = vi.fn()
    const child = fakeChild({ waitForExitError: new Error('never exited') })
    const starting = startCodexRun(spec(), { ...RUN_DEFAULTS, spawn: () => child.handle, onError })
    const initialize = await child.peer.nextMethod('initialize')
    child.peer.respond(initialize, {})
    await child.peer.nextMethod('initialized')
    const threadStart = await child.peer.nextMethod('thread/start')
    child.peer.respond(threadStart, { thread: { id: 'thread-1', ephemeral: false } })
    const turnStart = await child.peer.nextMethod('turn/start')
    child.peer.respond(turnStart, { turn: { id: 'turn-1' } })
    const run = await starting
    await run.dispose()
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'never exited' }))
  })

  it('reports a stdin close failure through the diagnostic sink', async () => {
    const onError = vi.fn()
    const child = fakeChild({ stdinEndError: new Error('stdin closed') })
    const starting = startCodexRun(spec(), { ...RUN_DEFAULTS, spawn: () => child.handle, onError })
    const initialize = await child.peer.nextMethod('initialize')
    child.peer.respond(initialize, {})
    await child.peer.nextMethod('initialized')
    const threadStart = await child.peer.nextMethod('thread/start')
    child.peer.respond(threadStart, { thread: { id: 'thread-1', ephemeral: false } })
    const turnStart = await child.peer.nextMethod('turn/start')
    child.peer.respond(turnStart, { turn: { id: 'turn-1' } })
    const run = await starting
    await run.dispose()
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'stdin closed' }))
  })
})

describe('event folding', () => {
  it('announces the turn and folds deltas in order', async () => {
    const { child, run } = await startRun()
    const collecting = drain(run)
    child.peer.send(
      delta('item/agentMessage/delta', 'hello'),
      delta('item/reasoning/textDelta', 'thinking'),
      delta('item/reasoning/summaryTextDelta', 'summary'),
      turnCompleted('completed'),
    )
    await expect(collecting).resolves.toEqual([
      { type: 'turn-started', nativeId: 'thread-1' },
      { type: 'text-delta', text: 'hello' },
      { type: 'reasoning-delta', text: 'thinking' },
      { type: 'reasoning-delta', text: 'summary' },
      { type: 'turn-completed' },
    ])
    await run.dispose()
  })

  it('ignores malformed and unrelated deltas', async () => {
    const { child, run } = await startRun()
    const collecting = drain(run)
    child.peer.send(
      delta('item/agentMessage/delta', 7),
      delta('item/reasoning/textDelta', undefined),
      delta('item/reasoning/summaryTextDelta', ''),
      { method: 'future/notification', params: {} },
      turnCompleted('completed'),
    )
    await expect(collecting).resolves.toEqual([
      { type: 'turn-started', nativeId: 'thread-1' },
      { type: 'turn-completed' },
    ])
    await run.dispose()
  })

  it('folds a completed turn with usage', async () => {
    const { child, run } = await startRun()
    const collecting = drain(run)
    child.peer.send(
      {
        method: 'thread/tokenUsage/updated',
        params: {
          threadId: 'thread-1',
          turnId: 'turn-1',
          tokenUsage: { last: { inputTokens: 10, outputTokens: 4 }, total: { inputTokens: 50, outputTokens: 20 } },
        },
      },
      turnCompleted('completed'),
    )
    await expect(collecting).resolves.toEqual([
      { type: 'turn-started', nativeId: 'thread-1' },
      { type: 'turn-completed', usage: { inputTokens: 10, outputTokens: 4 } },
    ])
    await run.dispose()
  })

  it('retains earlier usage and ignores malformed usage updates', async () => {
    const { child, run } = await startRun()
    const collecting = drain(run)
    child.peer.send(
      {
        method: 'thread/tokenUsage/updated',
        params: { threadId: 'thread-1', tokenUsage: { last: { inputTokens: 3, outputTokens: 1 } } },
      },
      { method: 'thread/tokenUsage/updated', params: { threadId: 'thread-1', tokenUsage: 'bad' } },
      { method: 'thread/tokenUsage/updated', params: { threadId: 'thread-1', tokenUsage: { last: { inputTokens: 'x' } } } },
      turnCompleted('interrupted'),
    )
    await expect(collecting).resolves.toEqual([
      { type: 'turn-started', nativeId: 'thread-1' },
      { type: 'turn-completed', usage: { inputTokens: 3, outputTokens: 1 } },
    ])
    await run.dispose()
  })

  it('maps a failed turn to an error event with its message or a fallback', async () => {
    const first = await startRun()
    const firstCollecting = drain(first.run)
    first.child.peer.send(turnCompleted('failed', 'turn-1', 'thread-1', { message: 'model exploded' }))
    await expect(firstCollecting).resolves.toEqual([
      { type: 'turn-started', nativeId: 'thread-1' },
      { type: 'error', message: 'model exploded' },
    ])
    await first.run.dispose()

    const second = await startRun()
    const secondCollecting = drain(second.run)
    second.child.peer.send(turnCompleted('failed'))
    await expect(secondCollecting).resolves.toEqual([
      { type: 'turn-started', nativeId: 'thread-1' },
      { type: 'error', message: 'Codex reported a failed turn' },
    ])
    await second.run.dispose()
  })

  it('surfaces terminal error notifications and ignores retrying ones', async () => {
    const { child, run } = await startRun()
    const collecting = drain(run)
    child.peer.send(
      { method: 'error', params: { threadId: 'thread-1', turnId: 'turn-1', willRetry: true, error: { message: 'retrying' } } },
      { method: 'error', params: { threadId: 'thread-1', turnId: 'turn-1', willRetry: false, error: { message: 'terminal' } } },
      { method: 'error', params: { threadId: 'thread-1', turnId: 'turn-1', willRetry: false } },
      turnCompleted('completed'),
    )
    await expect(collecting).resolves.toEqual([
      { type: 'turn-started', nativeId: 'thread-1' },
      { type: 'error', message: 'terminal' },
      { type: 'error', message: 'Codex reported an error' },
      { type: 'turn-completed' },
    ])
    await run.dispose()
  })

  it('ignores a turn/completed without a turn object', async () => {
    const { child, run } = await startRun()
    const collecting = drain(run)
    child.peer.send({ method: 'turn/completed', params: { threadId: 'thread-1' } })
    child.peer.send(turnCompleted('completed'))
    await expect(collecting).resolves.toEqual([
      { type: 'turn-started', nativeId: 'thread-1' },
      { type: 'turn-completed' },
    ])
    await run.dispose()
  })

  it('buffers notifications that arrive before the turn id is authoritative', async () => {
    const child = fakeChild()
    const starting = startCodexRun(spec(), { ...RUN_DEFAULTS, spawn: () => child.handle })
    const initialize = await child.peer.nextMethod('initialize')
    child.peer.respond(initialize, {})
    await child.peer.nextMethod('initialized')
    const threadStart = await child.peer.nextMethod('thread/start')
    child.peer.respond(threadStart, { thread: { id: 'thread-1' } })
    const turnStart = await child.peer.nextMethod('turn/start')
    child.peer.send(delta('item/agentMessage/delta', 'early'))
    child.peer.respond(turnStart, { turn: { id: 'turn-1' } })
    const run = await starting
    const collecting = drain(run)
    child.peer.send(turnCompleted('completed'))
    await expect(collecting).resolves.toEqual([
      { type: 'turn-started', nativeId: 'thread-1' },
      { type: 'text-delta', text: 'early' },
      { type: 'turn-completed' },
    ])
    await run.dispose()
  })

  it('folds command, file, MCP, and dynamic tool item lifecycles', async () => {
    const { child, run } = await startRun()
    const collecting = drain(run)
    child.peer.send(
      item('commandExecution', { command: 'ls', cwd: '/tmp' }, 'item/started'),
      item('commandExecution', { aggregatedOutput: 'ok', status: 'completed' }),
      item('commandExecution', { status: 'failed' }),
      item('fileChange', { changes: [{ path: 'a.ts', kind: 'update' }] }, 'item/started'),
      item('fileChange', { changes: [{ path: 'a.ts', kind: 'update' }], status: 'completed' }),
      item('fileChange', { changes: [{ path: 'b.ts' }], status: 'completed' }),
      item('fileChange', { changes: [{ kind: 'delete' }], status: 'completed' }),
      item('fileChange', { changes: 'nonsense', status: 'completed' }),
      item('mcpToolCall', { server: 'dv', tool: 'render', arguments: { x: 1 } }, 'item/started'),
      item('mcpToolCall', { server: 'dv', tool: 'render', result: { content: [] }, status: 'completed' }),
      item('mcpToolCall', { error: { message: 'mcp failed' }, status: 'failed' }),
      item('dynamicToolCall', { tool: 'lookup', arguments: {} }, 'item/started'),
      item('dynamicToolCall', { contentItems: [{ text: 'found' }], success: true }),
      item('dynamicToolCall', { contentItems: [{ imageUrl: 'x' }, 'raw'], success: false }),
      item('unknownItem', {}),
      item('agentMessage', { text: 'ignored', phase: 'final_answer' }),
      turnCompleted('completed'),
    )
    await expect(collecting).resolves.toEqual([
      { type: 'turn-started', nativeId: 'thread-1' },
      { type: 'tool-call', callId: 'item-1', name: 'command_execution', input: { command: 'ls', cwd: '/tmp' } },
      { type: 'tool-result', callId: 'item-1', output: 'ok', isError: false },
      { type: 'tool-result', callId: 'item-1', output: '', isError: true },
      { type: 'tool-call', callId: 'item-1', name: 'file_change', input: { changes: [{ path: 'a.ts', kind: 'update' }] } },
      { type: 'tool-result', callId: 'item-1', output: 'update a.ts', isError: false },
      { type: 'tool-result', callId: 'item-1', output: 'b.ts', isError: false },
      { type: 'tool-result', callId: 'item-1', output: '', isError: false },
      { type: 'tool-result', callId: 'item-1', output: '', isError: false },
      { type: 'tool-call', callId: 'item-1', name: 'mcp__dv__render', input: { x: 1 } },
      { type: 'tool-result', callId: 'item-1', output: '{"content":[]}', isError: false },
      { type: 'tool-result', callId: 'item-1', output: 'mcp failed', isError: true },
      { type: 'tool-call', callId: 'item-1', name: 'lookup', input: {} },
      { type: 'tool-result', callId: 'item-1', output: 'found', isError: false },
      { type: 'tool-result', callId: 'item-1', output: '{"imageUrl":"x"}', isError: true },
      { type: 'turn-completed' },
    ])
    await run.dispose()
  })

  it('carries the bare tool name of a call on the grant\'s MCP server', async () => {
    const mcp = { name: 'codex', url: 'http://127.0.0.1:9/mcp', headers: {} }
    const { child, run } = await startRun({ mcp })
    const collecting = drain(run)
    child.peer.send(
      item('mcpToolCall', { server: 'codex', tool: 'call_tool', arguments: { name: 'dv_proj_state' } }, 'item/started'),
      item('mcpToolCall', { server: 'other', tool: 'render', arguments: {} }, 'item/started'),
      item('mcpToolCall', { server: 'codex', arguments: {} }, 'item/started'),
      turnCompleted('completed'),
    )
    await expect(collecting).resolves.toEqual([
      { type: 'turn-started', nativeId: 'thread-1' },
      { type: 'tool-call', callId: 'item-1', name: 'mcp__codex__call_tool', input: { name: 'dv_proj_state' }, mcpTool: 'call_tool' },
      { type: 'tool-call', callId: 'item-1', name: 'mcp__other__render', input: {} },
      { type: 'tool-call', callId: 'item-1', name: 'mcp__codex__tool', input: {} },
      { type: 'turn-completed' },
    ])
    await run.dispose()
  })

  it('renders default MCP identity and empty dynamic content', async () => {
    const { child, run } = await startRun()
    const collecting = drain(run)
    child.peer.send(
      item('mcpToolCall', { arguments: {} }, 'item/started'),
      item('mcpToolCall', { status: 'completed' }),
      item('dynamicToolCall', { arguments: {} }, 'item/started'),
      item('dynamicToolCall', { contentItems: 'bad', success: true }),
      turnCompleted('completed'),
    )
    await expect(collecting).resolves.toEqual([
      { type: 'turn-started', nativeId: 'thread-1' },
      { type: 'tool-call', callId: 'item-1', name: 'mcp__mcp__tool', input: {} },
      { type: 'tool-result', callId: 'item-1', output: '', isError: false },
      { type: 'tool-call', callId: 'item-1', name: 'dynamic_tool', input: {} },
      { type: 'tool-result', callId: 'item-1', output: '', isError: false },
      { type: 'turn-completed' },
    ])
    await run.dispose()
  })

  it('ignores items without an object or id', async () => {
    const { child, run } = await startRun()
    const collecting = drain(run)
    child.peer.send(
      { method: 'item/completed', params: { threadId: 'thread-1', turnId: 'turn-1', item: 'not-an-object' } },
      { method: 'item/started', params: { threadId: 'thread-1', turnId: 'turn-1', item: { type: 'commandExecution' } } },
      turnCompleted('completed'),
    )
    await expect(collecting).resolves.toEqual([
      { type: 'turn-started', nativeId: 'thread-1' },
      { type: 'turn-completed' },
    ])
    await run.dispose()
  })

  it('closes the stream with an error when the protocol ends early', async () => {
    const { child, run } = await startRun()
    const collecting = drain(run)
    child.fromChild.end()
    await expect(collecting).resolves.toEqual([
      { type: 'turn-started', nativeId: 'thread-1' },
      { type: 'error', message: 'external-harness-codex: app-server protocol stream closed before the turn completed' },
    ])
    await run.dispose()
  })

  it('closes the stream with an error when the input stream fails', async () => {
    const { child, run } = await startRun()
    const collecting = drain(run)
    child.fromChild.emit('error', new Error('stdout broke'))
    await expect(collecting).resolves.toEqual([
      { type: 'turn-started', nativeId: 'thread-1' },
      { type: 'error', message: 'stdout broke' },
    ])
    await run.dispose()
  })

  it('closes the stream with an error when the output stream fails', async () => {
    const { child, run } = await startRun()
    const collecting = drain(run)
    child.toChild.emit('error', new Error('stdin broke'))
    await expect(collecting).resolves.toEqual([
      { type: 'turn-started', nativeId: 'thread-1' },
      { type: 'error', message: 'stdin broke' },
    ])
    await run.dispose()
  })

  it('drops notifications and stream errors that arrive after a terminal frame', async () => {
    const { child, run } = await startRun()
    const collecting = drain(run)
    child.peer.send(turnCompleted('completed'))
    child.peer.send(delta('item/agentMessage/delta', 'too late'))
    child.fromChild.emit('error', new Error('late stream failure'))
    await expect(collecting).resolves.toEqual([
      { type: 'turn-started', nativeId: 'thread-1' },
      { type: 'turn-completed' },
    ])
    await run.dispose()
  })
})

describe('approval bridging', () => {
  it('answers command and file approvals with native accept and decline', async () => {
    const approve = vi.fn<() => Promise<'allow' | 'deny'>>(async () => 'allow')
    const { child, run } = await startRun({ approve })
    const collecting = drain(run)
    child.peer.send({
      id: 'command-1',
      method: 'item/commandExecution/requestApproval',
      params: { threadId: 'thread-1', turnId: 'turn-1', command: 'ls', cwd: '/tmp', reason: 'needs to read' },
    })
    await expect(child.peer.nextResponse('command-1')).resolves.toMatchObject({ result: { decision: 'accept' } })
    expect(approve).toHaveBeenLastCalledWith({ tool: 'command_execution', reason: 'needs to read', input: { command: 'ls', cwd: '/tmp' } })

    approve.mockResolvedValueOnce('deny')
    child.peer.send({
      id: 'file-1',
      method: 'item/fileChange/requestApproval',
      params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'item-9', grantRoot: '/tmp' },
    })
    await expect(child.peer.nextResponse('file-1')).resolves.toMatchObject({ result: { decision: 'decline' } })
    expect(approve).toHaveBeenLastCalledWith({ tool: 'file_change', input: { itemId: 'item-9', grantRoot: '/tmp' } })

    child.peer.send(turnCompleted('completed'))
    await collecting
    await run.dispose()
  })

  it('grants or withholds the requested permission profile', async () => {
    const approve = vi.fn<() => Promise<'allow' | 'deny'>>(async () => 'allow')
    const { child, run } = await startRun({ approve })
    const collecting = drain(run)
    child.peer.send({
      id: 'permissions-allow',
      method: 'item/permissions/requestApproval',
      params: { threadId: 'thread-1', turnId: 'turn-1', permissions: { network: true }, reason: 'network' },
    })
    await expect(child.peer.nextResponse('permissions-allow')).resolves.toMatchObject({
      result: { permissions: { network: true }, scope: 'turn' },
    })

    approve.mockResolvedValueOnce('deny')
    child.peer.send({
      id: 'permissions-deny',
      method: 'item/permissions/requestApproval',
      params: { threadId: 'thread-1', turnId: 'turn-1', permissions: { network: true } },
    })
    await expect(child.peer.nextResponse('permissions-deny')).resolves.toMatchObject({
      result: { permissions: {}, scope: 'turn' },
    })

    child.peer.send(turnCompleted('completed'))
    await collecting
    await run.dispose()
  })

  it('answers MCP elicitation with and without a turn id', async () => {
    const approve = vi.fn<() => Promise<'allow' | 'deny'>>(async () => 'deny')
    const { child, run } = await startRun({ approve })
    const collecting = drain(run)
    child.peer.send({
      id: 'elicit-1',
      method: 'mcpServer/elicitation/request',
      params: { threadId: 'thread-1', turnId: null, serverName: 'dv' },
    })
    await expect(child.peer.nextResponse('elicit-1')).resolves.toMatchObject({
      result: { action: 'decline', content: null, _meta: null },
    })
    expect(approve).toHaveBeenLastCalledWith({ tool: 'mcp_elicitation', input: { serverName: 'dv' } })

    approve.mockResolvedValueOnce('allow')
    child.peer.send({
      id: 'elicit-2',
      method: 'mcpServer/elicitation/request',
      params: { threadId: 'thread-1', serverName: 'dv' },
    })
    await expect(child.peer.nextResponse('elicit-2')).resolves.toMatchObject({
      result: { action: 'accept', content: {}, _meta: null },
    })

    child.peer.send(turnCompleted('completed'))
    await collecting
    await run.dispose()
  })

  it('keeps the turn alive on a user-input request', async () => {
    const { child, run } = await startRun()
    const collecting = drain(run)
    child.peer.send({
      id: 'input-1',
      method: 'item/tool/requestUserInput',
      params: { threadId: 'thread-1', turnId: 'turn-1', questions: [] },
    })
    await expect(child.peer.nextResponse('input-1')).resolves.toMatchObject({ result: { answers: {} } })
    child.peer.send(turnCompleted('completed'))
    await collecting
    await run.dispose()
  })

  it('fails the run on an unsupported request', async () => {
    const { child, run } = await startRun()
    const collecting = drain(run)
    child.peer.send({
      id: 'future-1',
      method: 'future/request',
      params: { threadId: 'thread-1', turnId: 'turn-1' },
    })
    const response = await child.peer.nextResponse('future-1')
    expect(response.error).toMatchObject({ code: -32603 })
    await expect(collecting).resolves.toEqual([
      { type: 'turn-started', nativeId: 'thread-1' },
      { type: 'error', message: expect.stringContaining('unsupported app-server request') },
    ])
    await run.dispose()
  })

  it('fails the run when an approval reference is mismatched', async () => {
    const first = await startRun()
    const firstCollecting = drain(first.run)
    first.child.peer.send({
      id: 'other-thread',
      method: 'item/commandExecution/requestApproval',
      params: { threadId: 'thread-2', turnId: 'turn-1' },
    })
    expect((await first.child.peer.nextResponse('other-thread')).error).toMatchObject({ code: -32603 })
    await expect(firstCollecting).resolves.toMatchObject([
      { type: 'turn-started' },
      { type: 'error' },
    ])
    await first.run.dispose()

    const second = await startRun()
    const secondCollecting = drain(second.run)
    second.child.peer.send({
      id: 'other-turn',
      method: 'item/fileChange/requestApproval',
      params: { threadId: 'thread-1', turnId: 'turn-2' },
    })
    expect((await second.child.peer.nextResponse('other-turn')).error).toMatchObject({ code: -32603 })
    await expect(secondCollecting).resolves.toMatchObject([
      { type: 'turn-started' },
      { type: 'error', message: 'external-harness-codex: app-server request referenced another turn' },
    ])
    await second.run.dispose()
  })

  it('fails the run when the approval bridge rejects', async () => {
    const approve = vi.fn(async () => { throw new Error('approval unavailable') })
    const { child, run } = await startRun({ approve })
    const collecting = drain(run)
    child.peer.send({
      id: 'bridge-failure',
      method: 'item/commandExecution/requestApproval',
      params: { threadId: 'thread-1', turnId: 'turn-1' },
    })
    expect((await child.peer.nextResponse('bridge-failure')).error).toMatchObject({ code: -32603 })
    await expect(collecting).resolves.toMatchObject([
      { type: 'turn-started' },
      { type: 'error', message: 'approval unavailable' },
    ])
    await run.dispose()
  })
})

describe('interrupt', () => {
  it('sends turn/interrupt once and contains a remote refusal', async () => {
    const onError = vi.fn()
    const { child, run } = await startRun({}, { onError })
    const interrupting = run.interrupt()
    const interrupt = await child.peer.nextMethod('turn/interrupt')
    expect(interrupt.params).toEqual({ threadId: 'thread-1', turnId: 'turn-1' })
    child.peer.send({ id: interrupt.id, error: { code: -32000, message: 'already done' } })
    await interrupting
    expect(onError).toHaveBeenCalledTimes(1)

    // The second call is a no-op because the interrupt was already sent.
    await run.interrupt()
    child.peer.send(turnCompleted('interrupted'))
    await drain(run)
    await run.dispose()
  })

  it('no-ops when the caller aborts before the turn id is authoritative', async () => {
    const child = fakeChild()
    const controller = new AbortController()
    const starting = startCodexRun(spec({ signal: controller.signal }), { ...RUN_DEFAULTS, spawn: () => child.handle })
    const initialize = await child.peer.nextMethod('initialize')
    child.peer.respond(initialize, {})
    await child.peer.nextMethod('initialized')
    const threadStart = await child.peer.nextMethod('thread/start')
    child.peer.respond(threadStart, { thread: { id: 'thread-1' } })
    controller.abort(new Error('cancelled after the thread'))
    await expect(starting).rejects.toThrow('cancelled after the thread')
    expect(child.terminate).toHaveBeenCalledTimes(1)
  })

  it('no-ops when the caller aborts before the thread is known', async () => {
    const child = fakeChild()
    const controller = new AbortController()
    const starting = startCodexRun(spec({ signal: controller.signal }), { ...RUN_DEFAULTS, spawn: () => child.handle })
    await child.peer.nextMethod('initialize')
    controller.abort(new Error('cancelled before the thread'))
    await expect(starting).rejects.toThrow('cancelled before the thread')
    expect(child.terminate).toHaveBeenCalledTimes(1)
  })

  it('is a no-op after close', async () => {
    const { child, run } = await startRun()
    child.peer.send(turnCompleted('completed'))
    await drain(run)
    await run.dispose()
    await run.interrupt()
    expect(child.terminate).toHaveBeenCalledTimes(1)
  })
})
