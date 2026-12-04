/**
 * Deferred tool exposure for one grant. A grant with a `direct` predicate
 * lists only its direct tools plus two gateway tools: `find_tools`, whose
 * description carries a names-only catalog of the deferred tools and which
 * searches and describes them, and `call_tool`, which names one tool and its
 * arguments. This module owns the gateway definitions, the catalog text, the
 * `find_tools` operation, and the `call_tool` input parsing; `server.ts` runs
 * the named tool through the same path as a direct call.
 *
 * @module
 */

import type { ToolSchema } from '@deepseek-ai/dsh-llm'

/** Gateway tool that searches and describes deferred tools. */
export const FIND_TOOLS_NAME = 'find_tools'

/** Gateway tool that runs one named tool with its arguments. */
export const CALL_TOOL_NAME = 'call_tool'

/** Every gateway tool name; a grant with deferred tools reserves these names. */
const GATEWAY_TOOL_NAMES: ReadonlySet<string> = new Set([FIND_TOOLS_NAME, CALL_TOOL_NAME])

/** One grant's allowed tool schemas, split by the grant's `direct` predicate. */
export interface ToolExposure {
  /** Allowed tools in registry order. */
  readonly allowed: readonly ToolSchema[]
  /** Allowed tools that `tools/list` does not advertise, in registry order. */
  readonly deferred: readonly ToolSchema[]
  /** The `tools/list` entries: direct tools, then the gateway tools when any tool is deferred. */
  readonly listed: readonly ToolSchema[]
}

/** Parsed `call_tool` arguments: the target tool and its own arguments. */
export interface GatewayCall {
  /** Registered name of the tool to run. */
  readonly name: string
  /** Arguments passed to that tool unchanged. */
  readonly arguments: Record<string, unknown>
}

/**
 * Whether a tool name is reserved by the gateway.
 * @param name - tool name from a `tools/call` request.
 * @returns whether the name is `find_tools` or `call_tool`.
 */
export function isGatewayTool(name: string): boolean {
  return GATEWAY_TOOL_NAMES.has(name)
}

/**
 * Split a grant's allowed schemas into listed and deferred tools.
 * @param allowed - the session's tool schemas the grant's `allow` accepted, in registry order.
 * @param direct - the grant's direct-listing predicate.
 * @returns the allowed, deferred, and listed schemas.
 * @throws Error when an allowed tool uses a gateway tool name, because the gateway would shadow it.
 */
export function splitExposure(allowed: readonly ToolSchema[], direct: (toolName: string) => boolean): ToolExposure {
  const collision = allowed.find(schema => isGatewayTool(schema.name))
  if (collision !== undefined) {
    throw new Error(`tool "${collision.name}" uses a name this MCP grant reserves for deferred tool access`)
  }
  const listed = allowed.filter(schema => direct(schema.name))
  const deferred = allowed.filter(schema => !direct(schema.name))
  return {
    allowed,
    deferred,
    listed: deferred.length === 0 ? listed : [...listed, ...gatewaySchemas(deferred)],
  }
}

/**
 * Build the two gateway tool definitions for a non-empty deferred set.
 * @param deferred - deferred tools whose names the `find_tools` catalog lists.
 * @returns the `find_tools` and `call_tool` schemas.
 */
function gatewaySchemas(deferred: readonly ToolSchema[]): ToolSchema[] {
  return [
    {
      name: FIND_TOOLS_NAME,
      description: [
        'Search and describe the tools this server provides but does not list.',
        'Pass `query` to match words against tool names and descriptions, or `names` to read full descriptions and input schemas.',
        `Run a found tool with ${CALL_TOOL_NAME}.`,
        `Unlisted tools:\n${deferredCatalog(deferred.map(schema => schema.name))}`,
      ].join(' '),
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Words to match against tool names and descriptions.' },
          names: { type: 'array', items: { type: 'string' }, description: 'Exact tool names to describe in full.' },
        },
        additionalProperties: false,
      },
    },
    {
      name: CALL_TOOL_NAME,
      description: `Run one tool this server provides but does not list. Read its input schema with ${FIND_TOOLS_NAME} first, then pass the tool name and its arguments.`,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Exact tool name.' },
          arguments: { type: 'object', description: 'Arguments that match the tool input schema.' },
        },
        required: ['name'],
        additionalProperties: false,
      },
    },
  ]
}

