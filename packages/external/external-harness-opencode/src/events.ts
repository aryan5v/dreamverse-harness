/**
 * Pure translation from OpenCode session events to the normalized
 * external-harness event union. The mapping consumes only the classic
 * `message.*` and `session.*` frames the OpenCode server publishes on its
 * `/event` stream, so it is testable with recorded payloads and does not need a
 * live server. Text and reasoning parts carry their accumulated text; the
 * mapper emits only the increment each frame adds so the operator's stream
 * accumulator sees deltas exactly once.
 *
 * @module @deepseek-ai/dsh-external-harness-opencode/events
 */

import type { ExternalHarnessEvent } from '@deepseek-ai/dsh-external-harness'
import { asNumber, asRecord, asString } from './narrow.ts'

/** One tool call's emission state, keyed by the harness call id. */
interface ToolEmission {
  /** Whether the opening `tool-call` event was already emitted. */
  call: boolean
  /** Whether the closing `tool-result` event was already emitted. */
  result: boolean
}

/**
 * Stateful translator for one OpenCode turn. One instance belongs to one run:
 * it remembers how much of each text part was already emitted, which tool
 * calls were opened and settled, and the token usage reported per assistant
 * message.
 */
export class OpencodeEventMapper {
  private readonly emitted = new Map<string, number>()
  private readonly kinds = new Map<string, 'text' | 'reasoning'>()
  private readonly roles = new Map<string, string>()
  private readonly tools = new Map<string, ToolEmission>()
  private readonly usage = new Map<string, { input: number; output: number }>()
  private readonly mcpPrefix: string | undefined

  /**
   * @param mcpServer - server name of the run's MCP grant, when the run has
   *   one. OpenCode names a tool of MCP server `<server>` `<server>_<tool>`
   *   after replacing every character outside `[A-Za-z0-9_-]` in both parts
   *   with `_`, so a call under that prefix carries the bare `<tool>` as `mcpTool`.
   */
  constructor(mcpServer?: string) {
    this.mcpPrefix = mcpServer === undefined ? undefined : `${mcpServer.replace(/[^A-Za-z0-9_-]/g, '_')}_`
  }

  /**
   * Translate one OpenCode event.
   * @param raw - the parsed server-sent event payload.
   * @returns the normalized events this frame contributes, in order.
   */
  map(raw: unknown): ExternalHarnessEvent[] {
    const event = asRecord(raw)
    const type = asString(event?.['type'])
    if (type === undefined) return []
    const properties = asRecord(event?.['properties'])
    switch (type) {
      case 'message.part.updated':
        return this.mapPartUpdated(properties)
      case 'message.part.delta':
        return this.mapPartDelta(properties)
      case 'message.updated':
        this.mapMessageUpdated(properties)
        return []
      case 'session.idle':
        return this.mapIdle()
      case 'session.error':
        return this.mapError(properties)
      default:
        return []
    }
  }

  /** Translate one accumulated text, reasoning, or tool part snapshot. */
  private mapPartUpdated(properties: Record<string, unknown> | undefined): ExternalHarnessEvent[] {
    const part = asRecord(properties?.['part'])
    if (part === undefined) return []
    const type = asString(part['type'])
    if (type === 'text' || type === 'reasoning') {
      if (type === 'text' && (part['synthetic'] === true || part['ignored'] === true)) return []
      if (this.roles.get(asString(part['messageID']) ?? '') === 'user') return []
      const id = asString(part['id'])
      const text = asString(part['text'])
      if (id === undefined || text === undefined) return []
      return this.pushText(id, type, text)
    }
    if (type === 'tool') return this.mapTool(part)
    return []
  }

  /** Emit the increment one accumulated part text adds over what was already emitted. */
  private pushText(id: string, kind: 'text' | 'reasoning', text: string): ExternalHarnessEvent[] {
    this.kinds.set(id, kind)
    const previous = this.emitted.get(id) ?? 0
    if (text.length <= previous) return []
    this.emitted.set(id, text.length)
    return [{ type: kind === 'text' ? 'text-delta' : 'reasoning-delta', text: text.slice(previous) }]
  }

