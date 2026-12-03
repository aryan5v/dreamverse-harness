/**
 * Redacted reads and writes of one plugin's settings for `dv_ops_config_get` and `dv_ops_config_set`. Reads always ask
 * the settings service for redacted secrets, so a credential value cannot reach the model.
 *
 * @module @dv/harness-ops
 */
import type { SettingsPathOp } from '@deepseek-ai/dsh-settings'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { ConfigView } from './types.ts'

/** One plugin's settings descriptor, narrowed to what the tools read. */
export interface SettingsDescriptorView {
  ns: string
  value: unknown
  schema: unknown
  revision: number
  autoGenerate: boolean
  secrets?: readonly { path: readonly string[]; set: boolean }[]
}

/** The settings seam behind the `remote.settings` namespace. */
export interface SettingsSeam {
  describe(options?: { redactSecrets?: boolean }): readonly SettingsDescriptorView[]
  mutate(ns: string, ops: readonly SettingsPathOp[], expectedRevision?: number): Promise<void>
}

/**
 * Project one settings descriptor onto the tool's redacted view.
 * @param descriptor - the descriptor, read under `redactSecrets`.
 * @returns the view; secret values are never present.
 */
export function configView(descriptor: SettingsDescriptorView): ConfigView {
  return {
    plugin: descriptor.ns,
    revision: descriptor.revision,
    value: descriptor.value as JsonValue,
    schema: descriptor.schema as JsonValue,
    autoGenerate: descriptor.autoGenerate,
    secrets: (descriptor.secrets ?? []).map(secret => ({ path: [...secret.path], set: secret.set })),
  }
}

/**
 * Find one plugin's descriptor in a redacted settings read.
 * @param settings - the settings seam.
 * @param plugin - the profile entry id.
 * @returns the descriptor, or undefined when the plugin is not configurable.
 */
export function descriptorOf(settings: SettingsSeam, plugin: string): SettingsDescriptorView | undefined {
  return settings.describe({ redactSecrets: true }).find(descriptor => descriptor.ns === plugin)
}