/**
 * Render a names-only catalog grouped by underscore prefix. A name with three
 * or more segments groups under its first two (`dv_timeline_*: clip_add`), a
 * two-segment name under its first, and a one-segment name under `other`.
 * @param names - deferred tool names in registry order.
 * @returns one line per group, in first-appearance order.
 */
export function deferredCatalog(names: readonly string[]): string {
  const groups = new Map<string, string[]>()
  for (const name of names) {
    const segments = name.split('_')
    const width = segments.length >= 3 ? 2 : segments.length - 1
    const group = width === 0 ? 'other' : `${segments.slice(0, width).join('_')}_*`
    const member = width === 0 ? name : segments.slice(width).join('_')
    const members = groups.get(group) ?? []
    members.push(member)
    groups.set(group, members)
  }
  return [...groups].map(([group, members]) => `${group}: ${members.join(', ')}`).join('\n')
}

/**
 * Run `find_tools`: describe named allowed tools and search deferred tools.
 * @param input - raw `find_tools` arguments from the MCP client.
 * @param exposure - the grant's current tool split.
 * @param limit - maximum number of search matches returned.
 * @returns the JSON result text, or an error message for invalid input.
 */
export function findTools(input: Record<string, unknown>, exposure: ToolExposure, limit: number): { text: string; isError: boolean } {
  const { query, names } = input
  if (query !== undefined && typeof query !== 'string') return failure('`query` must be a string')
  if (names !== undefined && !isStringArray(names)) return failure('`names` must be an array of strings')
  if (query === undefined && names === undefined) return failure('pass `query`, `names`, or both')
  const result: Record<string, unknown> = {}
  if (names !== undefined) Object.assign(result, describe(names, exposure.allowed))
  if (query !== undefined) {
    const words = query.toLowerCase().split(/[\s_]+/).filter(word => word.length > 0)
    if (words.length === 0) return failure('`query` contains no words')
    Object.assign(result, search(words, exposure.deferred, limit))
  }
  return { text: JSON.stringify(result), isError: false }
}

/**
 * Parse `call_tool` arguments.
 * @param input - raw `call_tool` arguments from the MCP client.
 * @returns the target call, or an error message for invalid input.
 */
export function parseGatewayCall(input: Record<string, unknown>): GatewayCall | { error: string } {
  const { name, arguments: given } = input
  const args = given === undefined ? {} : given
  if (typeof name !== 'string' || name.length === 0) return { error: '`name` must be a non-empty tool name' }
  if (typeof args !== 'object' || args === null || Array.isArray(args)) {
    return { error: `\`arguments\` for tool "${name}" must be an object` }
  }
  return { name, arguments: args as Record<string, unknown> }
}

/** Full descriptions and input schemas of the named allowed tools, plus the names that matched none. */
function describe(names: readonly string[], allowed: readonly ToolSchema[]): Record<string, unknown> {
  const byName = new Map(allowed.map(schema => [schema.name, schema]))
  const tools: Array<{ name: string; description: string; inputSchema: unknown }> = []
  const unknown: string[] = []
  for (const name of names) {
    const schema = byName.get(name)
    if (schema === undefined) unknown.push(name)
    else tools.push({ name, description: schema.description, inputSchema: schema.parameters })
  }
  return unknown.length === 0 ? { tools } : { tools, unknown }
}

/** Deferred tools ranked by how many query words their name or description contains. */
function search(words: readonly string[], deferred: readonly ToolSchema[], limit: number): Record<string, unknown> {
  const ranked = deferred
    .map(schema => ({ schema, score: matchCount(words, `${schema.name} ${schema.description}`.toLowerCase()) }))
    .filter(entry => entry.score > 0)
    .sort((left, right) => right.score - left.score)
  const matches = ranked.slice(0, limit).map(({ schema }) => ({ name: schema.name, summary: summary(schema.description) }))
  const omitted = ranked.length - matches.length
  return omitted > 0 ? { matches, omitted } : { matches }
}

/** Number of query words the lowercase haystack contains. */
function matchCount(words: readonly string[], haystack: string): number {
  return words.filter(word => haystack.includes(word)).length
}

/** First sentence of a description's first line. */
function summary(description: string): string {
  const text = description.trimStart()
  const newline = text.indexOf('\n')
  const line = newline === -1 ? text : text.slice(0, newline)
  const end = line.search(/\.(\s|$)/)
  return end === -1 ? line : line.slice(0, end + 1)
}

/** Whether a value is an array whose every entry is a string. */
function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(entry => typeof entry === 'string')
}

/** A `find_tools` input error. */
function failure(text: string): { text: string; isError: boolean } {
  return { text, isError: true }
}
