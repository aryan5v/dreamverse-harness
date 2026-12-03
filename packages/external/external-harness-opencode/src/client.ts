/**
 * HTTP client for the OpenCode server API. The provider talks to a loopback
 * `opencode serve` instance over a small subset of its documented routes:
 * global health, session creation, asynchronous prompting, abort, permission
 * replies, remote MCP registration, and the server-sent event stream. The SDK
 * is not used; the same routes the SDK generates are issued with `fetch` and
 * authenticated with the server password.
 *
 * @module @deepseek-ai/dsh-external-harness-opencode/client
 */

import { asRecord } from './narrow.ts'

/** Connection details for one OpenCode server. */
export interface OpencodeConnection {
  /** Origin of the server, for example `http://127.0.0.1:4096`. */
  readonly baseUrl: string
  /** Password the server requires as `OPENCODE_SERVER_PASSWORD`. */
  readonly password: string
}

/** A remote MCP server registered on an owned OpenCode server. */
export interface OpencodeMcpGrant {
  /** Server name the harness exposes the endpoint under. */
  readonly name: string
  /** Streamable-HTTP endpoint the harness connects to. */
  readonly url: string
  /** Request headers the harness sends with every MCP call. */
  readonly headers: Record<string, string>
}

/** A session to create on the OpenCode server. */
export interface OpencodeSessionCreate {
  /** Absolute directory the session works in. */
  readonly directory: string
  /** Model to run the session on, when the deployment pinned one. */
  readonly model?: { readonly providerID: string; readonly modelID: string }
  /** Permission ruleset derived from the conversation's permission level. */
  readonly permission: readonly unknown[]
}

/** One prompt to admit to an OpenCode session. */
export interface OpencodePrompt {
  /** Native session the prompt belongs to. */
  readonly sessionID: string
  /** Absolute directory the session works in. */
  readonly directory: string
  /** Prompt text. */
  readonly text: string
  /** Extra system-prompt text appended to the harness's own instructions. */
  readonly system?: string
  /** Model override for this prompt, when the deployment pinned one. */
  readonly model?: { readonly providerID: string; readonly modelID: string }
}

/** Live server-sent event subscription. */
export interface OpencodeEventStream {
  /** Parsed event payloads in server order. */
  readonly events: AsyncIterable<unknown>
  /** Cancel the subscription; idempotent. */
  close(): void
}

/**
 * Build the HTTP Basic authorization value the password-protected OpenCode
 * server expects.
 * @param password - the server password.
 * @returns the `Basic …` header value.
 */
export function authorizationHeader(password: string): string {
  return `Basic ${Buffer.from(`opencode:${password}`, 'utf8').toString('base64')}`
}

/** Authorization headers for one connection. */
function authHeaders(connection: OpencodeConnection): Record<string, string> {
  return { Authorization: authorizationHeader(connection.password) }
}

/** Authorization plus a JSON content type for one connection. */
function jsonHeaders(connection: OpencodeConnection): Record<string, string> {
  return { ...authHeaders(connection), 'Content-Type': 'application/json' }
}

/** Resolve one route against the server origin, scoping it to a directory when given. */
function endpoint(connection: OpencodeConnection, path: string, directory?: string): URL {
  const url = new URL(path, connection.baseUrl)
  if (directory !== undefined) url.searchParams.set('directory', directory)
  return url
}

/** Reject a non-success response with the server's own diagnostic text. */
async function expectOk(response: Response, operation: string): Promise<void> {
  if (response.ok) return
  const detail = (await response.text()).trim()
  throw new Error(detail.length === 0
    ? `OpenCode ${operation} failed with HTTP ${response.status}`
    : `OpenCode ${operation} failed with HTTP ${response.status}: ${detail}`)
}

/** Parse one server-sent event frame into its JSON payload, ignoring non-data frames. */
function parseFrame(frame: string): unknown {
  const dataLines: string[] = []
  for (const line of frame.split(/\r?\n/)) {
    if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart())
  }
  if (dataLines.length === 0) return undefined
  try {
    return JSON.parse(dataLines.join('\n')) as unknown
  } catch {
    return undefined
  }
}

/**
 * Parse a server-sent event body into JSON payloads as frames complete.
 * @param body - the response body stream.
 * @returns every frame whose data line carried valid JSON.
 */
export async function* parseSseFrames(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let boundary = buffer.indexOf('\n\n')
      while (boundary !== -1) {
        const frame = parseFrame(buffer.slice(0, boundary))
        buffer = buffer.slice(boundary + 2)
        if (frame !== undefined) yield frame
        boundary = buffer.indexOf('\n\n')
      }
    }
    const trailing = parseFrame(buffer)
    if (trailing !== undefined) yield trailing
  } finally {
    reader.releaseLock()
  }
}

/**
 * Ask the server for its health; an unready or unreachable server answers false.
 * @param connection - the server connection.
 * @param signal - aborts the probe.
 * @returns whether the server answered successfully.
 */
