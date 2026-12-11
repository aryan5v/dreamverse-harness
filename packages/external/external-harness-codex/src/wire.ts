/**
 * Minimal Codex app-server JSON-RPC adapter for one external-harness turn. The
 * shared line transport owns framing and request correlation; this module owns
 * only the product methods, the thread/turn association, the four interactive
 * approval requests, and the fold from app-server notifications into the
 * normalized external-harness event union.
 *
 * @module @deepseek-ai/dsh-external-harness-codex/wire
 */

import type { Readable, Writable } from 'node:stream'
import type { ExternalHarnessEvent, ExternalHarnessSpec } from '@deepseek-ai/dsh-external-harness'
import { JsonRpcLineTransport } from '@deepseek-ai/dsh-sdk-protocol'

type JsonObject = Record<string, unknown>

/** Native `thread/start` permission fields selected by one operator level. */
export interface CodexThreadPermissionParams {
  /** Native Codex approval policy (`on-request`, `on-failure`, or `never`). */
  readonly approvalPolicy: string
  /** Native Codex sandbox mode (`workspace-write` or `danger-full-access`). */
  readonly sandbox: string
  /** Where Codex routes approval requests; `auto_review` is Codex's automatic reviewer. */
  readonly approvalsReviewer?: string
}

/** The sandbox modes the `auto` level can run in. */
export type CodexAutoSandbox = 'workspace-write' | 'danger-full-access'

/**
 * Map the operator's permission level onto Codex's own approval and sandbox
 * fields. `auto-edit` accepts sandboxed edits and asks only when the sandbox
 * refuses a command (`on-failure`), which is Codex's documented mode for that
 * behavior. `auto` routes every approval request to Codex's automatic reviewer
 * (the app-server form of `--approve-for-me`) in the configured sandbox.
 * @param mode - the conversation's requested permission level.
 * @param autoSandbox - the sandbox mode the `auto` level runs in.
 * @returns the exact native `thread/start` fields, never an emulation.
 */
export function threadPermissionParams(
  mode: ExternalHarnessSpec['permissionMode'],
  autoSandbox: CodexAutoSandbox,
): CodexThreadPermissionParams {
  switch (mode) {
    case 'supervised': return { approvalPolicy: 'on-request', sandbox: 'workspace-write' }
    case 'auto-edit': return { approvalPolicy: 'on-failure', sandbox: 'workspace-write' }
    case 'auto': return { approvalPolicy: 'on-request', approvalsReviewer: 'auto_review', sandbox: autoSandbox }
    case 'full': return { approvalPolicy: 'never', sandbox: 'danger-full-access' }
  }
}

/**
 * One ordered stream of normalized events. A producer pushes and closes; one
 * consumer iterates. Events pushed before the consumer arrives are retained,
 * and closing ends iteration after the backlog drains.
 */
export class ExternalHarnessEventChannel implements AsyncIterable<ExternalHarnessEvent> {
  private readonly backlog: ExternalHarnessEvent[] = []
  private readonly waiters: Array<() => void> = []
  private ended = false

  /**
   * Append one event for the consumer.
   * @param event - the event to deliver next.
   */
  push(event: ExternalHarnessEvent): void {
    if (this.ended) return
    this.backlog.push(event)
    this.wake()
  }

  /** End iteration once the backlog drains. Idempotent. */
  close(): void {
    if (this.ended) return
    this.ended = true
    this.wake()
  }

  /** The ordered events, ending after a close and the retained backlog. */
  async *[Symbol.asyncIterator](): AsyncGenerator<ExternalHarnessEvent> {
    for (;;) {
      const next = this.backlog.shift()
      if (next !== undefined) {
        yield next
        continue
      }
      if (this.ended) return
      await new Promise<void>((resolve) => { this.waiters.push(resolve) })
    }
  }

  private wake(): void {
    for (const resolve of this.waiters.splice(0)) resolve()
  }
}

