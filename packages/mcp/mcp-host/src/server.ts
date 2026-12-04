/**
 * Per-request MCP server construction: a fresh `McpServer` exposes the grant's
 * filtered `tools/list` and `tools/call` methods against one live session.
 * `tools/call` runs the harness registry's full pipeline and converts the
 * settled result into the MCP result vocabulary. A grant with deferred tools
 * lists the `find_tools` and `call_tool` gateway tools instead of them, and
 * `call_tool` runs its target through the same allow check and pipeline as a
 * direct call.
 *
 * @module
 */

import { INVALID_REQUEST, METHOD_NOT_FOUND, McpServer, ProtocolError, specTypeSchemas } from '@modelcontextprotocol/server'
import type { CallToolResult, Tool } from '@modelcontextprotocol/server'
import type { Context } from '@deepseek-ai/cordis'
// The `dsh-agent` type import also declares `ctx.agents`; the side-effect type
// imports declare `ctx.tools` and the optional `attachments` service on Context.
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ToolCallId, type ToolSchema } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-attachment'
import type {} from '@deepseek-ai/dsh-tools'
import { toCallToolResult } from './convert.ts'
import { FIND_TOOLS_NAME, findTools, isGatewayTool, parseGatewayCall, splitExposure } from './gateway.ts'
import type { McpHostAccess } from './types.ts'

/** Harness implementation version advertised to MCP clients. */
const SERVER_VERSION = '0.1.0'

/** MCP server name used when a grant declares none. */
export const DEFAULT_SERVER_NAME = 'dsh'

/** Refusal shared by list and call when the session has no live agent. */
const NO_AGENT_MESSAGE = 'the session is not running; start or resume it before using its tools'

/**
 * Build the MCP server serving one authenticated request.
 *
 * The returned server is connected by the caller to that request's transport.
 * Handlers live on the underlying low-level server because the visible tool set
 * changes with every request; a missing {@link McpHostAccess} (the grant was
 * revoked between authentication and server construction) yields a server that
 * refuses both methods instead of exposing another grant's tools.
 *
 * @param ctx - plugin context providing the tool registry, agent registry, and optional attachments.
 * @param access - access captured when the request's bearer token authenticated, or undefined when the grant vanished.
 * @param findToolsLimit - maximum number of search matches one `find_tools` call returns.
 * @returns the per-request MCP server.
 */
export function createAccessServer(ctx: Context, access: McpHostAccess | undefined, findToolsLimit: number): McpServer {
  const mcp = new McpServer(
    { name: access?.name ?? DEFAULT_SERVER_NAME, version: SERVER_VERSION },
    { capabilities: { tools: {} } },
  )
  const server = mcp.server
  if (access === undefined) {
    const refuse = (): never => {
      throw new ProtocolError(METHOD_NOT_FOUND, 'this MCP grant is no longer valid')
    }
    server.setRequestHandler('tools/list', refuse)
    server.setRequestHandler('tools/call', refuse)
    return mcp
  }

  server.setRequestHandler('tools/list', () => {
    const allowed = allowedSchemas(ctx, access, liveAgent(ctx, access))
    const listed = access.direct === undefined ? allowed : splitExposure(allowed, access.direct).listed
    return { tools: listed.map(toMcpTool) }
  })

  server.setRequestHandler('tools/call', async (request, serverCtx) => {
    const { name } = request.params
    const args = request.params.arguments ?? {}
    const agent = liveAgent(ctx, access)
    const call: ToolRun = { agent, requestId: String(serverCtx.mcpReq.id), signal: serverCtx.mcpReq.signal }
    if (access.direct !== undefined && isGatewayTool(name)) {
      if (name === FIND_TOOLS_NAME) {
        const found = findTools(args, splitExposure(allowedSchemas(ctx, access, agent), access.direct), findToolsLimit)
        return toolText(found.text, found.isError)
      }
      const target = parseGatewayCall(args)
      if ('error' in target) return toolText(target.error, true)
      if (!isCallable(ctx, access, agent, target.name)) return toolText(unavailable(target.name), true)
      return server.projectCallToolResult(await runTool(ctx, call, target.name, target.arguments), undefined)
    }
    if (!isCallable(ctx, access, agent, name)) throw new ProtocolError(METHOD_NOT_FOUND, unavailable(name))
    return server.projectCallToolResult(await runTool(ctx, call, name, args), undefined)
  })

  return mcp
}

