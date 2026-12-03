/**
 * Harness operations for DreamVerse. This plugin registers five tools on `ctx.tools` so whichever agent runs a
 * conversation — the DeepSeek Harness loop or an external harness through MCP — can diagnose and repair the harness
 * itself: `dv_ops_status` and `dv_ops_recent_errors` read health and failure history, `dv_ops_switch_model` changes the
 * default operator model, and `dv_ops_config_get` / `dv_ops_config_set` read and change one plugin's settings. The two
 * mutating tools pass through a `tools/pre-execute` gate that asks the user for approval. The plugin also registers
 * the `harness-operations` skill that tells the agent when to use them.
 *
 * Every read is bounded and no credential value is ever returned: settings reads always request redacted secrets.
 *
 * @module @dv/harness-ops
 */
import { closeSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-credentials'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-skill'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { PreToolDecision, ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type {} from '@dv/hardware'
import type {} from '@dv/models'
import type {} from '@dv/project'
import z from '@deepseek-ai/schemastery'
import { RecentErrors } from './errors.ts'
import { configView, descriptorOf, type SettingsSeam } from './settings.ts'
import { buildLlmRouteReports, buildStatusReport, type StatusDeps } from './status.ts'
import type { HostLogReport, RecentErrorsReport } from './types.ts'

export type * from './types.ts'

/** `dvHarnessOps` plugin configuration. */
export interface Config {
  /**
   * The profile entry ids that `dv_ops_config_get` and `dv_ops_config_set` may address. Any other id is refused, so
   * the tools can never rewrite an unrelated plugin's configuration.
   */
  allowedPlugins: string[]
  /**
   * Path of a host log file whose tail `dv_ops_recent_errors` reports, or an empty string to read no log. The host
   * exposes no in-memory log buffer, so this is the only source of host log lines.
   */
  hostLogPath: string
}

/** The plugin ids that the config tools may address unless a deployment overrides the allow-list. */
export const DEFAULT_ALLOWED_PLUGINS: readonly string[] = ['llm-pi-ai', 'dv-reactor', 'dv-openrouter', 'dv-fastvideo', 'dv-models']

/** Loader validation for the plugin's configuration. */
export const Config = z.object({
  allowedPlugins: z.array(z.string()).default([...DEFAULT_ALLOWED_PLUGINS]),
  hostLogPath: z.string().default(''),
})

export const name = 'dv-harness-ops'
export const inject = ['tools']

/** The most failures `dv_ops_recent_errors` returns in one call. */
const MAX_ERROR_LIMIT = 100

/** The failures `dv_ops_recent_errors` returns when the caller names no limit. */
const DEFAULT_ERROR_LIMIT = 20

/** The most bytes of the configured host log that `dv_ops_recent_errors` reads from the end. */
const MAX_LOG_BYTES = 64 * 1024

/** The most host log lines that `dv_ops_recent_errors` returns. */
const MAX_LOG_LINES = 40

/** The tools that change host state and therefore ask the user before they run. */
const APPROVAL_REQUIRED = new Map<string, string>([
  ['dv_ops_switch_model', 'Approval to change the default operator model for new conversations.'],
  ['dv_ops_config_set', 'Approval to change plugin settings on the host.'],
])

/** Render an arbitrary tool value as the JSON text the agent reads. */
const JSON_TOOL_OUTPUT = {
  schema: { type: 'json' },
  render: (_args: unknown, value: JsonValue): ContentBlock[] => [{ type: 'text', text: JSON.stringify(value, null, 1) }],
} as const

/** The agent-only skill that tells the model when to reach for these tools. */
const HARNESS_OPERATIONS_SKILL = {
  name: 'harness-operations',
  description: 'How to diagnose and repair the running DreamVerse harness: read health and failure history first, '
    + 'explain the result, then change the operator model or a plugin setting under approval.',
  whenToUse: 'Use when a provider or model fails, a render errors, the user asks about setup or configuration, or the '
    + 'harness itself must be repaired.',
  source: 'runtime' as const,
  invocation: { modelInvocable: true, userInvocable: false },
  content: readFileSync(new URL('../skills/harness-operations.md', import.meta.url), 'utf8'),
}

/**
 * Read one host log file's tail from the end, bounded by bytes.
 * @param path - the configured host log path.
 * @param maxBytes - the most bytes to read.
 * @returns the non-empty lines, oldest first; an unreadable file reports no lines.
 */
function tailLines(path: string, maxBytes: number): string[] {
  try { return readTail(path, maxBytes) } catch (_unreadable) { return [] }
}

/** Read the last `maxBytes` of one file and split it into lines. */
function readTail(path: string, maxBytes: number): string[] {
  const descriptor = openSync(path, 'r')
  try {
    const { size } = fstatSync(descriptor)
    const start = Math.max(0, size - maxBytes)
    const length = size - start
    const buffer = Buffer.alloc(length)
    readSync(descriptor, buffer, 0, length, start)
    return buffer.toString('utf8').split('\n').filter(line => line.length > 0)
  } finally {
    closeSync(descriptor)
  }
}

/**
 * Read the configured host log tail.
 * @param path - the configured path; an empty string reads nothing.
 * @returns the bounded tail, or null when no log is configured or readable.
 */
function hostLogTail(path: string): HostLogReport | null {
  if (path === '') return null
  const lines = tailLines(path, MAX_LOG_BYTES)
  return lines.length === 0 ? null : { path, lines: lines.slice(-MAX_LOG_LINES) }
}

/** Refuse a plugin id outside the configured allow-list before any settings read or write. */
function assertAllowed(config: Config, plugin: string): void {
  if (config.allowedPlugins.includes(plugin)) return
  throw new Error(`Plugin "${plugin}" is not in the harness-ops allow-list `
    + `(${config.allowedPlugins.length === 0 ? 'empty' : config.allowedPlugins.join(', ')}). `
    + 'Only allow-listed plugins can be read or changed.')
}

/** Resolve the optional services that `dv_ops_status` reports on. */
function statusDeps(ctx: Context): StatusDeps {
  const llm = ctx.get('llm')
  const credentials = ctx.get('credentials')
  const settings = ctx.get('settings')
  const agentDefaultModel = ctx.get('agentDefaultModel')
  const dvModels = ctx.get('dvModels')
  const dvHardware = ctx.get('dvHardware')
  const dvProject = ctx.get('dvProject')
  return {
    ...llm === undefined ? {} : { llm },
    ...credentials === undefined ? {} : { credentials },
    ...settings === undefined ? {} : { settings },
    ...agentDefaultModel === undefined ? {} : { agentDefaultModel },
    ...dvModels === undefined ? {} : { dvModels },
    ...dvHardware === undefined ? {} : { dvHardware },
    ...dvProject === undefined ? {} : { dvProject },
  }
}

/** Resolve the settings service or report how to mount it. */
function requireSettings(ctx: Context): SettingsSeam {
  const settings = ctx.get('settings')
  if (settings === undefined) {
    throw new Error('The settings service is not mounted; mount @deepseek-ai/dsh-settings and '
      + '@deepseek-ai/dsh-config-editor in the profile composition.')
  }
  return settings
}

/** The `dv_ops_status` tool. */
function defineStatusTool(ctx: Context): ToolDefinition {
  return defineTool({
    name: 'dv_ops_status',
    description: 'Report the harness health in one JSON object: every configured LLM route and whether it can serve a request, '
      + 'the default operator model, the registered generation providers, the hardware workers when they are configured, and '
      + 'process facts including the free disk of the projects folder. Read-only: it changes nothing. Call it before diagnosing '
      + 'a failure and before dv_ops_switch_model.',
    parameters: {},
    output: JSON_TOOL_OUTPUT,
    isConcurrencySafe: () => true,
    execute: async (_args, exec) => {
      exec.signal.throwIfAborted()
      return await buildStatusReport(statusDeps(ctx), Date.now())
    },
  })
}

/** The `dv_ops_recent_errors` tool. */
function defineRecentErrorsTool(errors: RecentErrors, config: Config): ToolDefinition {
  return defineTool({
    name: 'dv_ops_recent_errors',
    description: 'Report the most recent failed turns and failed tool calls of this conversation, and the tail of the host log '
      + 'when one is configured. Read-only and bounded. Call it with dv_ops_status to diagnose a failed render, a rejected '
      + 'provider, or an unexpected error, then explain the failures and fix the cause with an approved tool.',
    parameters: {
      session_id: { type: 'string', description: 'The conversation to report; default: this conversation.' },
      limit: { type: 'integer', description: `The most failures to return, 1 to ${MAX_ERROR_LIMIT}. Default ${DEFAULT_ERROR_LIMIT}.` },
    },
    output: JSON_TOOL_OUTPUT,
    isConcurrencySafe: () => true,
    execute: (args, exec) => {
      exec.signal.throwIfAborted()
      const limit = args.limit ?? DEFAULT_ERROR_LIMIT
      if (limit < 1 || limit > MAX_ERROR_LIMIT) {
        throw new Error(`limit must be a whole number between 1 and ${MAX_ERROR_LIMIT}.`)
      }
      const session = args.session_id ?? exec.agent?.session.id
      const recent = session === undefined ? { errors: [], total: 0 } : errors.read(session, limit)
      const report: RecentErrorsReport = {
        session: session ?? null,
        total: recent.total,
        errors: recent.errors,
        hostLog: hostLogTail(config.hostLogPath),
      }
      return Promise.resolve(report)
    },
  })
}

/** The `dv_ops_switch_model` tool. */
function defineSwitchModelTool(ctx: Context): ToolDefinition {
  return defineTool({
    name: 'dv_ops_switch_model',
    description: 'Change the default operator model for new conversations to a configured, usable LLM route. Validates that '
      + 'an adapter serves the route and that the credential its profile names is stored. Requires user approval. Read '
      + 'dv_ops_status first; a switch does not change the model of a conversation already running.',
    parameters: {
      provider: { type: 'string', required: true, description: 'The provider from dv_ops_status, such as deepseek-official.' },
      model: { type: 'string', required: true, description: 'The model on that provider to make the operator default.' },
      reasoning_effort: { type: 'string', description: 'The adapter reasoning effort, when the model declares efforts.' },
    },
    output: JSON_TOOL_OUTPUT,
    execute: async (args, exec) => {
      exec.signal.throwIfAborted()
      const llm = ctx.get('llm')
      if (llm === undefined) {
        throw new Error('The llm service is not mounted, so no model route exists; mount an LLM adapter in the profile.')
      }
      const settings = ctx.get('settings')
      const credentials = ctx.get('credentials')
      const routes = await buildLlmRouteReports({
        llm,
        ...settings === undefined ? {} : { settings },
        ...credentials === undefined ? {} : { credentials },
      })
      const route = routes.find(candidate => candidate.provider === args.provider)
      if (route === undefined) {
        throw new Error(`No LLM route "${args.provider}" is configured; call dv_ops_status for the routes.`)
      }
      if (!route.active) {
        throw new Error(`The LLM route "${args.provider}" is declared but no adapter serves it; call dv_ops_status.`)
      }
      if (!route.usable) {
        throw new Error(`The LLM route "${args.provider}" is not usable; call dv_ops_status for its credential reference and error.`)
      }
      const agentDefaultModel = ctx.get('agentDefaultModel')
      if (agentDefaultModel === undefined) {
        throw new Error('The agent-default-model service is not mounted, so the default operator model cannot change.')
      }
      const previous = agentDefaultModel.currentSelection()
      await agentDefaultModel.saveSelection({
        provider: args.provider,
        model: args.model,
        ...args.reasoning_effort === undefined ? {} : { reasoningEffort: ReasoningEffortId(args.reasoning_effort) },
      })
      const current = agentDefaultModel.currentSelection()
      return {
        provider: current.provider,
        model: current.model,
        reasoningEffort: current.reasoningEffort ?? null,
        previous: { provider: previous.provider, model: previous.model },
        route: { usable: route.usable, credentialRef: route.credentialRef },
      }
    },
  })
}

/** The `dv_ops_config_get` tool. */
function defineConfigGetTool(ctx: Context, config: Config): ToolDefinition {
  return defineTool({
    name: 'dv_ops_config_get',
    description: 'Read one plugin\'s settings as a redacted JSON view: credential values are never returned. The plugin '
      + 'must be in the harness-ops allow-list. Read-only. Use it to explain a deployment\'s configuration before changing '
      + 'it with dv_ops_config_set.',
    parameters: {
      plugin: { type: 'string', required: true, description: 'The profile entry id, or plugin id, to read, such as llm-pi-ai.' },
    },
    output: JSON_TOOL_OUTPUT,
    isConcurrencySafe: () => true,
    execute: (args, exec) => {
      exec.signal.throwIfAborted()
      assertAllowed(config, args.plugin)
      const settings = requireSettings(ctx)
      const descriptor = descriptorOf(settings, args.plugin)
      if (descriptor === undefined) {
        throw new Error(`No configurable plugin "${args.plugin}" is registered; call dv_ops_status for the mounted plugins.`)
      }
      return Promise.resolve(configView(descriptor))
    },
  })
}

/** The `dv_ops_config_set` tool. */
function defineConfigSetTool(ctx: Context, config: Config): ToolDefinition {
  return defineTool({
    name: 'dv_ops_config_set',
    description: 'Change one plugin\'s settings with path-addressed edits, without restating redacted secrets. The plugin '
      + 'must be in the harness-ops allow-list. Requires user approval. Read dv_ops_config_get first for the current value '
      + 'and revision, then set or unset exactly the paths you mean; the answer is the redacted settings after the write.',
    parameters: {
      plugin: { type: 'string', required: true, description: 'The profile entry id, or plugin id, to change.' },
      ops: {
        type: 'array',
        required: true,
        description: 'The edits to apply, in order.',
        items: {
          oneOf: [
            {
              type: 'object',
              additionalProperties: false,
              properties: {
                op: { type: 'string', const: 'set', required: true, description: 'Set the value at the path.' },
                path: { type: 'array', required: true, items: { type: 'string' }, description: 'The field path from the settings root.' },
                value: { type: 'json', required: true, description: 'The JSON value to write.' },
              },
            },
            {
              type: 'object',
              additionalProperties: false,
              properties: {
                op: { type: 'string', const: 'unset', required: true, description: 'Remove the value at the path, restoring the base layer.' },
                path: { type: 'array', required: true, items: { type: 'string' }, description: 'The field path from the settings root.' },
              },
            },
          ],
        },
      },
      expected_revision: { type: 'integer', description: 'The revision from dv_ops_config_get; omit to write unconditionally.' },
    },
    output: JSON_TOOL_OUTPUT,
    execute: async (args, exec) => {
      exec.signal.throwIfAborted()
      assertAllowed(config, args.plugin)
      const settings = requireSettings(ctx)
      if (descriptorOf(settings, args.plugin) === undefined) {
        throw new Error(`No configurable plugin "${args.plugin}" is registered; call dv_ops_status for the mounted plugins.`)
      }
      const ops = args.ops.map(op => op.op === 'set'
        ? { op: 'set' as const, path: op.path, value: op.value }
        : { op: 'unset' as const, path: op.path })
      await settings.mutate(args.plugin, ops, args.expected_revision)
      const after = descriptorOf(settings, args.plugin)
      if (after === undefined) {
        throw new Error(`Plugin "${args.plugin}" is no longer configurable after the write.`)
      }
      return { ...configView(after), applied: true }
    },
  })
}

/**
 * Register the harness-operations tools, the approval gate of the mutating tools, the recent-error observer, and the
 * `harness-operations` skill.
 * @param ctx - the plugin context; `tools` is a declared injection, every other service is read optionally.
 * @param config - the validated allow-list and host log path.
 */
export function apply(ctx: Context, config: Config): void {
  const errors = new RecentErrors()
  ctx.on('session/event', (session, event) => { errors.record(session.id, event) })
  ctx.on('session/disposed', (session) => { errors.forget(session.id) })
  ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    const reason = APPROVAL_REQUIRED.get(exec.name)
    return reason === undefined ? await next() : { kind: 'ask', reason }
  })
  ctx.inject(['tools'], (child) => {
    for (const [label, tool] of [
      ['dv_ops_status', () => defineStatusTool(ctx)],
      ['dv_ops_recent_errors', () => defineRecentErrorsTool(errors, config)],
      ['dv_ops_switch_model', () => defineSwitchModelTool(ctx)],
      ['dv_ops_config_get', () => defineConfigGetTool(ctx, config)],
      ['dv_ops_config_set', () => defineConfigSetTool(ctx, config)],
    ] as const) {
      child.effect(() => child.tools.register(tool()), `dvHarnessOps ${label}`)
    }
  })
  ctx.inject(['skills'], (child) => {
    child.effect(() => child.skills.register(HARNESS_OPERATIONS_SKILL), `dvHarnessOps ${HARNESS_OPERATIONS_SKILL.name}`)
  })
}
