// Fixture stand-in for `opencode serve` used by spawn-path specs. It never
// contacts a model: it answers the health, session, MCP, abort, and prompt
// routes and publishes a scripted event sequence on the SSE stream.
//
// argv: serve --hostname=H --port=P
// env: FAKE_OPENCODE_SCENARIO = text | permission | error | hang

import { createServer } from 'node:http'

const args = process.argv.slice(2)
const portArg = args.find((arg) => arg.startsWith('--port='))
const port = portArg === undefined ? 0 : Number(portArg.slice('--port='.length))
const scenario = process.env.FAKE_OPENCODE_SCENARIO ?? 'text'

const clients = new Set()
let pendingPermission = null

if (scenario === 'hang') {
  // Stay alive without ever listening, so the readiness wait must time out.
  setInterval(() => {}, 60_000)
} else {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    if (request.method === 'GET' && url.pathname === '/global/health') {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end('{"healthy":true}')
      return
    }
    if (request.method === 'POST' && url.pathname === '/session') {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end('{"id":"ses_fixture"}')
      return
    }
    if (request.method === 'POST' && url.pathname === '/mcp') {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end('{}')
      return
    }
    if (request.method === 'GET' && url.pathname === '/event') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      response.write(`data: ${JSON.stringify({ type: 'server.connected', properties: {} })}\n\n`)
      clients.add(response)
      response.on('close', () => { clients.delete(response) })
      return
    }
    if (request.method === 'POST' && /^\/session\/[^/]+\/prompt_async$/.test(url.pathname)) {
      const forcedStatus = Number(process.env.FAKE_OPENCODE_PROMPT_STATUS ?? '204')
      if (forcedStatus !== 204) {
        response.writeHead(forcedStatus, { 'Content-Type': 'application/json' })
        response.end('{"error":"prompt refused"}')
        return
      }
      response.writeHead(204)
      response.end()
      runScenario()
      return
    }
    if (request.method === 'POST' && /^\/session\/[^/]+\/abort$/.test(url.pathname)) {
      response.writeHead(204)
      response.end()
      emit({ type: 'session.idle', properties: { sessionID: 'ses_fixture' } })
      return
    }
    if (request.method === 'POST' && /^\/permission\/[^/]+\/reply$/.test(url.pathname)) {
      let body = ''
      request.on('data', (chunk) => { body += chunk.toString() })
      request.on('end', () => {
        response.writeHead(200, { 'Content-Type': 'application/json' })
        response.end('{}')
        if (pendingPermission !== null) {
          pendingPermission = null
          emit({ type: 'session.idle', properties: { sessionID: 'ses_fixture' } })
        }
      })
      return
    }
    response.writeHead(404, { 'Content-Type': 'application/json' })
    response.end('{}')
  })
  server.listen(port, '127.0.0.1', () => {
    process.stdout.write(`opencode server listening on http://127.0.0.1:${port}\n`)
  })
}

function emit(event) {
  const frame = `data: ${JSON.stringify(event)}\n\n`
  for (const client of clients) client.write(frame)
}

function runScenario() {
  if (scenario === 'permission') {
    emit({ type: 'message.updated', properties: { sessionID: 'ses_fixture', info: { id: 'a1', role: 'assistant', tokens: { input: 1, output: 2 } } } })
    pendingPermission = 'perm_1'
    emit({
      type: 'permission.asked',
      properties: {
        id: 'perm_1',
        sessionID: 'ses_fixture',
        permission: 'bash',
        patterns: ['*'],
        metadata: { reason: 'needs to run a command' },
      },
    })
    return
  }
  if (scenario === 'error') {
    emit({
      type: 'session.error',
      properties: { sessionID: 'ses_fixture', error: { name: 'ProviderAuthError', data: { message: 'bad key' } } },
    })
    return
  }
  emit({ type: 'message.updated', properties: { sessionID: 'ses_fixture', info: { id: 'u1', role: 'user' } } })
  emit({
    type: 'message.part.updated',
    properties: { sessionID: 'ses_fixture', part: { id: 'u1p', messageID: 'u1', type: 'text', text: 'ignored prompt' } },
  })
  emit({
    type: 'message.updated',
    properties: { sessionID: 'ses_fixture', info: { id: 'a1', role: 'assistant', tokens: { input: 10, output: 20 } } },
  })
  emit({
    type: 'message.part.updated',
    properties: { sessionID: 'ses_fixture', part: { id: 'p1', messageID: 'a1', type: 'text', text: 'Hello' } },
  })
  emit({
    type: 'message.part.updated',
    properties: { sessionID: 'ses_fixture', part: { id: 'p1', messageID: 'a1', type: 'text', text: 'Hello world' } },
  })
  emit({
    type: 'message.part.updated',
    properties: {
      sessionID: 'ses_fixture',
      part: { id: 't1', messageID: 'a1', type: 'tool', callID: 'call_1', tool: 'bash', state: { status: 'running', input: { command: 'ls' } } },
    },
  })
  emit({
    type: 'message.part.updated',
    properties: {
      sessionID: 'ses_fixture',
      part: { id: 't1', messageID: 'a1', type: 'tool', callID: 'call_1', tool: 'bash', state: { status: 'completed', input: { command: 'ls' }, output: 'ok' } },
    },
  })
  emit({ type: 'session.idle', properties: { sessionID: 'ses_fixture' } })
}
