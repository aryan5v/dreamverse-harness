/**
 * Pure translation from official Claude Agent SDK messages to the normalized
 * external-harness event union. The mapping reads only the SDK fields the
 * operator renders, so it stays testable with recorded message fixtures and
 * does not depend on a live API call. Every consumed field is narrowed at this
 * boundary because the SDK union is a large open-set message protocol.
 *
 * @module @deepseek-ai/dsh-external-harness-claude/messages
 */

import type { ExternalHarnessEvent } from '@deepseek-ai/dsh-external-harness'

/**
 * Structural view of one SDK message. The official `SDKMessage` union is
 * assignable to this interface because every consumed field is `unknown`;
 * tests build minimal fixtures with the same fields.
 */
export interface SdkMessage {
  /** Message discriminant (`system`, `assistant`, `user`, `stream_event`, `result`, …). */
  readonly type: string
  /** Subtype for `system` and `result` messages. */
  readonly subtype?: string
  /** Native Claude Code session id carrying the turn's thread identity. */
  readonly session_id?: string
  /** Raw streaming event, present on `stream_event` messages. */
  readonly event?: unknown
  /** Anthropic message payload for `assistant` and `user` messages. */
  readonly message?: unknown
  /** Main-loop token accounting on a `result` message. */
  readonly usage?: unknown
  /** Error details on an error `result` message. */
  readonly errors?: unknown
  /** Whether a `result` message reports an API error despite its subtype. */
  readonly is_error?: unknown
  /** Final assistant text on a success `result` message. */
  readonly result?: unknown
  /** Assistant-message API error classification, when the turn failed. */
  readonly error?: unknown
}

/** Narrow one value to a plain record. */
function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

/** Read the message payload's content blocks, rejecting a bare string or absent content. */
function contentBlocks(message: SdkMessage): readonly Record<string, unknown>[] | undefined {
  const payload = asRecord(message.message)
  const content = payload?.['content']
  if (!Array.isArray(content)) return undefined
  const blocks: Record<string, unknown>[] = []
  for (const entry of content) {
    const block = asRecord(entry)
    if (block === undefined || typeof block['type'] !== 'string') continue
    blocks.push(block)
  }
  return blocks
}

/** Flatten one tool result payload into model-facing text. */
function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    const texts: string[] = []
    for (const part of content) {
      const block = asRecord(part)
      if (block !== undefined && typeof block['text'] === 'string') texts.push(block['text'])
      else texts.push(serializedPart(part))
    }
    return texts.join('\n')
  }
  return content === undefined ? '' : serializedPart(content)
}

/** Serialize one non-text part, tolerating a value JSON cannot represent. */
function serializedPart(value: unknown): string {
  // JSON.stringify returns undefined for the values JSON cannot represent.
  const serialized = JSON.stringify(value) as string | undefined
  return serialized ?? ''
}

/** Read main-loop token accounting when the SDK reported both counters. */
function usageOf(usage: unknown): { readonly inputTokens: number; readonly outputTokens: number } | undefined {
  const record = asRecord(usage)
  const input = record?.['input_tokens']
  const output = record?.['output_tokens']
  if (typeof input !== 'number' || typeof output !== 'number') return undefined
  return { inputTokens: input, outputTokens: output }
}

/** Translate one `stream_event` message's text or reasoning increment. */
function mapStreamEvent(event: unknown): ExternalHarnessEvent[] {
  const streamEvent = asRecord(event)
  if (streamEvent?.['type'] !== 'content_block_delta') return []
  const delta = asRecord(streamEvent['delta'])
  switch (delta?.['type']) {
    case 'text_delta':
      return typeof delta['text'] === 'string' ? [{ type: 'text-delta', text: delta['text'] }] : []
    case 'thinking_delta':
      return typeof delta['thinking'] === 'string' ? [{ type: 'reasoning-delta', text: delta['thinking'] }] : []
    default:
      return []
  }
}

/**
 * Translate one assistant message: an API error becomes a terminal error, and
 * `tool_use` blocks become tool calls. Text and reasoning blocks are skipped
 * because the same turn already streamed them as deltas under
 * `includePartialMessages`. Claude Code names a tool of MCP server `<server>`
 * `mcp__<server>__<tool>`, so a call under the spec's server prefix carries
 * the bare `<tool>` as `mcpTool`.
 */
function mapAssistantMessage(message: SdkMessage, mcpServer: string | undefined): ExternalHarnessEvent[] {
  if (typeof message.error === 'string') return [{ type: 'error', message: message.error }]
  const content = contentBlocks(message)
  if (content === undefined) return []
  const prefix = mcpServer === undefined ? undefined : `mcp__${mcpServer}__`
  const events: ExternalHarnessEvent[] = []
  for (const block of content) {
    if (block.type !== 'tool_use' || typeof block.id !== 'string' || typeof block.name !== 'string') continue
    const name = block.name
    const mcpTool = prefix !== undefined && name.startsWith(prefix) ? name.slice(prefix.length) : undefined
    events.push({ type: 'tool-call', callId: block.id, name, input: block.input, ...mcpTool === undefined ? {} : { mcpTool } })
  }
  return events
}

/** Translate one user message's `tool_result` blocks. */
function mapUserMessage(message: SdkMessage): ExternalHarnessEvent[] {
  const content = contentBlocks(message)
  if (content === undefined) return []
  const events: ExternalHarnessEvent[] = []
  for (const block of content) {
    if (block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue
    events.push({
      type: 'tool-result',
      callId: block.tool_use_id,
      output: toolResultText(block.content),
      isError: block.is_error === true,
    })
  }
  return events
}

/** Translate one `result` message into the turn's terminal event. */
function mapResult(message: SdkMessage): ExternalHarnessEvent[] {
  if (message.subtype === 'success') {
    if (message.is_error === true) {
      return [{
        type: 'error',
        message: typeof message.result === 'string' ? message.result : 'Claude Code reported an API error',
      }]
    }
    const usage = usageOf(message.usage)
    return [usage === undefined ? { type: 'turn-completed' } : { type: 'turn-completed', usage }]
  }
  const detail = Array.isArray(message.errors)
    ? message.errors.filter((entry): entry is string => typeof entry === 'string').join('; ')
    : ''
  return [{
    type: 'error',
    message: detail.length === 0
      ? `Claude Code ended the turn with ${message.subtype ?? 'an error'}`
      : detail,
  }]
}

/**
 * Translate one official SDK message into zero or more normalized events.
 * @param message - one SDK message, verbatim.
 * @param mcpServer - server name of the run's MCP grant, when the run has one.
 * @returns the events this message contributes, in order.
 */
export function mapSdkMessage(message: SdkMessage, mcpServer?: string): ExternalHarnessEvent[] {
  switch (message.type) {
    case 'system':
      return message.subtype === 'init' && typeof message.session_id === 'string'
        ? [{ type: 'turn-started', nativeId: message.session_id }]
        : []
    case 'stream_event':
      return mapStreamEvent(message.event)
    case 'assistant':
      return mapAssistantMessage(message, mcpServer)
    case 'user':
      return mapUserMessage(message)
    case 'result':
      return mapResult(message)
    default:
      return []
  }
}