export async function checkHealth(connection: OpencodeConnection, signal: AbortSignal): Promise<boolean> {
  try {
    const response = await fetch(endpoint(connection, '/global/health'), {
      headers: authHeaders(connection),
      signal,
    })
    return response.ok
  } catch {
    return false
  }
}

/**
 * Create a session scoped to the workspace directory.
 * @param connection - the server connection.
 * @param input - workspace, optional model, and permission ruleset.
 * @param signal - aborts the request.
 * @returns the created session id.
 */
export async function createSession(
  connection: OpencodeConnection,
  input: OpencodeSessionCreate,
  signal: AbortSignal,
): Promise<{ id: string }> {
  const response = await fetch(endpoint(connection, '/session', input.directory), {
    method: 'POST',
    headers: jsonHeaders(connection),
    body: JSON.stringify({
      ...input.model === undefined ? {} : { model: input.model },
      permission: input.permission,
    }),
    signal,
  })
  await expectOk(response, 'session.create')
  const payload = asRecord(await response.json())
  const id = payload?.['id']
  if (typeof id !== 'string' || id.length === 0) {
    throw new Error('OpenCode session.create returned no session id')
  }
  return { id }
}

/**
 * Register a remote MCP server on the owned server.
 * @param connection - the server connection.
 * @param grant - endpoint name, URL, and request headers.
 * @param signal - aborts the request.
 */
export async function addMcpServer(
  connection: OpencodeConnection,
  grant: OpencodeMcpGrant,
  signal: AbortSignal,
): Promise<void> {
  const response = await fetch(endpoint(connection, '/mcp'), {
    method: 'POST',
    headers: jsonHeaders(connection),
    body: JSON.stringify({
      name: grant.name,
      config: { type: 'remote', url: grant.url, headers: grant.headers },
    }),
    signal,
  })
  await expectOk(response, 'mcp.add')
}

/**
 * Admit one prompt to a session and return once the server accepted it.
 * @param connection - the server connection.
 * @param prompt - session, directory, text, and optional overrides.
 * @param signal - aborts the request.
 */
export async function promptAsync(
  connection: OpencodeConnection,
  prompt: OpencodePrompt,
  signal: AbortSignal,
): Promise<void> {
  const response = await fetch(
    endpoint(connection, `/session/${encodeURIComponent(prompt.sessionID)}/prompt_async`, prompt.directory),
    {
      method: 'POST',
      headers: jsonHeaders(connection),
      body: JSON.stringify({
        parts: [{ type: 'text', text: prompt.text }],
        ...prompt.system === undefined ? {} : { system: prompt.system },
        ...prompt.model === undefined ? {} : { model: prompt.model },
      }),
      signal,
    },
  )
  await expectOk(response, 'session.prompt_async')
}

/**
 * Ask the session's running turn to stop.
 * @param connection - the server connection.
 * @param sessionID - native session whose turn is running.
 * @param directory - the session's workspace directory.
 * @param signal - aborts the request.
 */
export async function abortSession(
  connection: OpencodeConnection,
  sessionID: string,
  directory: string,
  signal: AbortSignal,
): Promise<void> {
  const response = await fetch(
    endpoint(connection, `/session/${encodeURIComponent(sessionID)}/abort`, directory),
    { method: 'POST', headers: authHeaders(connection), signal },
  )
  await expectOk(response, 'session.abort')
}

/**
 * Answer one pending permission request.
 * @param connection - the server connection.
 * @param requestID - the server-issued request id.
 * @param reply - `once` grants one call, `reject` declines.
 * @param signal - aborts the request.
 */
export async function replyPermission(
  connection: OpencodeConnection,
  requestID: string,
  reply: 'once' | 'reject',
  signal: AbortSignal,
): Promise<void> {
  const response = await fetch(
    endpoint(connection, `/permission/${encodeURIComponent(requestID)}/reply`),
    { method: 'POST', headers: jsonHeaders(connection), body: JSON.stringify({ reply }), signal },
  )
  await expectOk(response, 'permission.reply')
}

/**
 * Subscribe to the server's global event stream.
 * @param connection - the server connection.
 * @param directory - directory to scope the subscription to, when given.
 * @param signal - aborts the subscription when it aborts.
 * @returns the parsed event stream and a close operation.
 */
export async function subscribeEvents(
  connection: OpencodeConnection,
  directory: string | undefined,
  signal: AbortSignal,
): Promise<OpencodeEventStream> {
  const controller = new AbortController()
  const onAbort = (): void => { controller.abort() }
  if (signal.aborted) onAbort()
  else signal.addEventListener('abort', onAbort, { once: true })
  try {
    const response = await fetch(endpoint(connection, '/event', directory), {
      headers: authHeaders(connection),
      signal: controller.signal,
    })
    await expectOk(response, 'event.subscribe')
    const body = response.body
    if (body === null) throw new Error('OpenCode event.subscribe returned no response body')
    return {
      events: parseSseFrames(body),
      close: () => {
        signal.removeEventListener('abort', onAbort)
        controller.abort()
      },
    }
  } catch (error: unknown) {
    signal.removeEventListener('abort', onAbort)
    controller.abort()
    throw error
  }
}
