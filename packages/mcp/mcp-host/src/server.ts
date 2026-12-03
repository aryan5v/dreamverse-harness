/**
 * Per-request MCP server construction: a fresh `McpServer` exposes the grant's
 * filtered `tools/list` and `tools/call` surface against one live session.
 * `tools/call` runs the harness registry's full pipeline and converts the
 * settled result into the MCP result vocabulary.
 *
 * @module
 */

import { INVALID_REQUEST, METHOD_NOT_FOUND, McpServer, ProtocolError, specTypeSchemas } from '@modelcontextprotocol/server'
import type { Tool } from '@modelcontextprotocol/server'
import type { Context } from '@deepseek-ai/cordis'
import { ToolCallId, type ToolSchema } from '@deepseek-ai/dsh-llm'
// Side-effect type imports: declare `ctx.agents`, `ctx.tools`, and the
// optional `attachments` service on Context.
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-attachment'
import type {} from '@deepseek-ai/dsh-tools'
import { toCallToolResult } from './convert.ts'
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
 * @returns the per-request MCP server.
 */
export function createAccessServer(ctx: Context, access: McpHostAccess | undefined): McpServer {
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
    const agent = ctx.agents.get(access.sessionId)
    if (agent === undefined) throw new ProtocolError(INVALID_REQUEST, NO_AGENT_MESSAGE)
    return { tools: ctx.tools.schemas(agent).filter(schema => access.allow(schema.name)).map(toMcpTool) }
  })

  server.setRequestHandler('tools/call', async (request, serverCtx) => {
    const { name } = request.params
    const agent = ctx.agents.get(access.sessionId)
    if (agent === undefined) throw new ProtocolError(INVALID_REQUEST, NO_AGENT_MESSAGE)
    if (!access.allow(name) || ctx.tools.get(name, agent) === undefined) {
      throw new ProtocolError(METHOD_NOT_FOUND, `tool "${name}" is not available in this session`)
    }
    const result = await ctx.tools.execute({
      callId: ToolCallId(`mcp-${String(serverCtx.mcpReq.id)}`),
      name,
      arguments: request.params.arguments ?? {},
      agent,
      signal: serverCtx.mcpReq.signal,
    })
    return server.projectCallToolResult(
      await toCallToolResult(result, ctx.get('attachments'), serverCtx.mcpReq.signal),
      undefined,
    )
  })

  return mcp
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
