/**
 * Public and package-internal types for the host-side MCP server.
 *
 * @module @deepseek-ai/dsh-mcp-host/types
 */

import type { SessionId } from '@deepseek-ai/dsh-session'

/**
 * One live MCP endpoint grant returned by {@link McpHost.open}. The bearer
 * token is carried only by `headers`; the host stores its SHA-256 hash.
 */
export interface McpHostGrant {
  /** Streamable HTTP endpoint the external harness POSTs MCP traffic to. */
  url: string
  /** Request headers the harness must attach to every MCP request. */
  headers: Record<string, string>
  /**
   * Invalidate this grant immediately. Later requests carrying its bearer
   * token are refused; a request already past authentication is unaffected.
   */
  revoke(): void
}

/** Options for {@link McpHost.open}. */
export interface McpHostOpenOptions {
  /** Live DSH session whose tools the grant exposes. */
  sessionId: SessionId
  /**
   * Filter applied to every advertised and callable tool name. A name the
   * predicate rejects is neither listed nor callable through this grant.
   * @param toolName - registered tool name.
   * @returns whether this grant may see and call the tool.
   */
  allow: (toolName: string) => boolean
  /** MCP server name the external harness displays; defaults to `dsh`. */
  name?: string
  /**
   * Selects which allowed tools `tools/list` advertises with full definitions.
   * When present, an allowed tool the predicate rejects is deferred: it is
   * absent from `tools/list`, named in the `find_tools` catalog, described by
   * `find_tools`, and run through `call_tool`. Deferral changes listing only;
   * `allow` alone decides what a grant may call. When absent, every allowed
   * tool is listed and the grant has no gateway tools.
   * @param toolName - registered tool name that `allow` accepted.
   * @returns whether `tools/list` advertises the tool directly.
   */
  direct?: (toolName: string) => boolean
}

/**
 * Immutable per-request view of one grant, captured when its bearer token is
 * authenticated. Revocation affects later requests only.
 */
export interface McpHostAccess {
  /** Live DSH session whose tools this request may reach. */
  sessionId: SessionId
  /** Tool-name filter captured from the grant at open time. */
  allow: (toolName: string) => boolean
  /** MCP server name advertised for this grant. */
  name: string
  /** Direct-listing predicate captured from the grant at open time; absent when nothing is deferred. */
  direct?: (toolName: string) => boolean
}

/** Mutable host-side grant record; only its SHA-256 token hash is retained. */
export interface StoredGrant extends McpHostAccess {
  /** Hex SHA-256 digest of the bearer token; the token itself is never stored. */
  tokenHash: string
  /** Timestamp of the most recent authenticated request, for idle expiry. */
  lastUsedAt: number
}
