/**
 * MCP tool exposure for operator grants: the tool filter every grant applies,
 * the resolution of the `toolExposure` and `directTools` config fields, and the
 * projection of a harness tool call onto the Session's `tool/call` record.
 *
 * @module @deepseek-ai/dsh-operator-external/exposure
 */

import { CALL_TOOL_NAME } from '@deepseek-ai/dsh-mcp-host'
import type { McpExposure } from './types.ts'

/** How a grant lists the allowed tools: all with full definitions, or `directTools` plus the host's gateway tools. */
export type McpToolExposure = 'all' | 'deferred'

/** The `tool/call` name and input recorded for one harness tool call. */
export interface LoggedToolCall {
  /** Recorded tool name: the deployment tool's own name when the call reached the grant, otherwise the harness name. */
  readonly name: string
  /** Recorded input: the deployment tool's own arguments when `call_tool` wrapped them, otherwise the harness input. */
  readonly input: unknown
}

/**
 * Whether a grant allows a tool: DreamVerse `dv_*` tools plus the skill
 * loader, so the harness can read a model's prompt skill before it renders.
 * @param name - registered tool name.
 * @returns whether operator grants expose the tool.
 */
export function isExposedTool(name: string): boolean {
  return name.startsWith('dv_') || name === 'skill'
}

/**
 * Resolve the grant exposure from the plugin config.
 * @param toolExposure - `all` lists every allowed tool; `deferred` lists `directTools` and defers the rest.
 * @param directTools - allowed tool names listed directly under `deferred` exposure; ignored under `all`.
 * @returns the allow filter and, under `deferred` exposure, the direct-listing predicate.
 * @throws Error when a `directTools` entry names a tool the grant filter rejects.
 */
export function resolveMcpExposure(toolExposure: McpToolExposure, directTools: readonly string[]): McpExposure {
  if (toolExposure === 'all') return { allow: isExposedTool }
  const rejected = directTools.filter(name => !isExposedTool(name))
  if (rejected.length > 0) {
    throw new Error(
      `operator-external: directTools ${rejected.map(name => `"${name}"`).join(', ')} are not exposed to external harnesses; `
      + 'list only `dv_*` tools or `skill`',
    )
  }
  const direct = new Set(directTools)
  return { allow: isExposedTool, direct: name => direct.has(name) }
}

/**
 * Project one harness tool call onto the recorded `tool/call` name and input.
 * A call that reached the grant records the deployment tool's own name; a
 * `call_tool` gateway call records the tool it names and that tool's own
 * arguments, so the recorded call matches the deployment tool that ran.
 * @param event - the harness tool name, raw input, and the grant tool name when the call targeted the grant.
 * @returns the recorded name and input.
 */
export function loggedToolCall(event: { readonly name: string; readonly input: unknown; readonly mcpTool?: string }): LoggedToolCall {
  if (event.mcpTool === undefined) return { name: event.name, input: event.input }
  if (event.mcpTool === CALL_TOOL_NAME) {
    const input = event.input
    if (typeof input === 'object' && input !== null && 'name' in input && typeof input.name === 'string') {
      const args = 'arguments' in input ? input.arguments : undefined
      return { name: input.name, input: args ?? {} }
    }
  }
  return { name: event.mcpTool, input: event.input }
}
