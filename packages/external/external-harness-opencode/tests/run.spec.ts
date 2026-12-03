import { afterEach, describe, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { ExternalHarnessEvent, ExternalHarnessRun, ExternalHarnessSpec } from '@deepseek-ai/dsh-external-harness'
import { createOpencodeRun, parseModel } from '../src/run.ts'
import type { OpencodeRunOptions } from '../src/run.ts'
import { OpencodeServerLedger } from '../src/ledger.ts'
import { startFakeOpencodeServer } from './fixtures/opencode-server.ts'
import type { FakeOpencodeServer } from './fixtures/opencode-server.ts'

const SESSION = 'ses_fixture'

/** Mutable switches the mocked client module reads, so failure paths are reachable. */
const clientState: { closeThrows: boolean; streamError?: unknown } = vi.hoisted(() => ({ closeThrows: false }))

vi.mock('../src/client.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/client.ts')>()
  return {
    ...actual,
    subscribeEvents: async (...args: Parameters<typeof actual.subscribeEvents>) => {
      const failure = clientState.streamError
      if (failure !== undefined) {
        return {
          events: {
            async *[Symbol.asyncIterator]() { throw failure },
          },
          close: () => {},
        }
      }
      const stream = await actual.subscribeEvents(...args)
      return clientState.closeThrows
        ? { ...stream, close: () => { throw new Error('close boom') } }
        : stream
    },
  }
})

const servers: FakeOpencodeServer[] = []

afterEach(async () => {
  clientState.closeThrows = false
  clientState.streamError = undefined
  vi.restoreAllMocks()
  for (const server of servers.splice(0)) await server.close()
})

/** Start and track a fake server. */
async function serve(): Promise<FakeOpencodeServer> {
  const server = await startFakeOpencodeServer()
  servers.push(server)
  return server
}

/** Build one resolved start spec. */
function spec(overrides: Partial<ExternalHarnessSpec> = {}): ExternalHarnessSpec {
  return {
    sessionId: SessionId('session-1'),
    cwd: '/tmp/work',
    prompt: 'hello',
    permissionMode: 'supervised',
    mcp: null,
    signal: new AbortController().signal,
    approve: async () => 'allow',
    ...overrides,
  }
}

/** Build the non-provider run options. */
function runOptions(overrides: Partial<OpencodeRunOptions> = {}): OpencodeRunOptions {
  return {
    opencodePath: 'opencode',
    credentialEnv: {},
    serverStartTimeoutMs: 1000,
    ledger: new OpencodeServerLedger(join(tmpdir(), 'dsh-opencode-run-unused')),
    ...overrides,
  }
}

/** One accumulated assistant text event. */
function text(text: string): unknown {
  return {
    type: 'message.part.updated',
    properties: { sessionID: SESSION, part: { id: 'p1', messageID: 'a1', type: 'text', text } },
  }
}

/** One assistant message with token usage. */
function usage(id: string, input: number, output: number): unknown {
  return { type: 'message.updated', properties: { sessionID: SESSION, info: { id, role: 'assistant', tokens: { input, output } } } }
}

/** The turn's idle marker. */
function idle(sessionID = SESSION): unknown {
  return { type: 'session.idle', properties: { sessionID } }
}

/** One tool part snapshot. */
function tool(status: string, state: Record<string, unknown>): unknown {
  return {
    type: 'message.part.updated',
    properties: {
      sessionID: SESSION,
      part: { id: 't1', messageID: 'a1', type: 'tool', callID: 'call_1', tool: 'bash', state: { status, ...state } },
    },
  }
}

/** Drain a run's events. */
async function collect(run: ExternalHarnessRun): Promise<ExternalHarnessEvent[]> {
  const events: ExternalHarnessEvent[] = []
  for await (const event of run.events) events.push(event)
  return events
}

