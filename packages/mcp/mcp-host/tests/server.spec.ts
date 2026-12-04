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
    const client = await connect(createAccessServer(ctx, ACCESS, 20))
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
    const client = await connect(createAccessServer(ctx, ACCESS, 20))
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
    const client = await connect(createAccessServer(ctx, ACCESS, 20))
    await client.callTool({ name: 'dv_models_list' })
    expect(args).toEqual([{}])
  })

  it('refuses a tool outside the allowlist', async () => {
    const ctx = fakeContext({
      agent: AGENT,
      definitions: new Map([['run_code', definition('run_code')]]),
    })
    const client = await connect(createAccessServer(ctx, ACCESS, 20))
    await expect(client.callTool({ name: 'run_code', arguments: {} })).rejects.toThrow('is not available')
  })

  it('refuses an allowed name with no visible definition', async () => {
    const ctx = fakeContext({ agent: AGENT })
    const client = await connect(createAccessServer(ctx, ACCESS, 20))
    await expect(client.callTool({ name: 'dv_missing', arguments: {} })).rejects.toThrow('is not available')
  })

  it('refuses listing when the session has no live agent', async () => {
    const ctx = fakeContext({ agent: undefined })
    const client = await connect(createAccessServer(ctx, ACCESS, 20))
    await expect(client.listTools()).rejects.toThrow('session is not running')
  })

  it('refuses calling when the session has no live agent', async () => {
    const ctx = fakeContext({
      agent: undefined,
      definitions: new Map([['dv_models_list', definition('dv_models_list')]]),
    })
    const client = await connect(createAccessServer(ctx, ACCESS, 20))
    await expect(client.callTool({ name: 'dv_models_list', arguments: {} })).rejects.toThrow('session is not running')
  })

  it('refuses a tool whose registered parameters are not an object schema', async () => {
    const ctx = fakeContext({ agent: AGENT, schemas: [{ name: 'dv_bad', description: 'bad', parameters: { type: 'string' } }] })
    const client = await connect(createAccessServer(ctx, ACCESS, 20))
    await expect(client.listTools()).rejects.toThrow()
  })

  it('refuses both methods when the grant is already gone', async () => {
    const ctx = fakeContext({ agent: AGENT })
    const client = await connect(createAccessServer(ctx, undefined, 20))
    await expect(client.listTools()).rejects.toThrow('no longer valid')
    await expect(client.callTool({ name: 'dv_models_list', arguments: {} })).rejects.toThrow('no longer valid')
  })
})

const TIMELINE_SCHEMA: ToolSchema = {
  name: 'dv_timeline_clip_add',
  description: 'Add a clip to the timeline. Places the clip at a time.\nSecond line.',
  parameters: { type: 'object', properties: { clip: { type: 'string' } }, required: ['clip'] },
}

const RENDER_SCHEMA: ToolSchema = {
  name: 'dv_shot_render',
  description: 'Render one shot',
  parameters: { type: 'object' },
}

const DEFERRED_ACCESS: McpHostAccess = {
  ...ACCESS,
  direct: name => name === 'dv_models_list',
}

/** Context whose allowed tools are one direct and two deferred tools, every one callable. */
function deferredContext(execute?: (input: ToolExecutionInput) => Promise<ToolExecutionResult>): Context {
  const schemas = [TEXT_SCHEMA, TIMELINE_SCHEMA, RENDER_SCHEMA]
  return fakeContext({
    agent: AGENT,
    schemas,
    definitions: new Map(schemas.map(schema => [schema.name, definition(schema.name)])),
    ...execute === undefined ? {} : { execute },
  })
}

/** Parse the JSON text of a successful `find_tools` result. */
function foundJson(result: Awaited<ReturnType<Client['callTool']>>): unknown {
  expect(result.isError).toBeUndefined()
  const [block] = result.content as Array<{ type: string; text: string }>
  return JSON.parse(block?.text ?? '')
}

