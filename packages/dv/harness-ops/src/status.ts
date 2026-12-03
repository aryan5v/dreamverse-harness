/**
 * The health report behind `dv_ops_status`, and the route join that `dv_ops_switch_model` validates against. The join
 * mirrors the Models page: the configurable-provider directory and the live adapter routes from `ctx.llm`, the profile
 * value from `ctx.settings`, and the credential state from `ctx.credentials`. A route is usable when an adapter serves
 * it and the credential reference its profile names is stored; a profile that names no reference authenticates through
 * the provider's own path and owes no key.
 *
 * @module @dv/harness-ops
 */
import { statfsSync } from 'node:fs'
import { dirname } from 'node:path'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type { CredentialRef } from '@deepseek-ai/dsh-credentials'
import type { WorkerView } from '@dv/hardware'
import type {
  GenerationProviderReport,
  LlmRouteReport,
  ProcessFacts,
  StatusReport,
} from './types.ts'

/** One declared configurable provider, as `ctx.llm.listConfigurableProviders()` returns it. */
export interface LlmDirectoryEntry {
  provider: string
  displayName: string
  settingsNs: string
  settingsPath: readonly string[]
  declared?: boolean
  error?: string
}

/** The LLM directory and live-route reads that the route join needs. */
export interface StatusLlm {
  listProviders(): readonly { id: string; name: string }[]
  listConfigurableProviders(): readonly LlmDirectoryEntry[]
}

/** The credential seam, read without exposing a value. */
export interface StatusCredentials {
  describe(ref: CredentialRef): Promise<{ configured: boolean }>
}

/** One plugin's settings value, as `ctx.settings.describe()` returns it. */
export interface StatusSettingsDescriptor {
  ns: string
  value: unknown
  revision: number
}

/** The settings seam. */
export interface StatusSettings {
  describe(options?: { redactSecrets?: boolean }): readonly StatusSettingsDescriptor[]
}

/** The default-operator-model seam. */
export interface StatusAgentDefaultModel {
  currentSelection(): { provider: string; model: string; reasoningEffort?: string }
}

/** One registered model entry. */
export interface StatusModelEntry {
  modality: string
  task: string
  provider: string
  model: string
}

/** The model-catalog seam. */
export interface StatusDvModels {
  list(): readonly StatusModelEntry[]
}

/** The hardware seam. */
export interface StatusDvHardware {
  list(): readonly WorkerView[]
}

/** The project seam, read only to locate the projects folder. */
export interface StatusDvProject {
  listProjects(): readonly { path: string }[]
}

/** The services `dv_ops_status` reads; an absent field means the owning plugin is not mounted. */
export interface StatusDeps {
  llm?: StatusLlm
  credentials?: StatusCredentials
  settings?: StatusSettings
  agentDefaultModel?: StatusAgentDefaultModel
  dvModels?: StatusDvModels
  dvHardware?: StatusDvHardware
  dvProject?: StatusDvProject
}

/**
 * Read one profile's `apiKeyEnv` from the settings descriptors.
 * @param descriptors - every redacted settings descriptor.
 * @param ns - the profile entry id the route declares.
 * @param path - the path from the namespace value to the route's profile.
 * @returns the reference name, or undefined when the path names no non-empty string `apiKeyEnv`.
 */
function apiKeyEnvAt(
  descriptors: readonly StatusSettingsDescriptor[],
  ns: string,
  path: readonly string[],
): string | undefined {
  if (ns === '' || path.length === 0) return undefined
  const descriptor = descriptors.find(candidate => candidate.ns === ns)
  if (descriptor === undefined) return undefined
  let node: unknown = descriptor.value
  for (const key of path) {
    if (typeof node !== 'object' || node === null) return undefined
    node = (node as Record<string, unknown>)[key]
  }
  if (typeof node !== 'object' || node === null) return undefined
  const ref = (node as { apiKeyEnv?: unknown }).apiKeyEnv
  return typeof ref === 'string' && ref.length > 0 ? ref : undefined
}

/**
 * Join the configurable-provider directory with the live adapter routes and resolve each route's credential state.
 * @param deps - the mounted llm, settings and credentials seams.
 * @returns one report per declared route, then one per live route that has no declaration.
 */