/** Resolved inputs for one app-server connection. */
export interface CodexWireOptions {
  /** app-server stdout carrying JSON-RPC frames. */
  readonly input: Readable
  /** app-server stdin accepting JSON-RPC frames. */
  readonly output: Writable
  /** The conversation's permission level, mapped onto `thread/start` fields. */
  readonly permissionMode: ExternalHarnessSpec['permissionMode']
  /** The sandbox mode the `auto` level runs in. */
  readonly autoSandbox: CodexAutoSandbox
  /** The conversation's approval bridge for the four interactive request kinds. */
  readonly approve: ExternalHarnessSpec['approve']
  /** Host diagnostic sink for best-effort interrupt failures. */
  readonly onError?: (error: unknown) => void
  /** Server name of the run's MCP grant; an `mcpToolCall` on this server carries its bare tool name as `mcpTool`. */
  readonly mcpServer?: string
}

function asObject(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonObject
    : undefined
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`external-harness-codex: app-server returned invalid ${label}`)
  }
  return value
}

function thrown(value: unknown): Error {
  /* v8 ignore next -- typed transport and stream failures reject with Error. */
  return value instanceof Error ? value : new Error(String(value))
}

/** Read the per-turn token counters from a `thread/tokenUsage/updated` payload. */
function readUsage(tokenUsage: unknown): { readonly inputTokens: number; readonly outputTokens: number } | undefined {
  const last = asObject(asObject(tokenUsage)?.['last'])
  const input = last?.['inputTokens']
  const output = last?.['outputTokens']
  return typeof input === 'number' && typeof output === 'number'
    ? { inputTokens: input, outputTokens: output }
    : undefined
}

/** Read an error payload's message without retaining any other payload bytes. */
function errorMessage(value: unknown, fallback: string): string {
  const message = asObject(value)?.['message']
  return typeof message === 'string' && message.length > 0 ? message : fallback
}

/** Read a failed turn's message. */
function turnErrorMessage(turn: JsonObject): string {
  return errorMessage(turn['error'], 'Codex reported a failed turn')
}

/** Render a file-change item's paths as model-facing output text. */
function changeSummary(changes: unknown): string {
  if (!Array.isArray(changes)) return ''
  const lines: string[] = []
  for (const change of changes) {
    const record = asObject(change)
    const path = record?.['path']
    const kind = record?.['kind']
    if (typeof path === 'string') lines.push(typeof kind === 'string' ? `${kind} ${path}` : path)
  }
  return lines.join('\n')
}

/** Render an MCP tool call's result or error as model-facing output text. */
function mcpOutput(item: JsonObject): string {
  const message = asObject(item['error'])?.['message']
  if (typeof message === 'string') return message
  const result = item['result']
  if (result === undefined) return ''
  // JSON values always serialize; String() keeps the return type free of a dead fallback branch.
  return String(JSON.stringify(result))
}

/** Render a dynamic tool call's content items as model-facing output text. */
function dynamicOutput(item: JsonObject): string {
  const items = item['contentItems']
  if (!Array.isArray(items)) return ''
  const texts: string[] = []
  for (const entry of items) {
    const record = asObject(entry)
    const text = record?.['text']
    if (typeof text === 'string') texts.push(text)
    else if (record !== undefined) texts.push(String(JSON.stringify(record)))
  }
  return texts.join('\n')
}

/** Compose the verbatim MCP tool name shown in the conversation. */
function mcpToolName(item: JsonObject): string {
  const server = typeof item['server'] === 'string' ? item['server'] : 'mcp'
  const tool = typeof item['tool'] === 'string' ? item['tool'] : 'tool'
  return `mcp__${server}__${tool}`
}

/** The `mcpTool` field of an `mcpToolCall` on the run's MCP grant server. */
function grantTool(item: JsonObject, mcpServer: string | undefined): { mcpTool?: string } {
  const tool = item['tool']
  return mcpServer !== undefined && item['server'] === mcpServer && typeof tool === 'string' ? { mcpTool: tool } : {}
}

/**
 * One app-server connection serving exactly one conversation turn. The wire
 * owns the normalized event channel and folds notifications into it; it
 * answers the app-server's four interactive approval requests through the
 * conversation's approval bridge instead of declining unattended.
 */
