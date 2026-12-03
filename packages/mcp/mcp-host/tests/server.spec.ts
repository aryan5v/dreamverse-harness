import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import type { ToolDefinition, ToolExecutionInput, ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import type { ToolSchema } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createAccessServer } from '../src/server.ts'
import type { McpHostAccess } from '../src/types.ts'

const SESSION = SessionId('session-1')

const AGENT = { id: SESSION } as Agent

const TEXT_SCHEMA: ToolSchema = {
  name: 'dv_models_list',
  description: 'List models.',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
}

/** Connect a low-level server to a fresh in-memory MCP client. */
async function connect(server: ReturnType<typeof createAccessServer>): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'mcp-host-test', version: '1.0.0' }, { capabilities: {} })
  onTestFinished(async () => {
    await client.close()
    await server.close()
  })
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  return client
}

/** Build a context exposing only the registry members this package reads. */
function fakeContext(options: {
  agent?: Agent | undefined
  schemas?: ToolSchema[]
  definitions?: Map<string, ToolDefinition>
  execute?: (input: ToolExecutionInput) => Promise<ToolExecutionResult>
}): Context {
  const ctx = new Context()
  ctx.provide('tools', {
    schemas: () => options.schemas ?? [TEXT_SCHEMA],
    get: (name: string) => options.definitions?.get(name),
    execute: (input: ToolExecutionInput) => options.execute?.(input)
      ?? Promise.resolve({ isError: false, value: null, content: [{ type: 'text', text: 'unused' }] }),
  } as never)
  ctx.provide('agents', { get: () => options.agent } as never)
  onTestFinished(async () => { await ctx.fiber.dispose() })
  return ctx
}

/** One definition whose execution is supplied by the test. */
function definition(name: string): ToolDefinition {
  return {
    name,
    description: `${name} description`,
    parameters: { type: 'object' },
    output: { schema: { type: 'object' }, render: () => [{ type: 'text', text: '' }] },
    execute: async () => ({ isError: false, value: null, content: [] }),
  }
}

const ACCESS: McpHostAccess = {
  sessionId: SESSION,
  allow: name => name.startsWith('dv_'),
  name: 'dreamverse',
}

describe('grant MCP server', () => {
  it('lists only allowed tools as MCP definitions', async () => {
    const blocked: ToolSchema = { name: 'run_code', description: 'PTC', parameters: { type: 'object' } }
    const ctx = fakeContext({ agent: AGENT, schemas: [TEXT_SCHEMA, blocked] })
    const client = await connect(createAccessServer(ctx, ACCESS))
    const listed = await client.listTools()
    expect(listed.tools).toEqual([{
      name: 'dv_models_list',
      description: 'List models.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    }])
  })

  it('runs an allowed tool and returns its converted result', async () => {
    const calls: ToolExecutionInput[] = []
    const ctx = fakeContext({
      agent: AGENT,
      definitions: new Map([['dv_models_list', definition('dv_models_list')]]),
      execute: async (input) => {
        calls.push(input)
        return { isError: false, value: null, content: [{ type: 'text', text: 'listed 3 models' }] }
      },
    })
    const client = await connect(createAccessServer(ctx, ACCESS))
    const result = await client.callTool({ name: 'dv_models_list', arguments: { limit: 3 } })
    expect(result).toEqual({ content: [{ type: 'text', text: 'listed 3 models' }] })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.name).toBe('dv_models_list')
    expect(calls[0]?.arguments).toEqual({ limit: 3 })
    expect(calls[0]?.agent).toBe(AGENT)
    expect(String(calls[0]?.callId)).toMatch(/^mcp-/)
  })

  it('defaults missing tool arguments to an empty object', async () => {
    const args: unknown[] = []
    const ctx = fakeContext({
      agent: AGENT,
      definitions: new Map([['dv_models_list', definition('dv_models_list')]]),
      execute: async (input) => {
        args.push(input.arguments)
        return { isError: false, value: null, content: [{ type: 'text', text: 'ok' }] }
      },
    })
    const client = await connect(createAccessServer(ctx, ACCESS))
    await client.callTool({ name: 'dv_models_list' })
    expect(args).toEqual([{}])
  })

  it('refuses a tool outside the allowlist', async () => {
    const ctx = fakeContext({
      agent: AGENT,
      definitions: new Map([['run_code', definition('run_code')]]),
    })
    const client = await connect(createAccessServer(ctx, ACCESS))
    await expect(client.callTool({ name: 'run_code', arguments: {} })).rejects.toThrow('is not available')
  })

  it('refuses an allowed name with no visible definition', async () => {
    const ctx = fakeContext({ agent: AGENT })
    const client = await connect(createAccessServer(ctx, ACCESS))
    await expect(client.callTool({ name: 'dv_missing', arguments: {} })).rejects.toThrow('is not available')
  })

  it('refuses listing when the session has no live agent', async () => {
    const ctx = fakeContext({ agent: undefined })
    const client = await connect(createAccessServer(ctx, ACCESS))
    await expect(client.listTools()).rejects.toThrow('session is not running')
  })

  it('refuses calling when the session has no live agent', async () => {
    const ctx = fakeContext({
      agent: undefined,
      definitions: new Map([['dv_models_list', definition('dv_models_list')]]),
    })
    const client = await connect(createAccessServer(ctx, ACCESS))
    await expect(client.callTool({ name: 'dv_models_list', arguments: {} })).rejects.toThrow('session is not running')
  })

  it('refuses a tool whose registered parameters are not an object schema', async () => {
    const ctx = fakeContext({ agent: AGENT, schemas: [{ name: 'dv_bad', description: 'bad', parameters: { type: 'string' } }] })
    const client = await connect(createAccessServer(ctx, ACCESS))
    await expect(client.listTools()).rejects.toThrow()
  })

  it('refuses both methods when the grant is already gone', async () => {
    const ctx = fakeContext({ agent: AGENT })
    const client = await connect(createAccessServer(ctx, undefined))
    await expect(client.listTools()).rejects.toThrow('no longer valid')
    await expect(client.callTool({ name: 'dv_models_list', arguments: {} })).rejects.toThrow('no longer valid')
  })
})
