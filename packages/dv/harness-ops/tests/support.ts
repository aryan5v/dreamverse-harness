/** Fake services and a direct Cordis composition for the harness-operations tools. */
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId, createMessage } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as DvHarnessOps from '../src/index.ts'

/** The services a test may mount. */
export type Mount = 'llm' | 'credentials' | 'settings' | 'agentDefaultModel' | 'dvModels' | 'dvHardware' | 'dvProject'

/** Every mount, for the default composition. */
export const ALL_MOUNTS: readonly Mount[] = ['llm', 'credentials', 'settings', 'agentDefaultModel', 'dvModels', 'dvHardware', 'dvProject']

/** The plugin configuration a test starts from. */
export const DEFAULT_CONFIG: DvHarnessOps.Config = {
  allowedPlugins: [...DvHarnessOps.DEFAULT_ALLOWED_PLUGINS],
  hostLogPath: '',
}

/**
 * Build a plugin configuration from the defaults with named overrides.
 * @param overrides - the fields to replace.
 * @returns a complete configuration object.
 */
export function configWith(overrides: { allowedPlugins?: string[]; hostLogPath?: string }): DvHarnessOps.Config {
  return {
    allowedPlugins: overrides.allowedPlugins ?? [...DvHarnessOps.DEFAULT_ALLOWED_PLUGINS],
    hostLogPath: overrides.hostLogPath ?? '',
  }
}

/** A fake `ctx.llm` directory. */
export interface FakeLlm {
  providers: Array<{ id: string; name: string }>
  directory: Array<{
    provider: string
    displayName: string
    settingsNs: string
    settingsPath: string[]
    declared?: boolean
    error?: string
  }>
}

/** A fake `ctx.credentials`. */
export interface FakeCredentials {
  configured: Set<string>
}

/** A fake `ctx.settings`. */
export interface FakeSettings {
  descriptors: Array<{
    ns: string
    value: unknown
    schema: unknown
    revision: number
    autoGenerate: boolean
    secrets?: Array<{ path: string[]; set: boolean }>
  }>
  writes: Array<{ ns: string; ops: unknown[]; expectedRevision: number | undefined }>
  dropAfterWrite: boolean
}

/** A fake `ctx.agentDefaultModel`. */
export interface FakeDefaultModel {
  selection: { provider: string; model: string; reasoningEffort?: string }
  saved: Array<{ provider: string; model: string; reasoningEffort?: string }>
}

/** A fake `ctx.dvModels`. */
export interface FakeModels {
  entries: Array<{ modality: string; task: string; provider: string; model: string }>
}

/** A fake `ctx.dvHardware`. */
export interface FakeHardware {
  workers: Array<{
    id: string
    label: string
    provider: string
    transport: string
    enabled: boolean
    status: string
    reachable: boolean
    busy: boolean
    loadedModel: string | null
    loadingModel: string | null
  }>
}

/** A fake `ctx.dvProject`. */
export interface FakeProject {
  projects: Array<{ path: string }>
}

/** A booted composition and its fakes. */
export interface Harness {
  ctx: Context
  llm: FakeLlm
  credentials: FakeCredentials
  settings: FakeSettings
  defaultModel: FakeDefaultModel
  models: FakeModels
  hardware: FakeHardware
  project: FakeProject
  stop: () => Promise<void>
}

/**
 * Boot the tool registry, the skill registry, the requested fake services, and the plugin.
 * @param options - which services to mount and the plugin configuration.
 * @returns the booted harness.
 */