/** One `tools/call` request's agent, JSON-RPC id, and cancellation signal. */
interface ToolRun {
  readonly agent: Agent
  readonly requestId: string
  readonly signal: AbortSignal
}

/**
 * Resolve the live agent of the grant's session.
 * @param ctx - plugin context providing the agent registry.
 * @param access - the request's captured grant access.
 * @returns the session's live agent.
 * @throws ProtocolError when the session has no live agent.
 */
function liveAgent(ctx: Context, access: McpHostAccess): Agent {
  const agent = ctx.agents.get(access.sessionId)
  if (agent === undefined) throw new ProtocolError(INVALID_REQUEST, NO_AGENT_MESSAGE)
  return agent
}

/**
 * The session's visible tool schemas the grant allows, in registry order.
 * @param ctx - plugin context providing the tool registry.
 * @param access - the request's captured grant access.
 * @param agent - the session's live agent.
 * @returns the allowed schemas.
 */
function allowedSchemas(ctx: Context, access: McpHostAccess, agent: Agent): ToolSchema[] {
  return ctx.tools.schemas(agent).filter(schema => access.allow(schema.name))
}

/**
 * Whether the grant allows a tool and the session has a visible definition for it.
 * @param ctx - plugin context providing the tool registry.
 * @param access - the request's captured grant access.
 * @param agent - the session's live agent.
 * @param name - requested tool name.
 * @returns whether a call to the tool may run.
 */
function isCallable(ctx: Context, access: McpHostAccess, agent: Agent, name: string): boolean {
  return access.allow(name) && ctx.tools.get(name, agent) !== undefined
}

/**
 * Run one tool through the registry's full pipeline and convert its settled result.
 * @param ctx - plugin context providing the tool registry and optional attachments.
 * @param run - the request's agent, id, and cancellation signal.
 * @param name - registered tool name the grant allows.
 * @param args - the tool's own arguments.
 * @returns the MCP tool-call result.
 */
async function runTool(ctx: Context, run: ToolRun, name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  const result = await ctx.tools.execute({
    callId: ToolCallId(`mcp-${run.requestId}`),
    name,
    arguments: args,
    agent: run.agent,
    signal: run.signal,
  })
  return await toCallToolResult(result, ctx.get('attachments'), run.signal)
}

/**
 * Build a text-only MCP tool result.
 * @param text - the result text.
 * @param isError - whether the result reports a tool error.
 * @returns the MCP tool-call result.
 */
function toolText(text: string, isError: boolean): CallToolResult {
  const content: CallToolResult['content'] = [{ type: 'text', text }]
  return isError ? { content, isError } : { content }
}

/**
 * Describe a tool the grant cannot run.
 * @param name - requested tool name.
 * @returns the refusal text naming the tool.
 */
function unavailable(name: string): string {
  return `tool "${name}" is not available in this session`
}

/**
 * Project one harness tool schema onto an MCP tool definition.
 * @param schema - model-facing tool name, description, and object input schema.
 * @returns the MCP tool definition.
 * @throws TypeError when the registered parameters are not a valid MCP input schema.
 */
function toMcpTool(schema: ToolSchema): Tool {
  const parsed = specTypeSchemas.Tool['~standard'].validate({
    name: schema.name,
    description: schema.description,
    inputSchema: schema.parameters,
  })
  if (parsed.issues !== undefined) {
    throw new TypeError(
      `tool "${schema.name}" has no valid MCP input schema: ${parsed.issues.map(issue => issue.message).join('; ')}`,
    )
  }
  return parsed.value
}
