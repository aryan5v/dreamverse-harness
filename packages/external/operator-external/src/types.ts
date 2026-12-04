/**
 * Types owned by the external-operator package: the Session event that records
 * a harness's native thread id, the local view of the optional MCP host
 * service the operator injects into a harness run, and the resolved tool
 * exposure of its grants.
 *
 * @module @deepseek-ai/dsh-operator-external/types
 */

import type { SessionId } from '@deepseek-ai/dsh-session'
// Side-effect type import: declares the optional `ctx.mcpHost` service the operator resolves with `ctx.get('mcpHost')`.
import type {} from '@deepseek-ai/dsh-mcp-host'

/**
 * The operator's view of the `ctx.mcpHost` service (`@deepseek-ai/dsh-mcp-host`). The operator resolves it with
 * `ctx.get('mcpHost')` and runs harnesses without an MCP endpoint when a deployment does not mount the host.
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
    /** Whether one allowed tool is listed with its full definition; absent lists every allowed tool. */
    direct?(name: string): boolean
  }): McpGrant
}

/**
 * The tool exposure every operator grant uses, resolved once from the plugin
 * config: which tools the grant allows and, under deferred exposure, which
 * allowed tools it lists directly.
 */
export interface McpExposure {
  /**
   * Whether the grant allows a tool.
   * @param name - registered tool name.
   * @returns whether the harness may see and call the tool.
   */
  readonly allow: (name: string) => boolean
  /**
   * Whether the grant lists an allowed tool with its full definition; absent
   * under `all` exposure, where every allowed tool is listed.
   * @param name - registered tool name that {@link allow} accepted.
   * @returns whether the tool is listed directly instead of deferred.
   */
  readonly direct?: (name: string) => boolean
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