export async function buildLlmRouteReports(deps: StatusDeps): Promise<LlmRouteReport[]> {
  const llm = deps.llm
  if (llm === undefined) return []
  const registered = llm.listProviders()
  const directory = llm.listConfigurableProviders()
  const active = new Set(registered.map(provider => provider.id))
  const declared = new Set(directory.map(entry => entry.provider))
  const rows = [
    ...directory.map(entry => ({
      provider: entry.provider,
      displayName: entry.displayName,
      settingsNs: entry.settingsNs,
      settingsPath: entry.settingsPath,
      declared: entry.declared === true,
      error: entry.error ?? null,
    })),
    ...registered.filter(provider => !declared.has(provider.id)).map(provider => ({
      provider: provider.id,
      displayName: provider.name,
      settingsNs: '',
      settingsPath: [] as readonly string[],
      declared: false,
      error: null,
    })),
  ]
  const descriptors = deps.settings?.describe({ redactSecrets: true }) ?? []
  const refs = new Map<string, string>()
  for (const row of rows) {
    const ref = apiKeyEnvAt(descriptors, row.settingsNs, row.settingsPath)
    if (ref !== undefined) refs.set(row.provider, ref)
  }
  const configured = new Map<string, boolean>()
  for (const ref of new Set(refs.values())) {
    const info = await deps.credentials?.describe(credentialRef(ref))
    if (info !== undefined) configured.set(ref, info.configured)
  }
  return rows.map((row) => {
    const ref = refs.get(row.provider)
    const credentialConfigured = ref === undefined ? null : configured.get(ref) ?? null
    return {
      provider: row.provider,
      displayName: row.displayName,
      active: active.has(row.provider),
      declared: row.declared,
      credentialRef: ref ?? null,
      credentialConfigured,
      usable: active.has(row.provider) && (ref === undefined || credentialConfigured === true),
      error: row.error,
    }
  })
}

/**
 * Group the catalog's registered models by provider.
 * @param deps - the mounted `dvModels` seam.
 * @returns one report per provider, sorted by provider name.
 */
function generationProviders(deps: StatusDeps): GenerationProviderReport[] {
  const byProvider = new Map<string, { models: Set<string>; tasks: Set<string>; modalities: Set<string> }>()
  for (const entry of deps.dvModels?.list() ?? []) {
    const facts = byProvider.get(entry.provider) ?? { models: new Set<string>(), tasks: new Set<string>(), modalities: new Set<string>() }
    facts.models.add(entry.model)
    facts.tasks.add(entry.task)
    facts.modalities.add(entry.modality)
    byProvider.set(entry.provider, facts)
  }
  return [...byProvider]
    .map(([provider, facts]) => ({
      provider,
      models: [...facts.models].sort(),
      tasks: [...facts.tasks].sort(),
      modalities: [...facts.modalities].sort(),
    }))
    .sort((left, right) => left.provider.localeCompare(right.provider))
}

/** Read free and total bytes of the volume that holds one folder. */
function readDiskFacts(folder: string): { free: number; total: number } {
  const stat = statfsSync(folder)
  return { free: stat.bavail * stat.bsize, total: stat.blocks * stat.bsize }
}

/**
 * Read free and total bytes of the volume that holds one folder, or null when it cannot be read.
 * @param folder - an absolute path on the host.
 * @returns the byte figures, or null.
 */
function diskFacts(folder: string): { free: number; total: number } | null {
  try { return readDiskFacts(folder) } catch (_unreadable) { return null }
}

/**
 * Read the host process facts and the projects folder's disk figures.
 * @param deps - the mounted `dvProject` seam, whose first project locates the projects folder.
 * @returns the facts.
 */
function processFacts(deps: StatusDeps): ProcessFacts {
  const projects = deps.dvProject?.listProjects() ?? []
  const [project] = projects
  const folder = project === undefined ? undefined : dirname(project.path)
  const disk = folder === undefined ? null : diskFacts(folder)
  return {
    uptimeSec: Math.floor(process.uptime()),
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    pid: process.pid,
    projectsFolder: folder ?? null,
    freeDiskBytes: disk?.free ?? null,
    totalDiskBytes: disk?.total ?? null,
  }
}

/**
 * Build the whole `dv_ops_status` report.
 * @param deps - the mounted services; each absent field is reported as absent.
 * @param now - the report's timestamp, passed in so a test controls it.
 * @returns the report.
 */
export async function buildStatusReport(deps: StatusDeps, now: number): Promise<StatusReport> {
  const defaultModel = deps.agentDefaultModel?.currentSelection()
  return {
    generatedAt: now,
    defaultModel: defaultModel === undefined ? null : {
      provider: defaultModel.provider,
      model: defaultModel.model,
      reasoningEffort: defaultModel.reasoningEffort ?? null,
    },
    llmRoutes: await buildLlmRouteReports(deps),
    generationProviders: generationProviders(deps),
    hardware: deps.dvHardware === undefined ? null : deps.dvHardware.list().map(worker => ({ ...worker })),
    process: processFacts(deps),
  }
}
