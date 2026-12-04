import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { request as httpRequest } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import type { ToolDefinition, ToolExecutionInput, ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import type { ToolSchema } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import McpHost from '../src/index.ts'
import type { McpHostGrant } from '../src/index.ts'

const SESSION = SessionId('session-1')

const AGENT = { id: SESSION } as Agent

const TEXT_SCHEMA: ToolSchema = {
  name: 'dv_models_list',
  description: 'List models.',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
}

const BLOCKED_SCHEMA: ToolSchema = {
  name: 'run_code',
  description: 'PTC transport.',
  parameters: { type: 'object' },
}

/** One visible tool definition; the registry-level `execute` fake is what runs. */
function definition(): ToolDefinition {
  return {
    name: 'dv_models_list',
    description: 'List models.',
    parameters: { type: 'object' },
    output: { schema: { type: 'object' }, render: () => [{ type: 'text', text: '' }] },
    execute: async () => null,
  }
}

/** Options for one started host. */
interface HostOptions {
  agent?: Agent | undefined
  execute?: (input: ToolExecutionInput) => Promise<ToolExecutionResult>
  idleTimeoutMs?: number
}

/** Start the plugin against fake registries and return its service. */
async function startHost(options: HostOptions = {}): Promise<McpHost> {
  const execute = options.execute ?? (async () => ({
    isError: false, value: null, content: [{ type: 'text', text: 'ok' }],
  }))
  const ctx = new Context()
  ctx.provide('tools', {
    schemas: () => [TEXT_SCHEMA, BLOCKED_SCHEMA],
    get: (name: string) => name === 'dv_models_list' ? definition() : undefined,
    execute,
  } as never)
  ctx.provide('agents', { get: () => options.agent } as never)
  await ctx.plugin(McpHost, { port: 0, idleTimeoutMs: options.idleTimeoutMs ?? 60_000, findToolsLimit: 20 })
  onTestFinished(async () => { await ctx.fiber.dispose() })
  return ctx.mcpHost
}

/** Open a grant exposing only `dv_*` tools. */
function openGrant(host: McpHost): McpHostGrant {
  return host.open({ sessionId: SESSION, allow: name => name.startsWith('dv_'), name: 'dreamverse' })
}

/** Connect a real Streamable HTTP MCP client through one grant. */
async function connectClient(grant: McpHostGrant): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(grant.url), {
    requestInit: { headers: grant.headers },
  })
  const client = new Client(
    { name: 'mcp-host-test', version: '1.0.0' },
    { capabilities: {}, versionNegotiation: { mode: 'auto' } },
  )
  onTestFinished(async () => { await client.close() })
  await client.connect(transport)
  return client
}

/** POST one raw JSON-RPC request so the HTTP status is observable. */
async function rawToolList(grant: McpHostGrant, authorization?: string): Promise<Response> {
  return await fetch(grant.url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...authorization === undefined ? {} : { authorization },
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  })
}

/** Start a POST, send a partial body, then drop the connection. */
async function abortMidBody(host: McpHost): Promise<void> {
  await new Promise<void>((resolve) => {
    const request = httpRequest({
      host: '127.0.0.1',
      port: host.port,
      path: '/mcp',
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    })
    request.on('error', () => { resolve() })
    request.on('socket', () => {
      request.write('{"jsonrpc":"2.0",')
      setTimeout(() => { request.destroy(); resolve() }, 20)
    })
    request.flushHeaders()
  })
  await new Promise(resolve => setTimeout(resolve, 50))
}