  /** Translate one incremental text field into its typed delta. */
  private mapPartDelta(properties: Record<string, unknown> | undefined): ExternalHarnessEvent[] {
    if (asString(properties?.['field']) !== 'text') return []
    const id = asString(properties?.['partID'])
    const delta = asString(properties?.['delta'])
    if (id === undefined || delta === undefined) return []
    const previous = this.emitted.get(id) ?? 0
    this.emitted.set(id, previous + delta.length)
    if (delta.length === 0) return []
    const kind = this.kinds.get(id) ?? 'text'
    return [{ type: kind === 'text' ? 'text-delta' : 'reasoning-delta', text: delta }]
  }

  /** Open a tool call once its input exists and settle it once its state is terminal. */
  private mapTool(part: Record<string, unknown>): ExternalHarnessEvent[] {
    const callID = asString(part['callID'])
    const tool = asString(part['tool'])
    const state = asRecord(part['state'])
    if (callID === undefined || tool === undefined || state === undefined) return []
    const status = asString(state['status'])
    const emission = this.tools.get(callID) ?? { call: false, result: false }
    this.tools.set(callID, emission)
    const events: ExternalHarnessEvent[] = []
    if (!emission.call && status !== undefined && status !== 'pending') {
      emission.call = true
      const mcpTool = this.mcpPrefix !== undefined && tool.startsWith(this.mcpPrefix) ? tool.slice(this.mcpPrefix.length) : undefined
      events.push({ type: 'tool-call', callId: callID, name: tool, input: state['input'] ?? {}, ...mcpTool === undefined ? {} : { mcpTool } })
    }
    if (!emission.result && (status === 'completed' || status === 'error')) {
      emission.result = true
      const output = status === 'completed'
        ? asString(state['output']) ?? ''
        : asString(state['error']) ?? ''
      events.push({ type: 'tool-result', callId: callID, output, isError: status === 'error' })
    }
    return events
  }

  /** Remember one message's role and, for assistant messages, its token usage. */
  private mapMessageUpdated(properties: Record<string, unknown> | undefined): void {
    const info = asRecord(properties?.['info'])
    if (info === undefined) return
    const id = asString(info['id'])
    const role = asString(info['role'])
    if (id !== undefined && role !== undefined) this.roles.set(id, role)
    if (id === undefined || role !== 'assistant') return
    const tokens = asRecord(info['tokens'])
    const input = asNumber(tokens?.['input'])
    const output = asNumber(tokens?.['output'])
    if (input !== undefined && output !== undefined) this.usage.set(id, { input, output })
  }

  /** Close the turn with the token usage accumulated across assistant messages. */
  private mapIdle(): ExternalHarnessEvent[] {
    const usage = this.totalUsage()
    return [usage === undefined ? { type: 'turn-completed' } : { type: 'turn-completed', usage }]
  }

  /** Sum the last reported tokens of every assistant message in the turn. */
  private totalUsage(): { inputTokens: number; outputTokens: number } | undefined {
    if (this.usage.size === 0) return undefined
    let inputTokens = 0
    let outputTokens = 0
    for (const entry of this.usage.values()) {
      inputTokens += entry.input
      outputTokens += entry.output
    }
    return { inputTokens, outputTokens }
  }

  /** Translate one terminal session error into a human-readable failure. */
  private mapError(properties: Record<string, unknown> | undefined): ExternalHarnessEvent[] {
    const error = asRecord(properties?.['error'])
    const name = asString(error?.['name']) ?? 'OpenCodeError'
    const data = asRecord(error?.['data'])
    const detail = asString(data?.['message']) ?? asString(error?.['message'])
    return [{ type: 'error', message: detail === undefined ? name : `${name}: ${detail}` }]
  }
}
