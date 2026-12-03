/**
 * The report values of the `dv_ops_*` harness-operations tools. Every value here is lossless JSON, because each tool
 * declares `{ type: 'json' }` output and the host returns it to the model verbatim. They are type aliases rather than
 * interfaces so each one is assignable to the tool output's `JsonValue`.
 *
 * @module @dv/harness-ops
 */
import type { JsonValue } from '@deepseek-ai/dsh-util-values'

/** One LLM route from the configurable-provider directory joined with the live adapter routes. */
export type LlmRouteReport = {
  /** The route id, as `ctx.llm.listProviders()` returns it. */
  provider: string
  /** The display name the directory declares; the provider id when the route has no declaration. */
  displayName: string
  /** Whether an adapter currently serves the route. */
  active: boolean
  /** Whether the provider directory declared the route (it may be dormant). */
  declared: boolean
  /** The credential reference the resolved profile names, or null when it names none. */
  credentialRef: string | null
  /** Whether that reference is stored; null when the route names no reference or no credential seam is mounted. */
  credentialConfigured: boolean | null
  /** Whether the route can serve a request as it stands (active, and its named credential stored). */
  usable: boolean
  /** The adapter's own configuration diagnostic, when it reports one. */
  error: string | null
}

/** One generation provider with the entries it registered in the model catalog. */
export type GenerationProviderReport = {
  provider: string
  models: string[]
  tasks: string[]
  modalities: string[]
}

/** One hardware worker, as `ctx.dvHardware.list()` returns it. */
export type HardwareWorkerReport = {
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
}

/** Facts about the host process and the folder that holds the DreamVerse projects. */
export type ProcessFacts = {
  /** Whole seconds the host process has run. */
  uptimeSec: number
  /** `process.version`, such as `v22.20.0`. */
  nodeVersion: string
  /** `process.platform`, such as `darwin` or `linux`. */
  platform: string
  /** `process.arch`, such as `arm64` or `x64`. */
  arch: string
  /** `process.pid`. */
  pid: number
  /** The parent of the first registered project folder, or null when no project is registered. */
  projectsFolder: string | null
  /** Free bytes on the volume that holds the projects folder, or null when it cannot be read. */
  freeDiskBytes: number | null
  /** Total bytes on that volume, or null when it cannot be read. */
  totalDiskBytes: number | null
}

/** The one JSON report that `dv_ops_status` answers. */
export type StatusReport = {
  /** Unix epoch milliseconds when the report was built. */
  generatedAt: number
  /** The default operator model, or null when the agent-default-model service is not mounted. */
  defaultModel: { provider: string; model: string; reasoningEffort: string | null } | null
  /** Every declared or live LLM route. */
  llmRoutes: LlmRouteReport[]
  /** Every generation provider registered in the model catalog. */
  generationProviders: GenerationProviderReport[]
  /** Every hardware worker, or null when the hardware service is not mounted. */
  hardware: HardwareWorkerReport[] | null
  /** Process and disk facts. */
  process: ProcessFacts
}

/** One failure recorded from the session log. */
export type RecentErrorRecord = {
  /** The session event's sequence number. */
  seq: number
  /** The session event's Unix epoch milliseconds. */
  time: number
  /** Whether a whole turn failed or one tool call failed. */
  kind: 'turn' | 'tool'
  /** The turn the failure belongs to. */
  turn: number
  /** The step the failure belongs to, for a tool failure. */
  step?: number
  /** The tool name, for a tool failure whose call is still known. */
  name?: string
  /** The failure's stable machine-routing code. */
  code: string
  /** The failure message. */
  message: string
}

/** The tail of a host log file that `dv_ops_recent_errors` reports when one is configured. */
export type HostLogReport = {
  path: string
  lines: string[]
}

/** The one JSON report that `dv_ops_recent_errors` answers. */
export type RecentErrorsReport = {
  /** The session the report covers, or null when the caller has no session. */
  session: string | null
  /** How many failures the ring buffer holds for the session, before the `limit`. */
  total: number
  /** The most recent failures, newest first. */
  errors: RecentErrorRecord[]
  /** The configured host log tail, or null when none is configured or readable. */
  hostLog: HostLogReport | null
}

/** One secret field's address and stored state; the value itself is never present. */
export type ConfigSecretView = {
  path: string[]
  set: boolean
}

/** One plugin's redacted settings view. */
export type ConfigView = {
  /** The profile entry id, such as `llm-pi-ai`. */
  plugin: string
  /** The revision the settings service stands at. */
  revision: number
  /** The redacted live value. */
  value: JsonValue
  /** The serialized schema the settings page renders its form from. */
  schema: JsonValue
  /** Whether the settings service presents an auto-generated page. */
  autoGenerate: boolean
  /** Every declared secret field and whether it is stored. */
  secrets: ConfigSecretView[]
}

/** The `dv_ops_config_set` answer: the redacted view after the write. */
export type ConfigSetResult = ConfigView & { applied: true }

/** The `dv_ops_switch_model` answer. */
export type SwitchModelResult = {
  /** The provider the default selection now names. */
  provider: string
  /** The model the default selection now names. */
  model: string
  /** The reasoning effort the default selection now names, or null. */
  reasoningEffort: string | null
  /** The default selection before the write. */
  previous: { provider: string; model: string }
  /** The validated route facts. */
  route: { usable: boolean; credentialRef: string | null }
}