describe('mcp host plugin', () => {
  it('lists the allowlisted tools and runs one call through a real HTTP client', async () => {
    const host = await startHost({ agent: AGENT })
    const grant = openGrant(host)
    expect(grant.url).toBe(`http://127.0.0.1:${host.port}/mcp`)
    expect(grant.headers.authorization).toMatch(/^Bearer /)

    const client = await connectClient(grant)
    const listed = await client.listTools()
    expect(listed.tools.map(tool => tool.name)).toEqual(['dv_models_list'])

    const result = await client.callTool({ name: 'dv_models_list', arguments: { limit: 2 } })
    expect(result).toMatchObject({ content: [{ type: 'text', text: 'ok' }] })
  })

  it('serves 2025-era requests that the SDK forwards as a cloned Request', async () => {
    const host = await startHost({ agent: AGENT })
    const grant = openGrant(host)
    const response = await rawToolList(grant, grant.headers.authorization)
    expect(response.status).toBe(200)
    const data = (await response.text()).split('\n').find(line => line.startsWith('data: '))
    expect(JSON.parse(data?.slice('data: '.length) ?? '')).toMatchObject({ result: { tools: [{ name: 'dv_models_list' }] } })
  })

  it('refuses a tool the grant allowlist excludes', async () => {
    const host = await startHost({ agent: AGENT })
    const client = await connectClient(openGrant(host))
    await expect(client.callTool({ name: 'run_code', arguments: {} })).rejects.toThrow('is not available')
  })

  it('refuses every method while the session has no live agent', async () => {
    const host = await startHost({ agent: undefined })
    const client = await connectClient(openGrant(host))
    await expect(client.listTools()).rejects.toThrow('session is not running')
  })

  it('refuses requests with no Authorization header', async () => {
    const host = await startHost({ agent: AGENT })
    const response = await rawToolList(openGrant(host))
    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toBe('Bearer')
  })

  it('refuses an unknown bearer token', async () => {
    const host = await startHost({ agent: AGENT })
    const response = await rawToolList(openGrant(host), 'Bearer not-a-real-token')
    expect(response.status).toBe(401)
  })

  it('refuses a revoked bearer token', async () => {
    const host = await startHost({ agent: AGENT })
    const grant = openGrant(host)
    grant.revoke()
    grant.revoke()
    expect((await rawToolList(grant, grant.headers.authorization)).status).toBe(401)
  })

  it('refuses a token idle past its configured timeout', async () => {
    const now = vi.spyOn(Date, 'now')
    const base = Date.now()
    now.mockReturnValue(base)
    try {
      const host = await startHost({ agent: AGENT, idleTimeoutMs: 1_000 })
      const grant = openGrant(host)
      expect((await rawToolList(grant, grant.headers.authorization)).status).toBe(200)
      now.mockReturnValue(base + 1_001)
      expect((await rawToolList(grant, grant.headers.authorization)).status).toBe(401)
    } finally {
      now.mockRestore()
    }
  })

  it('fails activation when the configured port is already bound', async () => {
    const first = await startHost({ agent: AGENT })
    const ctx = new Context()
    ctx.provide('tools', {} as never)
    ctx.provide('agents', {} as never)
    onTestFinished(async () => { await ctx.fiber.dispose() })
    await expect(ctx.plugin(McpHost, { port: first.port, idleTimeoutMs: 60_000, findToolsLimit: 20 })).rejects.toThrow()
  })

  it('defaults the grant name and exposes every tool when the allowlist admits them', async () => {
    const host = await startHost({ agent: AGENT })
    const grant = host.open({ sessionId: SESSION, allow: () => true })
    const client = await connectClient(grant)
    expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(['dv_models_list', 'run_code'])
  })

  it('reports a rejected modern request and keeps serving', async () => {
    const host = await startHost({ agent: AGENT })
    const grant = openGrant(host)
    const rejected = await fetch(grant.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...grant.headers,
        'mcp-protocol-version': '2026-07-28',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    })
    expect(rejected.status).toBe(400)
    const client = await connectClient(grant)
    expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(['dv_models_list'])
  })

  it('survives a client that drops a request body mid-flight', async () => {
    const host = await startHost({ agent: AGENT })
    await abortMidBody(host)
    const client = await connectClient(openGrant(host))
    expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(['dv_models_list'])
  })
})

describe('mcp host plugin with deferred tools', () => {
  it('captures the direct predicate on the grant and serves the gateway through a real HTTP client', async () => {
    const host = await startHost({ agent: AGENT })
    const grant = host.open({ sessionId: SESSION, allow: () => true, direct: name => name === 'dv_models_list' })
    const client = await connectClient(grant)
    expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(['dv_models_list', 'find_tools', 'call_tool'])
    const result = await client.callTool({ name: 'call_tool', arguments: { name: 'dv_models_list', arguments: {} } })
    expect(result).toMatchObject({ content: [{ type: 'text', text: 'ok' }] })
  })
})
