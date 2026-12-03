/** The bounded recent-failure ring buffer behind `dv_ops_recent_errors`. */
import { ToolCallId, createMessage } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import { describe, expect, it } from 'vitest'
import { MAX_ERRORS_PER_SESSION, MAX_PENDING_CALLS, MAX_TRACKED_SESSIONS, RecentErrors } from '../src/errors.ts'

/** One `tool/call` event naming a later failure. */
function toolCall(seq: number, callId: string, name: string): SessionEvent {
  return {
    type: 'tool/call', seq: SessionSeq(seq), time: seq,
    data: { turn: 1, step: 1, callId: ToolCallId(callId), name, arguments: '{}' },
  }
}

/** One `tool/result` event; `error` makes it a failure. */
function toolResult(seq: number, callId: string, error?: { name: string; code: string; reason?: string }): SessionEvent {
  const message = createMessage({
    role: 'tool',
    content: [{ type: 'text', text: 'result' }],
    source: { kind: 'tool', callId: ToolCallId(callId) },
    toolCallId: ToolCallId(callId),
    ...error === undefined ? {} : { isError: true },
  })
  return {
    type: 'tool/result', seq: SessionSeq(seq), time: seq,
    data: { turn: 1, step: 2, message, ...error === undefined ? {} : { error } },
    surfaceOp: 'append',
  }
}

/** One failed `turn/end` event. */
function turnEndError(seq: number, code: string, message: string): SessionEvent {
  return {
    type: 'turn/end', seq: SessionSeq(seq), time: seq,
    data: { turn: 3, reason: { kind: 'error', error: { code, message } } },
  }
}

/** One `turn/start` event that carries no failure. */
function turnStart(seq: number): SessionEvent {
  return { type: 'turn/start', seq: SessionSeq(seq), time: seq, data: { turn: 1 } }
}

describe('RecentErrors', () => {
  it('records a failed turn with its code and message', () => {
    const errors = new RecentErrors()
    errors.record('s1', turnEndError(5, 'RATE_LIMITED', 'slow down'))
    expect(errors.read('s1', 10)).toEqual({
      total: 1,
      errors: [{ seq: 5, time: 5, kind: 'turn', turn: 3, code: 'RATE_LIMITED', message: 'slow down' }],
    })
  })

  it('records a failed tool call with the name of its call, and ignores non-failures', () => {
    const errors = new RecentErrors()
    errors.record('s1', turnStart(1))
    errors.record('s1', toolCall(2, 'c1', 'dv_shot_render'))
    errors.record('s1', toolResult(3, 'c1'))
    errors.record('s1', toolCall(4, 'c2', 'dv_models_list'))
    errors.record('s1', toolResult(5, 'c2', { name: 'ProviderError', code: 'UPSTREAM', reason: 'server said no' }))
    expect(errors.read('s1', 10)).toEqual({
      total: 1,
      errors: [{ seq: 5, time: 5, kind: 'tool', turn: 1, step: 2, name: 'dv_models_list', code: 'UPSTREAM', message: 'server said no' }],
    })
  })

  it('falls back to the error name when a tool failure has no reason', () => {
    const errors = new RecentErrors()
    errors.record('s1', toolCall(1, 'c1', 'dv_shot_render'))
    errors.record('s1', toolResult(2, 'c1', { name: 'ToolArgsError', code: 'INVALID_ARGS' }))
    expect(errors.read('s1', 10).errors[0]).toMatchObject({ name: 'dv_shot_render', code: 'INVALID_ARGS', message: 'ToolArgsError' })
  })

  it('omits the tool name when the failed call was never seen', () => {
    const errors = new RecentErrors()
    errors.record('s1', toolResult(1, 'c1', { name: 'ProviderError', code: 'UPSTREAM' }))
    expect(errors.read('s1', 10).errors[0]).not.toHaveProperty('name')
  })

  it('returns the newest failures first and bounds the limit', () => {
    const errors = new RecentErrors()
    errors.record('s1', turnEndError(1, 'A', 'first'))
    errors.record('s1', turnEndError(2, 'B', 'second'))
    errors.record('s1', turnEndError(3, 'C', 'third'))
    expect(errors.read('s1', 2)).toEqual({
      total: 3,
      errors: [
        { seq: 3, time: 3, kind: 'turn', turn: 3, code: 'C', message: 'third' },
        { seq: 2, time: 2, kind: 'turn', turn: 3, code: 'B', message: 'second' },
      ],
    })
  })

  it('reports no failure for an unknown session', () => {
    expect(new RecentErrors().read('missing', 5)).toEqual({ total: 0, errors: [] })
  })

  it('drops the oldest failure beyond the per-session bound', () => {
    const errors = new RecentErrors()
    for (let index = 0; index < MAX_ERRORS_PER_SESSION + 3; index++) errors.record('s1', turnEndError(index + 1, 'C', `failure ${String(index)}`))
    const { total, errors: records } = errors.read('s1', MAX_ERRORS_PER_SESSION + 10)
    expect(total).toBe(MAX_ERRORS_PER_SESSION)
    expect(records.at(-1)).toMatchObject({ seq: 4, message: 'failure 3' })
    expect(records[0]).toMatchObject({ seq: MAX_ERRORS_PER_SESSION + 3 })
  })

  it('ignores a turn that ended for a non-error reason', () => {
    const errors = new RecentErrors()
    errors.record('s1', { type: 'turn/end', seq: SessionSeq(1), time: 1, data: { turn: 1, reason: { kind: 'completed' } } })
    expect(errors.read('s1', 5)).toEqual({ total: 0, errors: [] })
  })

  it('forgets a session on disposal, with its pending call names', () => {
    const errors = new RecentErrors()
    errors.record('s1', toolCall(1, 'c1', 'dv_shot_render'))
    errors.record('s2', toolCall(1, 'c2', 'dv_models_list'))
    errors.record('s1', turnEndError(2, 'A', 'first'))
    errors.forget('s1')
    expect(errors.read('s1', 5)).toEqual({ total: 0, errors: [] })
    errors.record('s1', toolResult(3, 'c1', { name: 'ProviderError', code: 'UPSTREAM' }))
    expect(errors.read('s1', 5).errors[0]).not.toHaveProperty('name')
    errors.record('s2', toolResult(4, 'c2', { name: 'ProviderError', code: 'UPSTREAM' }))
    expect(errors.read('s2', 5).errors[0]).toMatchObject({ name: 'dv_models_list' })
  })

  it('bounds the tracked sessions and the pending call names', () => {
    const errors = new RecentErrors()
    for (let index = 0; index < MAX_TRACKED_SESSIONS + 2; index++) errors.record(`s${String(index)}`, turnEndError(1, 'A', 'failure'))
    expect(errors.read('s0', 5).total).toBe(0)
    expect(errors.read(`s${String(MAX_TRACKED_SESSIONS + 1)}`, 5).total).toBe(1)

    const pending = new RecentErrors()
    for (let index = 0; index < MAX_PENDING_CALLS + 1; index++) pending.record('s1', toolCall(index + 1, `c${String(index)}`, `tool-${String(index)}`))
    pending.record('s1', toolResult(MAX_PENDING_CALLS + 2, 'c0', { name: 'ProviderError', code: 'UPSTREAM' }))
    expect(pending.read('s1', 5).errors[0]).not.toHaveProperty('name')
  })
})
