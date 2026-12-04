/**
 * Host-side MCP server plugin: exposes one live DSH session's tool registry to
 * external agent harnesses (Claude Code, Codex, OpenCode) over Streamable HTTP.
 *
 * Each {@link McpHost.open} call mints an opaque bearer token bound to a
 * session id and a tool-name allowlist. The host stores only the token's
 * SHA-256 digest, refuses tokens that are unknown, revoked, or idle past the
 * configured timeout, and revokes every grant when the plugin is disposed.
 * The listener binds loopback only.
 *
 * @module @deepseek-ai/dsh-mcp-host
 */

import { createServer } from 'node:http'
import type { IncomingMessage, Server as HttpServer, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { createMcpHandler } from '@modelcontextprotocol/server'
import type { AuthInfo, McpHttpHandler, McpRequestContext } from '@modelcontextprotocol/server'
import { toNodeHandler } from '@modelcontextprotocol/node'
import type { NodeIncomingMessageLike, NodeMcpRequestHandler } from '@modelcontextprotocol/node'
// Side-effect type imports: declare `ctx.agents` and `ctx.tools` on Context.
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-tools'
import { createAccessServer, DEFAULT_SERVER_NAME } from './server.ts'
import { hashToken, mintToken, parseBearerAuthorization } from './token.ts'
import type { McpHostAccess, McpHostGrant, McpHostOpenOptions, StoredGrant } from './types.ts'

export type { McpHostGrant, McpHostOpenOptions } from './types.ts'
export { CALL_TOOL_NAME, FIND_TOOLS_NAME } from './gateway.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    mcpHost: McpHost
  }
}

/** Loopback interface the MCP endpoint binds; never configurable. */
const LOOPBACK = '127.0.0.1'

/** Default idle lifetime of a grant: 30 minutes. */
const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60 * 1000

/** Allowed span of the `idleTimeoutMs` config field: from one second to 24 hours. */
const MIN_IDLE_TIMEOUT_MS = 1_000
const MAX_IDLE_TIMEOUT_MS = 24 * 60 * 60 * 1000

/** Default and maximum number of search matches one `find_tools` call returns. */
const DEFAULT_FIND_TOOLS_LIMIT = 20
const MAX_FIND_TOOLS_LIMIT = 200

/** Config for the host-side MCP endpoint. */
export interface Config {
  /** Loopback TCP port; 0 requests an OS-assigned ephemeral port. @default 0 */
  port: number
  /**
   * Idle lifetime of a grant in milliseconds, refreshed by every authenticated
   * request. @default 1800000 (30 minutes)
   */
  idleTimeoutMs: number
  /**
   * Maximum number of search matches one `find_tools` call returns for a grant
   * with deferred tools; the result reports how many further matches it
   * omitted. @default 20
   */
  findToolsLimit: number
}

/**
 * Serves one live session's tools to external harnesses over Streamable HTTP.
 * Activation binds the loopback listener; disposal revokes every grant and
 * closes the listener.
 */
export class McpHost extends Service {
  static inject = ['tools', 'agents']

  static Config: z<Config> = z.object({
    port: z.natural().max(65535).default(0),
    idleTimeoutMs: z.natural().min(MIN_IDLE_TIMEOUT_MS).max(MAX_IDLE_TIMEOUT_MS).default(DEFAULT_IDLE_TIMEOUT_MS),
    findToolsLimit: z.natural().min(1).max(MAX_FIND_TOOLS_LIMIT).default(DEFAULT_FIND_TOOLS_LIMIT),
  })

  /** Live grants keyed by the hex SHA-256 digest of their bearer token. */
  private readonly grants = new Map<string, StoredGrant>()

  /**
   * Access captured during authentication, keyed by the per-request
   * `AuthInfo` object the SDK passes unchanged to the server factory for both
   * protocol eras. The `Request` object cannot be the key: the SDK clones it
   * before serving 2025-era traffic. A `WeakMap` retains nothing after the
   * request is collected.
   */
  private readonly accessByAuth = new WeakMap<AuthInfo, McpHostAccess>()

