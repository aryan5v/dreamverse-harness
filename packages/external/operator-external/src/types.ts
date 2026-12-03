/**
 * Types owned by the external-operator package: the Session event that records
 * a harness's native thread id, and the local view of the optional MCP host
 * service the operator injects into a harness run.
 *
 * @module @deepseek-ai/dsh-operator-external/types
 */

import type { SessionId } from '@deepseek-ai/dsh-session'

/**
 * The operator's view of one revocable MCP grant. It matches the
 * `ctx.mcpHost` service published by a deployment that hosts its own tools;
 * the operator depends on the local interface rather than that package so an
 * operator-only deployment can omit the host entirely.
 */
export interface McpHost {
  /**
   * Mint one revocable grant bound to a Session and a tool-name filter.
   * @param options - the owning Session, the tool-name predicate, and an optional server name.
   * @returns the endpoint the harness connects to plus its revoker.
   */
  open(options: {
    /** Session whose live tools the grant exposes. */
    readonly sessionId: SessionId
    /** Whether one tool name is visible through this grant. */
    allow(name: string): boolean
    /** Server name the harness registers the endpoint under; defaults to the host's own name. */
    readonly name?: string
  }): McpGrant
}

/** One live MCP grant: the harness-facing endpoint, its headers, and its revoker. */
export interface McpGrant {
  /** Streamable-HTTP endpoint URL the harness connects to. */
  readonly url: string
  /** Request headers carrying the bearer grant. */
  readonly headers: Record<string, string>
  /** Withdraw the grant; idempotent. */
  revoke(): void
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /**
     * Optional MCP host service declared by a deployment that exports its own
     * tools over streamable HTTP. Resolved with `ctx.get('mcpHost')`.
     */
    mcpHost?: McpHost
  }
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * Bookkeeping record of the native thread id an external harness assigned
     * to this Session, so a later resume can continue the same native thread.
     * Log-only: it carries no surface position and is never model-visible.
     */
    'external-harness/native-session': {
      /** Registered provider name that owns the native thread. */
      provider: string
      /** Harness-assigned thread/session id, verbatim. */
      nativeId: string
    }
  }
}
