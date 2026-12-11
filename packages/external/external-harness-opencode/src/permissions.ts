/**
 * Mapping from the conversation's permission level onto the OpenCode session
 * permission ruleset. OpenCode has no OS sandbox, so the ruleset is the only
 * enforcement point: the last matching rule wins, and every allow is appended
 * after the broad ask/deny so read-only work does not prompt. OpenCode has no
 * automatic reviewer either, so `auto` uses the most permissive ruleset, the
 * same as `full`.
 *
 * @module @deepseek-ai/dsh-external-harness-opencode/permissions
 */

import type { ExternalHarnessSpec } from '@deepseek-ai/dsh-external-harness'

/** One OpenCode permission rule as `session.create` accepts it. */
export interface OpencodePermissionRule {
  /** OpenCode permission category (`bash`, `edit`, `read`, `*`, …). */
  readonly permission: string
  /** Glob the rule applies to within the category. */
  readonly pattern: string
  /** Decision the server applies when this rule matches. */
  readonly action: 'allow' | 'ask' | 'deny'
}

/** Read-only categories that never need a conversation approval. */
const ALWAYS_ALLOWED = ['question', 'read', 'glob', 'grep', 'lsp', 'todowrite', 'skill'] as const

/**
 * Build the permission ruleset for one conversation's permission level.
 * @param mode - the conversation's requested permission level.
 * @returns the OpenCode ruleset, ordered so specific rules override the broad one.
 */
export function permissionRuleset(mode: ExternalHarnessSpec['permissionMode']): OpencodePermissionRule[] {
  switch (mode) {
    case 'supervised':
      return [
        { permission: '*', pattern: '*', action: 'ask' },
        ...ALWAYS_ALLOWED.map(permission => ({ permission, pattern: '*', action: 'allow' as const })),
      ]
    case 'auto-edit':
      return [
        { permission: '*', pattern: '*', action: 'ask' },
        { permission: 'edit', pattern: '*', action: 'allow' },
        ...ALWAYS_ALLOWED.map(permission => ({ permission, pattern: '*', action: 'allow' as const })),
      ]
    case 'auto':
    case 'full':
      return [{ permission: '*', pattern: '*', action: 'allow' }]
  }
}
