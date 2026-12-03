/**
 * In-process stand-in for an `opencode serve` instance. It implements the
 * subset of the OpenCode HTTP API the provider uses, records every request, and
 * lets a spec push server-sent events by hand so no real binary is needed.
 */

import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

/** One request the fake server received. */
export interface RecordedRequest {
  readonly method: string
  readonly path: string
  readonly query: URLSearchParams
  readonly body: unknown
  readonly authorization: string | undefined
}

/** A running fake OpenCode server. */
export interface FakeOpencodeServer {
  /** Loopback origin the provider connects to. */
  readonly baseUrl: string
  /** Password the fake server expects; it does not enforce it. */
  readonly password: string
  /** Every request in arrival order. */
  readonly requests: RecordedRequest[]
  /** Reply values posted to `permission.reply`. */
  readonly replies: string[]
  /** Bodies posted to `mcp.add`. */
  readonly mcp: unknown[]
  /** Resolves when `prompt_async` was called. */
  readonly prompted: Promise<void>
  /** Resolves when `session.abort` was called. */
  readonly aborted: Promise<void>
  /** Push one event to every open event subscription. */
  emit(event: unknown): void
  /** Destroy every event subscription's socket, simulating an abrupt transport failure. */
  abortStream(): void
  /** Close subscriptions and the listener. */
  close(): Promise<void>
}

/** Behavior the fake server can vary per spec. */
export interface FakeServerOptions {
  /** Session id returned by `session.create`; `null` returns a payload without an id. */
  readonly sessionId?: string | null
  /** HTTP status for `global.health`; a non-2xx makes the provider keep polling. */
  readonly healthStatus?: number
  /** HTTP status for `session.create`. */
  readonly sessionStatus?: number
  /** Body sent with a failing `session.create`; defaults to `{}`. */
  readonly sessionErrorBody?: string
  /** HTTP status for `event.subscribe`. */
  readonly eventStatus?: number
  /** HTTP status for `session.prompt_async`; a non-204 makes session creation succeed but prompting fail. */
  readonly promptStatus?: number
}

/** Read a request body to a string. */
function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = ''
    request.on('data', (chunk: Buffer) => { body += chunk.toString() })
    request.on('end', () => { resolve(body) })
    request.on('error', reject)
  })
}

/** Parse a JSON body, tolerating an empty or malformed one. */
function parseBody(body: string): unknown {
  if (body.length === 0) return undefined
  try {
    return JSON.parse(body) as unknown
  } catch {
    return body
  }
}

/** Start one fake OpenCode server on an ephemeral loopback port. */
export async function startFakeOpencodeServer(options: FakeServerOptions = {}): Promise<FakeOpencodeServer> {
  const requests: RecordedRequest[] = []
  const replies: string[] = []
  const mcp: unknown[] = []
  const clients = new Set<ServerResponse>()
  const password = 'fixture-password'
  let resolvePrompted: () => void = () => {}
  const prompted = new Promise<void>((resolve) => { resolvePrompted = resolve })
  let resolveAborted: () => void = () => {}
  const aborted = new Promise<void>((resolve) => { resolveAborted = resolve })

  const server = createServer((request, response) => {
    void handle(request, response)
  })

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    const body = parseBody(await readBody(request))
    requests.push({
      method: request.method ?? 'GET',
      path: url.pathname,
      query: url.searchParams,
      body,
      authorization: request.headers.authorization,
    })
    if (request.method === 'GET' && url.pathname === '/global/health') {
      const status = options.healthStatus ?? 200
      response.writeHead(status, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ healthy: status === 200 }))
      return
    }
    if (request.method === 'POST' && url.pathname === '/session') {
      const status = options.sessionStatus ?? 200
      response.writeHead(status, { 'Content-Type': 'application/json' })
      response.end(status === 200
        ? JSON.stringify(options.sessionId === null ? {} : { id: options.sessionId ?? 'ses_fixture' })
        : options.sessionErrorBody ?? '{}')
      return
    }
    if (request.method === 'POST' && url.pathname === '/mcp') {
      mcp.push(body)
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end('{}')
      return
    }
    if (request.method === 'GET' && url.pathname === '/event') {
      const status = options.eventStatus ?? 200
      if (status !== 200) {
        response.writeHead(status, { 'Content-Type': 'application/json' })
        response.end('{"error":"subscription failed"}')
        return
      }
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      response.write(`data: ${JSON.stringify({ type: 'server.connected', properties: {} })}\n\n`)
      clients.add(response)
      response.on('close', () => { clients.delete(response) })
      return
    }
    if (request.method === 'POST' && /^\/session\/[^/]+\/prompt_async$/.test(url.pathname)) {
      const status = options.promptStatus ?? 204
      if (status !== 204) {
        response.writeHead(status, { 'Content-Type': 'application/json' })
        response.end('{"error":"prompt refused"}')
        return
      }
      response.writeHead(204)
      response.end()
      resolvePrompted()
      return
    }
    if (request.method === 'POST' && /^\/session\/[^/]+\/abort$/.test(url.pathname)) {
      response.writeHead(204)
      response.end()
      resolveAborted()
      return
    }
    if (request.method === 'POST' && /^\/permission\/[^/]+\/reply$/.test(url.pathname)) {
      const record = body as { reply?: unknown } | undefined
      replies.push(typeof record?.reply === 'string' ? record.reply : '')
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end('{}')
      return
    }
    response.writeHead(404, { 'Content-Type': 'application/json' })
    response.end('{"error":"not found"}')
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address() as AddressInfo
  let closed = false
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    password,
    requests,
    replies,
    mcp,
    prompted,
    aborted,
    emit: (event: unknown) => {
      const frame = `data: ${JSON.stringify(event)}\n\n`
      for (const client of clients) client.write(frame)
    },
    abortStream: () => {
      for (const client of clients) client.destroy()
      clients.clear()
    },
    close: async () => {
      if (closed) return
      closed = true
      for (const client of clients) client.end()
      clients.clear()
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error === undefined) resolve()
          else reject(error)
        })
      })
    },
  }
}