describe('parseModel', () => {
  it('splits a provider/model setting and rejects unusable values', () => {
    expect(parseModel('anthropic/claude')).toEqual({ providerID: 'anthropic', modelID: 'claude' })
    expect(parseModel('openrouter/meta/llama')).toEqual({ providerID: 'openrouter', modelID: 'meta/llama' })
    expect(parseModel(undefined)).toBeUndefined()
    expect(parseModel('/leading')).toBeUndefined()
    expect(parseModel('trailing/')).toBeUndefined()
  })
})

describe('createOpencodeRun', () => {
  it('creates a session, admits the prompt, and translates the turn', async () => {
    const server = await serve()
    const stop = vi.fn(async () => {})
    const run = await createOpencodeRun({ connection: { baseUrl: server.baseUrl, password: server.password }, stop }, spec({ instructions: 'be brief' }), runOptions())
    expect(run.nativeId()).toBe(SESSION)
    expect(server.requests[0]?.path).toBe('/session')
    const created = server.requests[0]?.body as { permission?: unknown } | undefined
    expect(Array.isArray(created?.permission)).toBe(true)
    const promptRequest = server.requests.find(request => request.path === `/session/${SESSION}/prompt_async`)
    expect(promptRequest?.query.get('directory')).toBe('/tmp/work')
    expect(promptRequest?.body).toEqual({ parts: [{ type: 'text', text: 'hello' }], system: 'be brief' })

    server.emit(usage('a1', 10, 20))
    server.emit(text('Hello'))
    server.emit(text('Hello world'))
    server.emit(tool('running', { input: { command: 'ls' } }))
    server.emit(tool('completed', { output: 'ok' }))
    server.emit(idle())

    await expect(collect(run)).resolves.toEqual([
      { type: 'turn-started', nativeId: SESSION },
      { type: 'text-delta', text: 'Hello' },
      { type: 'text-delta', text: ' world' },
      { type: 'tool-call', callId: 'call_1', name: 'bash', input: { command: 'ls' } },
      { type: 'tool-result', callId: 'call_1', output: 'ok', isError: false },
      { type: 'turn-completed', usage: { inputTokens: 10, outputTokens: 20 } },
    ])

    await run.dispose()
    expect(stop).toHaveBeenCalledTimes(1)
    await run.dispose()
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('registers the MCP grant and passes the pinned model through', async () => {
    const server = await serve()
    const stop = vi.fn(async () => {})
    const mcp = { name: 'dv', url: 'http://127.0.0.1:9/mcp', headers: { Authorization: 'Bearer token' } }
    const run = await createOpencodeRun(
      { connection: { baseUrl: server.baseUrl, password: server.password }, stop },
      spec({ mcp }),
      runOptions({ model: 'anthropic/claude' }),
    )
    expect(server.mcp).toEqual([{ name: 'dv', config: { type: 'remote', url: mcp.url, headers: mcp.headers } }])
    expect(server.requests.find(request => request.path === '/session')?.body)
      .toMatchObject({ model: { providerID: 'anthropic', modelID: 'claude' } })
    expect(server.requests.find(request => request.path === `/session/${SESSION}/prompt_async`)?.body)
      .toMatchObject({ model: { providerID: 'anthropic', modelID: 'claude' } })
    await run.dispose()
  })

  it('resumes the stored native session without creating a new one', async () => {
    const server = await serve()
    const run = await createOpencodeRun(
      { connection: { baseUrl: server.baseUrl, password: server.password }, stop: vi.fn(async () => {}) },
      spec({ resumeId: 'ses_existing' }),
      runOptions(),
    )
    expect(run.nativeId()).toBe('ses_existing')
    expect(server.requests.some(request => request.path === '/session')).toBe(false)
    expect(server.requests.some(request => request.path === '/session/ses_existing/prompt_async')).toBe(true)
    await run.dispose()
  })

  it('closes the event stream and rejects when the prompt is refused', async () => {
    const server = await startFakeOpencodeServer({ promptStatus: 500 })
    servers.push(server)
    await expect(createOpencodeRun(
      { connection: { baseUrl: server.baseUrl, password: server.password }, stop: vi.fn(async () => {}) },
      spec(),
      runOptions(),
    )).rejects.toThrow('OpenCode session.prompt_async failed with HTTP 500')
  })

  it('ignores events from another session and global frames', async () => {
    const server = await serve()
    const run = await createOpencodeRun(
      { connection: { baseUrl: server.baseUrl, password: server.password }, stop: vi.fn(async () => {}) },
      spec(),
      runOptions(),
    )
    server.emit({ type: 'message.part.updated', properties: { sessionID: 'other', part: { id: 'p', messageID: 'm', type: 'text', text: 'nope' } } })
    server.emit({ type: 'server.connected', properties: {} })
    server.emit(idle())
    await expect(collect(run)).resolves.toEqual([
      { type: 'turn-started', nativeId: SESSION },
      { type: 'turn-completed' },
    ])
    await run.dispose()
  })

  it('reports a turn error and a stream that ends without a terminal event', async () => {
    const failing = await serve()
    const failingRun = await createOpencodeRun(
      { connection: { baseUrl: failing.baseUrl, password: failing.password }, stop: vi.fn(async () => {}) },
      spec(),
      runOptions(),
    )
    failing.emit({ type: 'session.error', properties: { sessionID: SESSION, error: { name: 'ProviderAuthError', data: { message: 'bad key' } } } })
    await expect(collect(failingRun)).resolves.toEqual([
      { type: 'turn-started', nativeId: SESSION },
      { type: 'error', message: 'ProviderAuthError: bad key' },
    ])
    await failingRun.dispose()

    const ending = await serve()
    const endingRun = await createOpencodeRun(
      { connection: { baseUrl: ending.baseUrl, password: ending.password }, stop: vi.fn(async () => {}) },
      spec(),
      runOptions(),
    )
    await ending.close()
    await expect(collect(endingRun)).resolves.toEqual([
      { type: 'turn-started', nativeId: SESSION },
      { type: 'error', message: 'OpenCode closed the event stream before the turn completed' },
    ])
    await endingRun.dispose()
  })

  it('surfaces an abrupt transport failure as an error event', async () => {
    const server = await serve()
    const run = await createOpencodeRun(
      { connection: { baseUrl: server.baseUrl, password: server.password }, stop: vi.fn(async () => {}) },
      spec(),
      runOptions(),
    )
    server.abortStream()
    const events = await collect(run)
    expect(events[0]).toEqual({ type: 'turn-started', nativeId: SESSION })
    expect(events.at(-1)).toMatchObject({ type: 'error' })
    await run.dispose()
  })

  it('renders a non-Error transport failure as its string form', async () => {
    const server = await serve()
    clientState.streamError = 'plain transport failure'
    const run = await createOpencodeRun(
      { connection: { baseUrl: server.baseUrl, password: server.password }, stop: vi.fn(async () => {}) },
      spec(),
      runOptions(),
    )
    clientState.streamError = undefined
    await expect(collect(run)).resolves.toEqual([
      { type: 'turn-started', nativeId: SESSION },
      { type: 'error', message: 'plain transport failure' },
    ])
    await run.dispose()
  })
})

describe('approvals', () => {
  it('answers an allow decision with once and forwards the reason', async () => {
    const server = await serve()
    const approve = vi.fn(async () => 'allow' as const)
    const run = await createOpencodeRun(
      { connection: { baseUrl: server.baseUrl, password: server.password }, stop: vi.fn(async () => {}) },
      spec({ approve }),
      runOptions(),
    )
    server.emit({
      type: 'permission.asked',
      properties: { id: 'perm_1', sessionID: SESSION, permission: 'bash', patterns: ['*'], metadata: { reason: 'needs to run' } },
    })
    server.emit(idle())
    await expect(collect(run)).resolves.toEqual([
      { type: 'turn-started', nativeId: SESSION },
      { type: 'turn-completed' },
    ])
    expect(approve).toHaveBeenCalledWith({ tool: 'bash', input: { reason: 'needs to run' }, reason: 'needs to run' })
    expect(server.replies).toEqual(['once'])
    await run.dispose()
  })

  it('answers a deny decision with reject', async () => {
    const server = await serve()
    const approve = vi.fn(async () => 'deny' as const)
    const run = await createOpencodeRun(
      { connection: { baseUrl: server.baseUrl, password: server.password }, stop: vi.fn(async () => {}) },
      spec({ approve }),
      runOptions(),
    )
    server.emit({
      type: 'permission.asked',
      properties: { id: 'perm_1', sessionID: SESSION, permission: 'bash', patterns: ['*'], metadata: {} },
    })
    server.emit(idle())
    await collect(run)
    expect(approve).toHaveBeenCalledWith({ tool: 'bash', input: {} })
    expect(server.replies).toEqual(['reject'])
    await run.dispose()
  })

  it('ignores a request without an id and falls back to the unknown tool name', async () => {
    const server = await serve()
    const approve = vi.fn(async () => 'allow' as const)
    const run = await createOpencodeRun(
      { connection: { baseUrl: server.baseUrl, password: server.password }, stop: vi.fn(async () => {}) },
      spec({ approve }),
      runOptions(),
    )
    server.emit({ type: 'permission.asked', properties: { sessionID: SESSION } })
    server.emit({ type: 'permission.asked', properties: { id: 'perm_2', sessionID: SESSION } })
    server.emit(idle())
    await collect(run)
    expect(approve).toHaveBeenCalledTimes(1)
    expect(approve).toHaveBeenCalledWith({ tool: 'unknown', input: undefined, reason: undefined })
    expect(server.replies).toEqual(['once'])
    await run.dispose()
  })
})

describe('interrupt and disposal', () => {
  it('posts an abort with the session directory', async () => {
    const server = await serve()
    const run = await createOpencodeRun(
      { connection: { baseUrl: server.baseUrl, password: server.password }, stop: vi.fn(async () => {}) },
      spec(),
      runOptions(),
    )
    await run.interrupt()
    const request = server.requests.find(entry => entry.path === `/session/${SESSION}/abort`)
    expect(request?.query.get('directory')).toBe('/tmp/work')
    await server.aborted
    await run.dispose()
  })

  it('reports a failed abort to the diagnostic sink', async () => {
    const server = await serve()
    const onError = vi.fn()
    const run = await createOpencodeRun(
      { connection: { baseUrl: server.baseUrl, password: server.password }, stop: vi.fn(async () => {}) },
      spec(),
      runOptions({ onError }),
    )
    await server.close()
    await run.interrupt()
    expect(onError).toHaveBeenCalledTimes(1)
    await run.dispose()
  })

  it('stops cleanly when disposed mid-iteration', async () => {
    const server = await serve()
    const run = await createOpencodeRun(
      { connection: { baseUrl: server.baseUrl, password: server.password }, stop: vi.fn(async () => {}) },
      spec(),
      runOptions(),
    )
    const iterator = run.events[Symbol.asyncIterator]()
    await expect(iterator.next()).resolves.toEqual({ value: { type: 'turn-started', nativeId: SESSION }, done: false })
    const pending = iterator.next()
    await run.dispose()
    await expect(pending).resolves.toMatchObject({ done: true })
  })

  it('reports stream-close and server-stop failures to the diagnostic sink', async () => {
    const server = await serve()
    const onError = vi.fn()
    clientState.closeThrows = true
    const run = await createOpencodeRun(
      { connection: { baseUrl: server.baseUrl, password: server.password }, stop: async () => { throw new Error('stop boom') } },
      spec(),
      runOptions({ onError }),
    )
    await run.dispose()
    expect(onError).toHaveBeenCalledTimes(2)
  })
})