export async function boot(options: { mount?: readonly Mount[]; config?: DvHarnessOps.Config } = {}): Promise<Harness> {
  const ctx = new Context()
  const llm: FakeLlm = { providers: [], directory: [] }
  const credentials: FakeCredentials = { configured: new Set() }
  const settings: FakeSettings = { descriptors: [], writes: [], dropAfterWrite: false }
  const defaultModel: FakeDefaultModel = { selection: { provider: 'deepseek-official', model: 'deepseek-chat' }, saved: [] }
  const models: FakeModels = { entries: [] }
  const hardware: FakeHardware = { workers: [] }
  const project: FakeProject = { projects: [] }
  const values: Record<Mount, object> = {
    llm: {
      listProviders: () => llm.providers,
      listConfigurableProviders: () => llm.directory,
    },
    credentials: { describe: (ref: string) => Promise.resolve({ configured: credentials.configured.has(ref), writable: true }) },
    settings: {
      describe: () => settings.descriptors,
      mutate: (ns: string, ops: readonly unknown[], expectedRevision?: number) => {
        settings.writes.push({ ns, ops: [...ops], expectedRevision })
        settings.descriptors = settings.dropAfterWrite
          ? settings.descriptors.filter(descriptor => descriptor.ns !== ns)
          : settings.descriptors.map(descriptor => descriptor.ns === ns ? { ...descriptor, revision: descriptor.revision + 1 } : descriptor)
        return Promise.resolve()
      },
    },
    agentDefaultModel: {
      currentSelection: () => defaultModel.selection,
      saveSelection: (next: { provider: string; model: string; reasoningEffort?: string }) => {
        defaultModel.saved.push(next)
        defaultModel.selection = {
          provider: next.provider, model: next.model,
          ...next.reasoningEffort === undefined ? {} : { reasoningEffort: next.reasoningEffort },
        }
        return Promise.resolve()
      },
    },
    dvModels: { list: () => models.entries },
    dvHardware: { list: () => hardware.workers },
    dvProject: { listProjects: () => project.projects },
  }
  try {
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(SkillRegistry)
    for (const name of options.mount ?? ALL_MOUNTS) ctx.provide(name, values[name] as never)
    await ctx.plugin(DvHarnessOps, options.config ?? DEFAULT_CONFIG)
  } catch (error) {
    await ctx.fiber.dispose()
    throw error
  }
  return {
    ctx, llm, credentials, settings, defaultModel, models, hardware, project,
    stop: async () => { await ctx.fiber.dispose() },
  }
}

/** A bare agent stand-in, enough for the approval gate. */
export const AGENT = { id: 'agent-1' }

/** Let the approval gate return `allowed-once`. */
export function allowApproval(harness: Harness): void {
  harness.ctx.provide('approval', { request: () => Promise.resolve('allowed-once') } as never)
}

/** Execute one tool through the real registry. */
export async function call(
  harness: Harness,
  name: string,
  args: Record<string, unknown> = {},
  agent?: unknown,
) {
  const tools = harness.ctx.get('tools')
  if (tools === undefined) throw new Error('the tool registry is not mounted')
  return await tools.execute({
    callId: ToolCallId(name),
    name,
    arguments: args,
    signal: new AbortController().signal,
    ...agent === undefined ? {} : { agent: agent as never },
  })
}

/** One failed `turn/end` event. */
export function turnEndError(seq: number, code: string, message: string): SessionEvent {
  return {
    type: 'turn/end', seq: SessionSeq(seq), time: seq,
    data: { turn: 3, reason: { kind: 'error', error: { code, message } } },
  }
}

/** One `tool/call` event naming a later failure. */
export function toolCall(seq: number, callId: string, name: string): SessionEvent {
  return {
    type: 'tool/call', seq: SessionSeq(seq), time: seq,
    data: { turn: 1, step: 1, callId: ToolCallId(callId), name, arguments: '{}' },
  }
}

/** One `tool/result` event; `error` makes it a failure. */
export function toolResult(seq: number, callId: string, error?: { name: string; code: string; reason?: string }): SessionEvent {
  const message = createMessage({
    role: 'tool',
    content: [{ type: 'text', text: 'result' }],
    source: { kind: 'tool', callId: ToolCallId(callId) },
    toolCallId: ToolCallId(callId),
    ...error === undefined ? {} : { isError: true },
  })
  return {
    type: 'tool/result', seq: SessionSeq(seq), time: seq,
    data: { turn: 1, step: 2, message, ...error === undefined ? {} : { error } },
    surfaceOp: 'append',
  }
}

/** A settings descriptor at revision 1 with one secret. */
export function descriptor(ns: string, value: unknown, secrets?: Array<{ path: string[]; set: boolean }>) {
  return { ns, value, schema: { type: 'object' }, revision: 1, autoGenerate: false, ...secrets === undefined ? {} : { secrets } }
}