describe('grant MCP server with deferred tools', () => {
  it('lists direct tools and the two gateway tools whose catalog names every deferred tool', async () => {
    const client = await connect(createAccessServer(deferredContext(), DEFERRED_ACCESS, 20))
    const { tools } = await client.listTools()
    expect(tools.map(tool => tool.name)).toEqual(['dv_models_list', 'find_tools', 'call_tool'])
    expect(tools[1]?.description).toContain('Unlisted tools:\ndv_timeline_*: clip_add\ndv_shot_*: render')
  })

  it('lists no gateway tool when the direct predicate accepts every allowed tool', async () => {
    const client = await connect(createAccessServer(deferredContext(), { ...ACCESS, direct: () => true }, 20))
    expect((await client.listTools()).tools.map(tool => tool.name))
      .toEqual(['dv_models_list', 'dv_timeline_clip_add', 'dv_shot_render'])
  })

  it('refuses listing when an allowed tool uses a gateway tool name', async () => {
    const clash: ToolSchema = { name: 'call_tool', description: 'clash', parameters: { type: 'object' } }
    const ctx = fakeContext({ agent: AGENT, schemas: [TEXT_SCHEMA, clash] })
    const client = await connect(createAccessServer(ctx, { ...DEFERRED_ACCESS, allow: () => true }, 20))
    await expect(client.listTools()).rejects.toThrow('reserves for deferred tool access')
  })

  it('searches deferred tools by name and description words and caps the matches', async () => {
    const client = await connect(createAccessServer(deferredContext(), DEFERRED_ACCESS, 1))
    const found = await client.callTool({ name: 'find_tools', arguments: { query: 'clip_add shot' } })
    expect(foundJson(found)).toEqual({
      matches: [{ name: 'dv_timeline_clip_add', summary: 'Add a clip to the timeline.' }],
      omitted: 1,
    })
    const all = await connect(createAccessServer(deferredContext(), DEFERRED_ACCESS, 20))
    expect(foundJson(await all.callTool({ name: 'find_tools', arguments: { query: 'RENDER' } }))).toEqual({
      matches: [{ name: 'dv_shot_render', summary: 'Render one shot' }],
    })
  })

  it('describes named allowed tools with their input schemas and reports unknown names', async () => {
    const client = await connect(createAccessServer(deferredContext(), DEFERRED_ACCESS, 20))
    const found = await client.callTool({
      name: 'find_tools',
      arguments: { names: ['dv_timeline_clip_add', 'run_code'], query: 'timeline' },
    })
    expect(foundJson(found)).toEqual({
      tools: [{
        name: 'dv_timeline_clip_add',
        description: TIMELINE_SCHEMA.description,
        inputSchema: TIMELINE_SCHEMA.parameters,
      }],
      unknown: ['run_code'],
      matches: [{ name: 'dv_timeline_clip_add', summary: 'Add a clip to the timeline.' }],
    })
    expect(foundJson(await client.callTool({ name: 'find_tools', arguments: { names: ['dv_shot_render'] } })))
      .toEqual({ tools: [{ name: 'dv_shot_render', description: 'Render one shot', inputSchema: { type: 'object' } }] })
  })

  it.each([
    [{}, 'pass `query`, `names`, or both'],
    [{ query: 3 }, '`query` must be a string'],
    [{ names: ['ok', 1] }, '`names` must be an array of strings'],
    [{ query: ' _ ' }, '`query` contains no words'],
  ])('reports invalid find_tools input %j as a tool error', async (args, message) => {
    const client = await connect(createAccessServer(deferredContext(), DEFERRED_ACCESS, 20))
    expect(await client.callTool({ name: 'find_tools', arguments: args }))
      .toEqual({ content: [{ type: 'text', text: message }], isError: true })
  })

  it('runs a deferred tool through call_tool on the same execution path as a direct call', async () => {
    const calls: ToolExecutionInput[] = []
    const ctx = deferredContext(async (input) => {
      calls.push(input)
      return { isError: true, error: { message: 'clip missing' }, content: [{ type: 'text', text: 'clip missing' }] }
    })
    const client = await connect(createAccessServer(ctx, DEFERRED_ACCESS, 20))
    const result = await client.callTool({
      name: 'call_tool',
      arguments: { name: 'dv_timeline_clip_add', arguments: { clip: 'c1' } },
    })
    expect(result).toEqual({ content: [{ type: 'text', text: 'clip missing' }], isError: true })
    expect(calls.map(call => [call.name, call.arguments, call.agent])).toEqual([['dv_timeline_clip_add', { clip: 'c1' }, AGENT]])
    expect(String(calls[0]?.callId)).toMatch(/^mcp-/)
    await client.callTool({ name: 'call_tool', arguments: { name: 'dv_shot_render' } })
    expect(calls[1]?.arguments).toEqual({})
  })

  it('still runs a deferred tool called directly by name', async () => {
    const calls: string[] = []
    const ctx = deferredContext(async (input) => {
      calls.push(input.name)
      return { isError: false, value: null, content: [{ type: 'text', text: 'ok' }] }
    })
    const client = await connect(createAccessServer(ctx, DEFERRED_ACCESS, 20))
    expect(await client.callTool({ name: 'dv_shot_render', arguments: {} })).toEqual({ content: [{ type: 'text', text: 'ok' }] })
    expect(calls).toEqual(['dv_shot_render'])
  })

  it.each([
    [{ arguments: {} }, '`name` must be a non-empty tool name'],
    [{ name: 'dv_shot_render', arguments: [1] }, '`arguments` for tool "dv_shot_render" must be an object'],
    [{ name: 'dv_shot_render', arguments: null }, '`arguments` for tool "dv_shot_render" must be an object'],
    [{ name: 'run_code', arguments: {} }, 'tool "run_code" is not available in this session'],
    [{ name: 'dv_missing' }, 'tool "dv_missing" is not available in this session'],
  ])('reports call_tool input %j that cannot run as a tool error naming the tool', async (args, message) => {
    const client = await connect(createAccessServer(deferredContext(), DEFERRED_ACCESS, 20))
    expect(await client.callTool({ name: 'call_tool', arguments: args }))
      .toEqual({ content: [{ type: 'text', text: message }], isError: true })
  })

  it('treats gateway names as ordinary unknown tools when the grant defers nothing', async () => {
    const client = await connect(createAccessServer(deferredContext(), ACCESS, 20))
    await expect(client.callTool({ name: 'find_tools', arguments: { query: 'x' } })).rejects.toThrow('is not available')
  })
})
