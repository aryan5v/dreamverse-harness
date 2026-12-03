/**
 * Narrowing helpers for the untyped JSON the OpenCode server sends over HTTP
 * and server-sent events. Every consumer reads a field through these so a
 * malformed frame becomes an ignored observation instead of a crash.
 *
 * @module @deepseek-ai/dsh-external-harness-opencode/narrow
 */

/**
 * Narrow a value to a plain JSON object.
 * @param value - the value read from a parsed JSON payload.
 * @returns the record, or undefined for arrays, null, and primitives.
 */
export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

/**
 * Narrow a value to a string.
 * @param value - the value read from a parsed JSON payload.
 * @returns the string, or undefined for every other type.
 */
export function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/**
 * Narrow a value to a number.
 * @param value - the value read from a parsed JSON payload.
 * @returns the number, or undefined for every other type.
 */
export function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined
}
