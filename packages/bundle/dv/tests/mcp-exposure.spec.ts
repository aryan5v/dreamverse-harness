/**
 * What an external harness that runs a DreamVerse conversation sees of its tools: the bundle's host rows boot as in
 * `bundle.ts`, with the skill loader and the host half of the canvas plugin, and an in-memory MCP client lists the
 * tools of an `mcp-host` grant that uses the `operator-external` row's tool exposure. Every configured direct tool is
 * listed with its definition, every other exposed tool is deferred behind `find_tools` and `call_tool`, and the listing
 * stays a small fraction of listing every exposed tool. `expected/tools/mcp-gateway.json` pins the two gateway tool
 * definitions, whose `find_tools` description names every deferred tool.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { entryListSchema } from '@deepseek-ai/cordis-plugin-include'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import * as ToolSkill from '@deepseek-ai/dsh-tool-skill'
import type { ToolExecutionInput } from '@deepseek-ai/dsh-tools'
import { createAccessServer } from '@deepseek-ai/dsh-mcp-host/src/server.ts'
import type { McpHostAccess } from '@deepseek-ai/dsh-mcp-host/src/types.ts'
import { Config as OperatorConfig, resolveMcpExposure } from '@deepseek-ai/dsh-operator-external'
import * as UiCanvas from '@dv/ui-canvas'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import type { Tool } from '@modelcontextprotocol/client'
import * as yaml from 'js-yaml'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bootBundle, type Bundle, type Row } from './bundle.ts'

/** `@dv/inspector` registers `dv_inspect_image` only while `llm`, `agentDefaultModel` and `attachments` exist. */
const MODEL_SERVICES = {
  name: 'stand-in-model-services',
  apply(ctx: Context): void {
    ctx.provide('llm', {})
    ctx.provide('agentDefaultModel', {})
    ctx.provide('attachments', {})
  },
}

const SESSION = SessionId('dv-mcp-exposure')

/** @returns the validated config of the patch's `operator-external` row. */
function operatorConfig(): OperatorConfig {
  const patch = yaml.load(readFileSync(fileURLToPath(new URL('../cordis.patch.yml', import.meta.url)), 'utf8'), { schema: entryListSchema })
  const rows = (patch as Array<{ insert?: Row[] }>).flatMap(entry => entry.insert ?? [])
  const row = rows.find(entry => entry.id === 'operator-external')
  if (row === undefined) throw new Error('the bundle patch mounts no operator-external row')
  return OperatorConfig(row.config as OperatorConfig)
}

/**
 * List the tools one grant access serves over an in-memory MCP connection.
 * @param ctx - booted composition whose tool registry the grant reads.
 * @param access - the grant's session, filter, and optional direct-listing predicate.
 * @returns the `tools/list` result entries.
 */
async function listTools(ctx: Context, access: McpHostAccess): Promise<Tool[]> {
  const host = new Context()
  host.provide('tools', {
    schemas: () => ctx.tools.schemas(),
    get: (name: string) => ctx.tools.get(name),
    execute: (input: ToolExecutionInput) => ctx.tools.execute(input),
  } as never)
  host.provide('agents', { get: () => ({ id: SESSION }) as Agent } as never)
  const server = createAccessServer(host, access, 20)
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'dv-mcp-exposure', version: '1.0.0' }, { capabilities: {} })
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  try {
    return (await client.listTools()).tools
  } finally {
    await client.close()
    await server.close()
    await host.fiber.dispose()
  }
}

describe('DreamVerse tools over an external-harness MCP grant', () => {
  let bundle: Bundle
  let all: Tool[]
  let deferred: Tool[]
  let direct: string[]

  beforeAll(async () => {
    bundle = await bootBundle({
      skills: SkillRegistry, agents: AgentRegistry, 'tool-skill': ToolSkill, 'model-services': MODEL_SERVICES, 'dv-ui-canvas': UiCanvas,
    })
    const config = operatorConfig()
    expect(config.toolExposure).toBe('deferred')
    direct = config.directTools
    const exposure = resolveMcpExposure(config.toolExposure, config.directTools)
    all = await listTools(bundle.ctx, { sessionId: SESSION, name: 'dreamverse', allow: exposure.allow })
    deferred = await listTools(bundle.ctx, { sessionId: SESSION, name: 'dreamverse', ...exposure })
  })

  afterAll(async () => {
    await bundle.dispose()
  })

  it('lists every configured direct tool and the two gateway tools, and nothing else', () => {
    expect(deferred.map(tool => tool.name).sort()).toEqual([...direct, 'find_tools', 'call_tool'].sort())
  })

  it('names every deferred exposed tool in the find_tools catalog', async () => {
    const hidden = all.map(tool => tool.name).filter(name => !direct.includes(name))
    expect(hidden.length).toBeGreaterThan(40)
    const catalog = deferred.find(tool => tool.name === 'find_tools')?.description ?? ''
    for (const name of hidden) {
      const [group, ...member] = name.split('_').length >= 3 ? [name.split('_').slice(0, 2).join('_'), ...name.split('_').slice(2)] : [name]
      expect(catalog, name).toMatch(new RegExp(`${group}_\\*: [^\\n]*\\b${member.join('_')}\\b`))
    }
    const gateway = deferred.filter(tool => tool.name === 'find_tools' || tool.name === 'call_tool')
    await expect(`${JSON.stringify(gateway, null, 2)}\n`).toMatchFileSnapshot('./expected/tools/mcp-gateway.json')
  })

  it('keeps the deferred listing under a third of listing every exposed tool', () => {
    expect(JSON.stringify(deferred).length).toBeLessThan(JSON.stringify(all).length / 3)
  })
})
