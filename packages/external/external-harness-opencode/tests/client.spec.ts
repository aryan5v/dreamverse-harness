import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  abortSession,
  addMcpServer,
  authorizationHeader,
  checkHealth,
  createSession,
  parseSseFrames,
  promptAsync,
  replyPermission,
  subscribeEvents,
} from '../src/client.ts'
import type { OpencodeConnection } from '../src/client.ts'
import { startFakeOpencodeServer } from './fixtures/opencode-server.ts'
import type { FakeOpencodeServer } from './fixtures/opencode-server.ts'

const signal = new AbortController().signal
const servers: FakeOpencodeServer[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const server of servers.splice(0)) await server.close()
})

/** Start and track a fake server for teardown. */
async function serve(): Promise<FakeOpencodeServer> {
  const server = await startFakeOpencodeServer()
  servers.push(server)
  return server
}

/** Connection to a fake server. */
function connectionOf(server: FakeOpencodeServer): OpencodeConnection {
  return { baseUrl: server.baseUrl, password: server.password }
}

/** Drain one async iterable. */
async function collect(iterable: AsyncIterable<unknown>): Promise<unknown[]> {
  const values: unknown[] = []
  for await (const value of iterable) values.push(value)
  return values
}

/** Build a response body stream from string chunks. */
function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
}

describe('authorizationHeader', () => {
  it('builds the Basic value for the opencode user', () => {
    expect(authorizationHeader('pw')).toBe(`Basic ${Buffer.from('opencode:pw').toString('base64')}`)
  })
})

describe('checkHealth', () => {
  it('reports a healthy server and a failing status', async () => {
    const healthy = await serve()
    await expect(checkHealth(connectionOf(healthy), signal)).resolves.toBe(true)

    const failing = await startFakeOpencodeServer({ healthStatus: 503 })
    servers.push(failing)
    await expect(checkHealth(connectionOf(failing), signal)).resolves.toBe(false)
  })

  it('reports an unreachable server as unhealthy', async () => {
    await expect(checkHealth({ baseUrl: 'http://127.0.0.1:1', password: 'x' }, signal)).resolves.toBe(false)
  })
})

describe('createSession', () => {
  it('posts the directory, model, and permission ruleset', async () => {
    const server = await serve()
    const permission = [{ permission: '*', pattern: '*', action: 'ask' }]
    await expect(createSession(connectionOf(server), {
      directory: '/tmp/work',
      model: { providerID: 'anthropic', modelID: 'claude' },
      permission,
    }, signal)).resolves.toEqual({ id: 'ses_fixture' })
    const request = server.requests.at(-1)
    expect(request?.method).toBe('POST')
    expect(request?.path).toBe('/session')
    expect(request?.query.get('directory')).toBe('/tmp/work')
    expect(request?.body).toEqual({ model: { providerID: 'anthropic', modelID: 'claude' }, permission })
    expect(request?.authorization).toBe(authorizationHeader(server.password))
  })

  it('omits the model when the deployment pinned none', async () => {
    const server = await serve()
    await createSession(connectionOf(server), { directory: '/tmp/work', permission: [] }, signal)
    expect(server.requests.at(-1)?.body).toEqual({ permission: [] })
  })

  it('rejects a response without a session id', async () => {
    const server = await startFakeOpencodeServer({ sessionId: null })
    servers.push(server)
    await expect(createSession(connectionOf(server), { directory: '/tmp/work', permission: [] }, signal))
      .rejects.toThrow('OpenCode session.create returned no session id')
  })

  it('rejects a failing response with the server diagnostic', async () => {
    const server = await startFakeOpencodeServer({ sessionStatus: 500, sessionErrorBody: '{"error":"boom"}' })
    servers.push(server)
    await expect(createSession(connectionOf(server), { directory: '/tmp/work', permission: [] }, signal))
      .rejects.toThrow('OpenCode session.create failed with HTTP 500: {"error":"boom"}')
  })

  it('rejects a failing response with an empty body', async () => {
    const server = await startFakeOpencodeServer({ sessionStatus: 500, sessionErrorBody: '' })
    servers.push(server)
    await expect(createSession(connectionOf(server), { directory: '/tmp/work', permission: [] }, signal))
      .rejects.toThrow('OpenCode session.create failed with HTTP 500')
  })
})

