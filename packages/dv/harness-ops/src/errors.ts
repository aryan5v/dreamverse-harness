/**
 * The bounded ring buffer behind `dv_ops_recent_errors`: failed turns and failed tool calls observed on the
 * `session/event` publication. The buffer keeps the most recent failures of each live session in memory, so the tool
 * reads recent history without a synchronous scan of a durable session log.
 *
 * @module @dv/harness-ops
 */
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { RecentErrorRecord } from './types.ts'

/** The most failures retained for one session. */
export const MAX_ERRORS_PER_SESSION = 100

/** The most sessions retained; the least recently started is dropped first. */
export const MAX_TRACKED_SESSIONS = 32

/** The most in-flight tool calls remembered for naming a later failure. */
export const MAX_PENDING_CALLS = 200

/** The failures observed on the session publication, bounded per session. */
export class RecentErrors {
  private readonly sessions = new Map<string, RecentErrorRecord[]>()
  private readonly pending = new Map<string, { name: string }>()

  /**
   * Observe one session event. A failed turn, a failed tool call, and the tool call that names a later failure are the
   * only events retained.
   * @param session - the session id.
   * @param event - the appended event.
   */
  record(session: string, event: SessionEvent): void {
    if (event.type === 'tool/call') {
      this.remember(session, event.data.callId, event.data.name)
      return
    }
    if (event.type !== 'turn/end' && event.type !== 'tool/result') return
    const record = this.failure(session, event)
    if (record === undefined) return
    const errors = this.sessions.get(session)
    if (errors === undefined) {
      this.evictSession()
      this.sessions.set(session, [record])
      return
    }
    errors.push(record)
    if (errors.length > MAX_ERRORS_PER_SESSION) errors.splice(0, errors.length - MAX_ERRORS_PER_SESSION)
  }

  /**
   * Read a session's most recent failures.
   * @param session - the session id.
   * @param limit - the most records to return.
   * @returns the newest records first, and the total the buffer holds.
   */
  read(session: string, limit: number): { errors: RecentErrorRecord[]; total: number } {
    const errors = this.sessions.get(session) ?? []
    const start = Math.max(0, errors.length - limit)
    return { errors: errors.slice(start).reverse(), total: errors.length }
  }

  /**
   * Forget one session's failures and its in-flight call names.
   * @param session - the session id.
   */
  forget(session: string): void {
    this.sessions.delete(session)
    const prefix = `${session}:`
    for (const key of [...this.pending.keys()]) {
      if (key.startsWith(prefix)) this.pending.delete(key)
    }
  }

  /** Remember the name of one in-flight tool call, bounded by insertion order. */
  private remember(session: string, callId: string, name: string): void {
    if (this.pending.size >= MAX_PENDING_CALLS) {
      for (const oldest of this.pending.keys()) {
        this.pending.delete(oldest)
        break
      }
    }
    this.pending.set(`${session}:${callId}`, { name })
  }

  /** Turn one event into a failure record, consuming the call name of a tool result. */
  private failure(session: string, event: SessionEvent<'turn/end' | 'tool/result'>): RecentErrorRecord | undefined {
    if (event.type === 'turn/end') {
      if (event.data.reason.kind !== 'error') return undefined
      const error = event.data.reason.error
      return { seq: event.seq, time: event.time, kind: 'turn', turn: event.data.turn, code: error.code, message: error.message }
    }
    const key = `${session}:${event.data.message.toolCallId}`
    const pending = this.pending.get(key)
    this.pending.delete(key)
    if (event.data.error === undefined) return undefined
    const error = event.data.error
    return {
      seq: event.seq,
      time: event.time,
      kind: 'tool',
      turn: event.data.turn,
      step: event.data.step,
      ...pending === undefined ? {} : { name: pending.name },
      code: error.code,
      message: error.reason ?? error.name,
    }
  }

  /** Drop the least recently started session when the tracked-session bound is reached. */
  private evictSession(): void {
    if (this.sessions.size < MAX_TRACKED_SESSIONS) return
    for (const oldest of this.sessions.keys()) {
      this.sessions.delete(oldest)
      return
    }
  }
}