export class CodexAppServerWire {
  private readonly transport: JsonRpcLineTransport
  private readonly channel = new ExternalHarnessEventChannel()
  private readonly pending: Array<{ readonly method: string; readonly params: JsonObject }> = []
  private threadId: string | undefined
  private turnId: string | undefined
  private turnStarted = false
  private finished = false
  private closed = false
  private interruptSent = false
  private usage: { readonly inputTokens: number; readonly outputTokens: number } | undefined

  constructor(private readonly options: CodexWireOptions) {
    this.transport = new JsonRpcLineTransport(options.input, options.output)
    this.transport.onRequest((method, params) => this.handleServerRequest(method, params))
    this.transport.onNotification((method, params) => { this.handleNotification(method, params) })
    options.input.on('end', this.onInputEnd)
    options.input.on('error', this.onInputError)
    options.output.on('error', this.onOutputError)
  }

  /** Begin reading app-server frames. */
  start(): void {
    this.transport.start()
  }

  /** The turn's normalized events in app-server order. */
  get events(): AsyncIterable<ExternalHarnessEvent> {
    return this.channel
  }

  /**
   * The native Codex thread id once the thread was created or resumed.
   * @returns the thread id, or undefined before the handshake completed.
   */
  nativeId(): string | undefined {
    return this.threadId
  }

  /**
   * Perform the required initialize/initialized handshake.
   * @param signal - cancellation for startup before the run is published.
   */
  async initialize(signal: AbortSignal): Promise<void> {
    asObject(await this.transport.request('initialize', {
      clientInfo: {
        name: 'deepseek-harness',
        title: 'DeepSeek Harness',
        version: '0.0.1',
      },
      capabilities: {
        experimentalApi: false,
        requestAttestation: false,
      },
    }, signal))
    this.transport.notify('initialized')
    await this.transport.flush()
  }

  /**
   * Create a fresh durable thread or resume the recorded native thread, and
   * retain its identity. A durable thread is required for `thread/resume` to
   * find the conversation on the next turn.
   * @param spec - the resolved workspace, resume id, MCP grant, and instructions.
   * @param signal - cancellation for startup before the run is published.
   */
  async openThread(spec: ExternalHarnessSpec, signal: AbortSignal): Promise<void> {
    const params: JsonObject = {
      cwd: spec.cwd,
      ...threadPermissionParams(spec.permissionMode, this.options.autoSandbox),
      ...spec.instructions === undefined ? {} : { developerInstructions: spec.instructions },
      ...spec.mcp === null ? {} : {
        config: {
          mcp_servers: {
            [spec.mcp.name]: {
              url: spec.mcp.url,
              http_headers: spec.mcp.headers,
              tool_timeout_sec: 600,
            },
          },
        },
      },
    }
    const method = spec.resumeId === undefined ? 'thread/start' : 'thread/resume'
    if (spec.resumeId !== undefined) params['threadId'] = spec.resumeId
    const response = asObject(await this.transport.request(method, params, signal))
    const thread = asObject(response?.['thread'])
    this.threadId = requiredString(thread?.['id'], `${method} thread id`)
  }

  /**
   * Submit the user turn and announce the turn to the consumer. Notifications
   * that arrived before the turn id was authoritative are replayed in order
   * after the `turn-started` event so a cancel never races the turn id.
   * @param prompt - the admitted user prompt text.
   * @param signal - cancellation for startup before the run is published.
   */
  async startTurn(prompt: string, signal: AbortSignal): Promise<void> {
    const response = asObject(await this.transport.request('turn/start', {
      threadId: this.threadId,
      input: [{ type: 'text', text: prompt, text_elements: [] }],
    }, signal))
    const turn = asObject(response?.['turn'])
    this.turnId = requiredString(turn?.['id'], 'turn/start turn id')
    this.turnStarted = true
    // openThread() always sets the thread id before startTurn(); the assertion keeps the event's optional field exact.
    this.channel.push({ type: 'turn-started', nativeId: this.threadId as string })
    for (const notification of this.pending.splice(0)) this.fold(notification.method, notification.params)
  }