describe('addMcpServer', () => {
  it('registers a remote MCP server with its headers', async () => {
    const server = await serve()
    await addMcpServer(connectionOf(server), {
      name: 'dv',
      url: 'http://127.0.0.1:9/mcp',
      headers: { Authorization: 'Bearer token' },
    }, signal)
    expect(server.mcp).toEqual([{
      name: 'dv',
      config: { type: 'remote', url: 'http://127.0.0.1:9/mcp', headers: { Authorization: 'Bearer token' } },
    }])
  })
})

describe('promptAsync', () => {
  it('posts the prompt text, system instructions, and model', async () => {
    const server = await serve()
    await promptAsync(connectionOf(server), {
      sessionID: 'ses_1',
      directory: '/tmp/work',
      text: 'hello',
      system: 'be brief',
      model: { providerID: 'anthropic', modelID: 'claude' },
    }, signal)
    const request = server.requests.at(-1)
    expect(request?.path).toBe('/session/ses_1/prompt_async')
    expect(request?.query.get('directory')).toBe('/tmp/work')
    expect(request?.body).toEqual({
      parts: [{ type: 'text', text: 'hello' }],
      system: 'be brief',
      model: { providerID: 'anthropic', modelID: 'claude' },
    })
  })

  it('posts only the text when no overrides are set', async () => {
    const server = await serve()
    await promptAsync(connectionOf(server), { sessionID: 'ses_1', directory: '/tmp/work', text: 'hi' }, signal)
    expect(server.requests.at(-1)?.body).toEqual({ parts: [{ type: 'text', text: 'hi' }] })
  })
})

describe('abortSession and replyPermission', () => {
  it('posts an abort for the session', async () => {
    const server = await serve()
    await abortSession(connectionOf(server), 'ses_1', '/tmp/work', signal)
    const request = server.requests.at(-1)
    expect(request?.method).toBe('POST')
    expect(request?.path).toBe('/session/ses_1/abort')
  })

  it('posts a permission reply', async () => {
    const server = await serve()
    await replyPermission(connectionOf(server), 'perm_1', 'once', signal)
    expect(server.requests.at(-1)?.body).toEqual({ reply: 'once' })
  })
})

describe('subscribeEvents', () => {
  it('yields parsed events and closes on demand', async () => {
    const server = await serve()
    const stream = await subscribeEvents(connectionOf(server), '/tmp/work', signal)
    server.emit({ type: 'one' })
    server.emit({ type: 'two' })
    const iterator = stream.events[Symbol.asyncIterator]()
    await expect(iterator.next()).resolves.toEqual({ value: { type: 'server.connected', properties: {} }, done: false })
    await expect(iterator.next()).resolves.toEqual({ value: { type: 'one' }, done: false })
    await expect(iterator.next()).resolves.toEqual({ value: { type: 'two' }, done: false })
    stream.close()
    stream.close()
  })

  it('rejects when the caller signal is already aborted', async () => {
    const server = await serve()
    const controller = new AbortController()
    controller.abort()
    await expect(subscribeEvents(connectionOf(server), undefined, controller.signal)).rejects.toThrow()
  })

  it('rejects a failing subscription and a bodyless response', async () => {
    const failing = await startFakeOpencodeServer({ eventStatus: 500 })
    servers.push(failing)
    await expect(subscribeEvents(connectionOf(failing), undefined, signal))
      .rejects.toThrow('OpenCode event.subscribe failed with HTTP 500')

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }))
    await expect(subscribeEvents({ baseUrl: 'http://127.0.0.1:9', password: 'x' }, undefined, signal))
      .rejects.toThrow('OpenCode event.subscribe returned no response body')
  })
})

describe('parseSseFrames', () => {
  it('parses complete and trailing frames, skipping comments and malformed data', async () => {
    const frames = await collect(parseSseFrames(streamOf([
      ': comment\nevent: message\n\n',
      'data: {"a":1}\n\n',
      'data: not json\n\n',
      'data: {"b":2,\ndata: "c":3}\n\n',
      'data: {"d":4}',
    ])))
    expect(frames).toEqual([{ a: 1 }, { b: 2, c: 3 }, { d: 4 }])
  })

  it('reassembles a frame split across chunks', async () => {
    const frames = await collect(parseSseFrames(streamOf(['data: {"x"', ':1}\n\n'])))
    expect(frames).toEqual([{ x: 1 }])
  })
})