  private httpServer!: HttpServer
  private mcpHandler!: McpHttpHandler
  private nodeHandler!: NodeMcpRequestHandler
  private listenedPort = 0

  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'mcpHost')
  }

  /** The bound loopback port (the OS-assigned value when config.port is 0). */
  get port(): number {
    return this.listenedPort
  }

  /**
   * Mint a grant that exposes one session's allowed tools to an external
   * harness. The raw token appears only in the returned headers.
   * @param options - session id, tool allowlist, optional MCP server name, and optional direct-listing predicate.
   * @returns the endpoint URL, bearer header, and revoker.
   */
  open(options: McpHostOpenOptions): McpHostGrant {
    const token = mintToken()
    const tokenHash = hashToken(token)
    const name = options.name ?? DEFAULT_SERVER_NAME
    this.grants.set(tokenHash, {
      tokenHash,
      sessionId: options.sessionId,
      allow: options.allow,
      name,
      ...options.direct === undefined ? {} : { direct: options.direct },
      lastUsedAt: Date.now(),
    })
    this.ctx.logger.debug(`mcp-host: opened grant "${name}" for session ${String(options.sessionId)}`)
    return {
      url: this.endpoint(),
      headers: { authorization: `Bearer ${token}` },
      revoke: () => {
        this.grants.delete(tokenHash)
        this.ctx.logger.debug(`mcp-host: revoked grant "${name}" for session ${String(options.sessionId)}`)
      },
    }
  }

  /** Bind the loopback listener and own its teardown for this plugin's lifetime. */
  async [Service.init](): Promise<void> {
    this.mcpHandler = createMcpHandler(
      requestCtx => createAccessServer(this.ctx, this.accessFor(requestCtx), this.config.findToolsLimit),
      { onerror: (error) => { this.ctx.logger.warn(`mcp-host: request failed: ${error.message}`) } },
    )
    this.nodeHandler = toNodeHandler({
      fetch: async (request) => {
        const token = parseBearerAuthorization(request.headers.get('authorization'))
        if (token === undefined) return unauthorizedResponse()
        const access = this.authenticate(token)
        if (access === undefined) return unauthorizedResponse()
        const authInfo: AuthInfo = { token, clientId: access.name, scopes: [] }
        this.accessByAuth.set(authInfo, access)
        return this.mcpHandler.fetch(request, { authInfo })
      },
    }, { onerror: (error) => { this.ctx.logger.warn(`mcp-host: transport failed: ${error.message}`) } })

    this.httpServer = createServer((request: IncomingMessage, response: ServerResponse) => {
      // `exactOptionalPropertyTypes` rejects node's `method?: string | undefined`
      // against the adapter's `method?: string`; the adapter reads only these
      // structural members.
      void this.nodeHandler(request as NodeIncomingMessageLike, response)
    })
    await this.listen()

    this.ctx.effect(() => async () => {
      this.grants.clear()
      const closed = new Promise<void>((resolve) => { this.httpServer.close(() => { resolve() }) })
      this.httpServer.closeAllConnections()
      await Promise.all([closed, this.mcpHandler.close()])
    }, 'mcpHost.listen')
  }

  /** Resolve the access captured for one request's factory invocation. */
  private accessFor(requestCtx: McpRequestContext): McpHostAccess | undefined {
    const authInfo = requestCtx.authInfo
    /* v8 ignore next -- the fetch face always passes the AuthInfo it authenticated; only a non-HTTP entry would omit it */
    return authInfo === undefined ? undefined : this.accessByAuth.get(authInfo)
  }

  /**
   * Authenticate one request's bearer token against the live grant table.
   * Refreshes the grant's idle deadline; an expired grant is removed here.
   * @param token - the bearer token from the request's `Authorization` header.
   * @returns the grant's access, or undefined when the request is refused.
   */
  private authenticate(token: string): McpHostAccess | undefined {
    const tokenHash = hashToken(token)
    const grant = this.grants.get(tokenHash)
    if (grant === undefined) return undefined
    const now = Date.now()
    if (now - grant.lastUsedAt > this.config.idleTimeoutMs) {
      this.grants.delete(tokenHash)
      return undefined
    }
    grant.lastUsedAt = now
    return {
      sessionId: grant.sessionId,
      allow: grant.allow,
      name: grant.name,
      ...grant.direct === undefined ? {} : { direct: grant.direct },
    }
  }

  /** The Streamable HTTP endpoint every grant on this plugin shares. */
  private endpoint(): string {
    return `http://${LOOPBACK}:${this.listenedPort}/mcp`
  }

  /** Listen for the configured port and adopt an unexpected post-listen error. */
  private async listen(): Promise<void> {
    const listening = new Promise<void>((resolve, reject) => {
      this.httpServer.once('error', reject)
      this.httpServer.listen(this.config.port, LOOPBACK, () => {
        this.httpServer.off('error', reject)
        /* v8 ignore next -- no deterministic trigger for a post-listen accept-loop error */
        this.httpServer.on('error', (error) => { this.ctx.logger.error(`mcp-host: ${error.message}`) })
        this.listenedPort = (this.httpServer.address() as AddressInfo).port
        resolve()
      })
    })
    await listening
  }
}

/** Stable 401 for a missing, unknown, revoked, or expired bearer token. */
function unauthorizedResponse(): Response {
  return new Response('Unauthorized', {
    status: 401,
    headers: { 'www-authenticate': 'Bearer' },
  })
}

export default McpHost