  /**
   * Ask the app-server to stop the running turn. Sent at most once; a remote
   * refusal is diagnostic only because the stream still settles the run.
   * @returns fulfillment after the request settles.
   */
  async interrupt(): Promise<void> {
    if (this.interruptSent || this.threadId === undefined || this.turnId === undefined || this.closed) return
    this.interruptSent = true
    try {
      await this.transport.request('turn/interrupt', { threadId: this.threadId, turnId: this.turnId })
    } catch (error: unknown) {
      // A turn that already settled has nothing to interrupt; the operator still
      // closes its durable turn boundary from the stream end.
      this.options.onError?.(error)
    }
  }

  /** Detach protocol listeners and settle the event channel. Idempotent. */
  close(): void {
    if (this.closed) return
    this.closed = true
    this.options.input.off('end', this.onInputEnd)
    this.options.input.off('error', this.onInputError)
    this.options.output.off('error', this.onOutputError)
    this.transport.close()
    this.finish()
  }

  private finish(): void {
    if (this.finished) return
    this.finished = true
    this.channel.close()
  }

  private fail(error: Error): void {
    if (this.finished) return
    this.channel.push({ type: 'error', message: error.message })
    this.finish()
  }

  private readonly onInputEnd = (): void => {
    this.fail(new Error('external-harness-codex: app-server protocol stream closed before the turn completed'))
  }

  private readonly onInputError = (error: Error): void => {
    this.fail(error)
  }

  private readonly onOutputError = (error: Error): void => {
    this.fail(error)
  }

  private handleNotification(method: string, params: JsonObject): void {
    if (this.finished) return
    if (!this.turnStarted) {
      this.pending.push({ method, params })
      return
    }
    this.fold(method, params)
  }

  private fold(method: string, params: JsonObject): void {
    switch (method) {
      case 'item/agentMessage/delta': {
        const delta = optionalString(params['delta'])
        if (delta !== undefined) this.channel.push({ type: 'text-delta', text: delta })
        return
      }
      case 'item/reasoning/textDelta':
      case 'item/reasoning/summaryTextDelta': {
        const delta = optionalString(params['delta'])
        if (delta !== undefined) this.channel.push({ type: 'reasoning-delta', text: delta })
        return
      }
      case 'item/started':
        this.foldItem(params, 'started')
        return
      case 'item/completed':
        this.foldItem(params, 'completed')
        return
      case 'thread/tokenUsage/updated':
        this.usage = readUsage(params['tokenUsage']) ?? this.usage
        return
      case 'error':
        // A retrying error is transient; only a terminal error is surfaced.
        if (params['willRetry'] !== true) {
          this.channel.push({ type: 'error', message: errorMessage(params['error'], 'Codex reported an error') })
        }
        return
      case 'turn/completed':
        this.foldTurnCompleted(params)
        return
      default:
        return
    }
  }

  private foldItem(params: JsonObject, phase: 'started' | 'completed'): void {
    const item = asObject(params['item'])
    if (item === undefined) return
    const id = optionalString(item['id'])
    if (id === undefined) return
    const events = itemEvents(item, id, phase, this.options.mcpServer)
    for (const event of events) this.channel.push(event)
  }

  private foldTurnCompleted(params: JsonObject): void {
    const turn = asObject(params['turn'])
    if (turn === undefined) return
    if (turn['status'] === 'failed') {
      this.channel.push({ type: 'error', message: turnErrorMessage(turn) })
    } else {
      this.channel.push(this.usage === undefined
        ? { type: 'turn-completed' }
        : { type: 'turn-completed', usage: this.usage })
    }
    this.finish()
  }

  private async handleServerRequest(method: string, params: JsonObject): Promise<unknown> {
    try {
      return await this.answerServerRequest(method, params)
    } catch (error: unknown) {
      const normalized = thrown(error)
      this.fail(normalized)
      throw normalized
    }
  }

  private async answerServerRequest(method: string, params: JsonObject): Promise<unknown> {
    switch (method) {
      case 'item/commandExecution/requestApproval':
        return await this.approve(params, 'command_execution', {
          input: { command: params['command'], cwd: params['cwd'] },
          allowed: { decision: 'accept' },
          denied: { decision: 'decline' },
        })
      case 'item/fileChange/requestApproval':
        return await this.approve(params, 'file_change', {
          input: { itemId: params['itemId'], grantRoot: params['grantRoot'] },
          allowed: { decision: 'accept' },
          denied: { decision: 'decline' },
        })
      case 'item/permissions/requestApproval':
        return await this.approve(params, 'permissions', {
          input: params['permissions'],
          allowed: { permissions: params['permissions'], scope: 'turn' },
          denied: { permissions: {}, scope: 'turn' },
        })
      case 'mcpServer/elicitation/request':
        return await this.approve(params, 'mcp_elicitation', {
          input: { serverName: params['serverName'] },
          allowed: { action: 'accept', content: {}, _meta: null },
          denied: { action: 'decline', content: null, _meta: null },
        })
      case 'item/tool/requestUserInput':
        this.assertAssociation(params)
        // The operator collects no interactive answers; an empty answer keeps
        // the turn alive while the harness records the unanswered prompt.
        return { answers: {} }
      default:
        throw new Error(`external-harness-codex: unsupported app-server request ${JSON.stringify(method)}`)
    }
  }

  private async approve(
    params: JsonObject,
    tool: string,
    response: { readonly input: unknown; readonly allowed: unknown; readonly denied: unknown },
  ): Promise<unknown> {
    this.assertAssociation(params)
    const reason = optionalString(params['reason'])
    const request = {
      tool,
      ...reason === undefined ? {} : { reason },
      input: response.input,
    }
    const decision = await this.options.approve(request)
    return decision === 'allow' ? response.allowed : response.denied
  }

  private assertAssociation(params: JsonObject): void {
    const threadId = params['threadId']
    if (threadId !== this.threadId) {
      throw new Error('external-harness-codex: app-server request referenced another thread')
    }
    const turnId = params['turnId']
    if (turnId !== null && turnId !== undefined && turnId !== this.turnId) {
      throw new Error('external-harness-codex: app-server request referenced another turn')
    }
  }
}

/** Fold one item lifecycle notification into zero or more normalized events. */
function itemEvents(
  item: JsonObject,
  id: string,
  phase: 'started' | 'completed',
  mcpServer: string | undefined,
): ExternalHarnessEvent[] {
  switch (item['type']) {
    case 'commandExecution':
      return phase === 'started'
        ? [{ type: 'tool-call', callId: id, name: 'command_execution', input: { command: item['command'], cwd: item['cwd'] } }]
        : [{
          type: 'tool-result',
          callId: id,
          output: typeof item['aggregatedOutput'] === 'string' ? item['aggregatedOutput'] : '',
          isError: item['status'] !== 'completed',
        }]
    case 'fileChange':
      return phase === 'started'
        ? [{ type: 'tool-call', callId: id, name: 'file_change', input: { changes: item['changes'] } }]
        : [{ type: 'tool-result', callId: id, output: changeSummary(item['changes']), isError: item['status'] !== 'completed' }]
    case 'mcpToolCall':
      return phase === 'started'
        ? [{ type: 'tool-call', callId: id, name: mcpToolName(item), input: item['arguments'], ...grantTool(item, mcpServer) }]
        : [{ type: 'tool-result', callId: id, output: mcpOutput(item), isError: item['status'] === 'failed' }]
    case 'dynamicToolCall':
      return phase === 'started'
        ? [{ type: 'tool-call', callId: id, name: optionalString(item['tool']) ?? 'dynamic_tool', input: item['arguments'] }]
        : [{ type: 'tool-result', callId: id, output: dynamicOutput(item), isError: item['success'] !== true }]
    default:
      return []
  }
}
