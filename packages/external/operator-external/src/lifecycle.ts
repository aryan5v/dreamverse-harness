/**
 * Session lifecycle for an operator-owned conversation: create or restore the
 * durable Session, compose the operator around it, publish both registries,
 * and own the ordered teardown. Mirrors `dsh-agent-loop`'s transaction shape
 * without depending on it, so an operator deployment can omit the loop.
 *
 * @module @deepseek-ai/dsh-operator-external/lifecycle
 */

import type { Context } from '@deepseek-ai/cordis'
import type {
  AgentFactory,
  AgentHandle,
  CreateAgentOptions,
  ResumeAgentOptions,
  SessionStartSource,
} from '@deepseek-ai/dsh-agent'
import type { ExternalHarnessProvider } from '@deepseek-ai/dsh-external-harness'
import {
  SessionLogOffset,
  interruptedTurnClosers,
} from '@deepseek-ai/dsh-session'
import type { Session, SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type { SessionHandle } from '@deepseek-ai/dsh-session-persistence'
import { OperatorAgent } from './agent.ts'
import type { ExternalHarnessPermissionMode, HarnessLocation, OperatorInitialState } from './agent.ts'
import type { McpExposure } from './types.ts'

/** One Session's owned write handle plus the count of events already stored through it. */
interface StoredSession {
  readonly handle: SessionHandle
  storedCount: number
}

/** Immutable inputs shared by every conversation this operator drives. */
export interface OperatorRuntime {
  /** Operator plugin context that owns scoped registrations and service lookup. */
  readonly ctx: Context
  /** The external harness provider backing these conversations. */
  readonly provider: ExternalHarnessProvider
  /** Process-local permission level passed to every provider run. */
  readonly permissionMode: ExternalHarnessPermissionMode
  /** Tool filter and direct-listing predicate of every MCP grant. */
  readonly exposure: McpExposure
  /** The harness root and state directory every conversation's first-turn note names. */
  readonly location: HarnessLocation
}

/**
 * Build the keyed Agent factory one provider registers with
 * `ctx.agents.registerOperator`.
 * @param runtime - operator context, provider, permission level, MCP tool exposure, and harness location.
 * @returns the factory that creates and resumes this provider's conversations.
 */
export function createOperatorFactory(runtime: OperatorRuntime): AgentFactory {
  return {
    createAgent: (ownerCtx, options) => createOperatorAgent(runtime, ownerCtx, options),
    resume: (ownerCtx, options) => resumeOperatorAgent(runtime, ownerCtx, options),
  }
}

/** Derive the resumed turn number and native thread id from a durable event seed. */
function nativeThreadState(
  events: readonly SessionEvent[] | undefined,
  provider: string,
): OperatorInitialState {
  let lastTurn = 0
  let nativeId: string | undefined
  for (const event of events ?? []) {
    if (event.type === 'turn/start') lastTurn = Math.max(lastTurn, event.data.turn)
    else if (event.type === 'external-harness/native-session' && event.data.provider === provider) {
      nativeId = event.data.nativeId
    }
  }
  return nativeId === undefined ? { lastTurn } : { lastTurn, nativeId }
}

/** Take write ownership of a fresh session when a persistence backend is mounted. */
async function createStoredSession(ctx: Context, session: Session): Promise<StoredSession | undefined> {
  const persistence = ctx.get('sessionPersistence')
  if (persistence === undefined) return undefined
  const handle = await persistence.create(session.header, {
    inheritedEventCount: session.inheritedEventCount,
  })
  return { handle, storedCount: 0 }
}

/** Durably store the session's constructor seed, which never re-emits through `session/event`. */
async function appendUnstoredSuffix(stored: StoredSession | undefined, session: Session): Promise<void> {
  if (stored === undefined) return
  // oxlint-disable-next-line typescript/no-deprecated -- reads the seed suffix the create/restore transaction already holds.
  const suffix = session.snapshotEvents(SessionLogOffset(stored.storedCount))
  if (suffix.length > 0) await stored.handle.append(suffix)
  stored.storedCount += suffix.length
}

/** Create one operator conversation on a caller-supplied session id. */
async function createOperatorAgent(
  runtime: OperatorRuntime,
  ownerCtx: Context,
  options: CreateAgentOptions,
): Promise<AgentHandle> {
  const session = runtime.ctx.sessions.prepare(options.sessionId, {
    ...options.seed === undefined ? {} : { seed: options.seed },
    /* v8 ignore next -- operator routing always supplies Session meta (the agentPreset that selected this factory). */
    ...options.meta === undefined ? {} : { meta: options.meta },
    ...options.inheritedEventCount === undefined ? {} : { inheritedEventCount: options.inheritedEventCount },
  })
  const stored = await createStoredSession(runtime.ctx, session)
  return publish(
    runtime,
    ownerCtx,
    options,
    session,
    stored,
    'startup',
    nativeThreadState(options.seed, runtime.provider.name),
  )
}

/** Load a persisted operator conversation and resume its native thread. */
async function resumeOperatorAgent(
  runtime: OperatorRuntime,
  ownerCtx: Context,
  options: ResumeAgentOptions,
): Promise<AgentHandle> {
  const ctx = runtime.ctx
  const persistence = ctx.get('sessionPersistence')
  if (persistence === undefined) {
    throw new Error('cannot resume: session persistence is not configured (load a dsh-session-persistence backend)')
  }
  const id = options.resumeSessionId
  const handle = await persistence.open(id, 'write')
  try {
    const coldRead = await handle.read(0, undefined)
    const persisted = coldRead.events
    const closers = interruptedTurnClosers(persisted)
    if (closers.length > 0) await handle.append(closers)
    const session = ctx.sessions.prepare(id, {
      seed: [...persisted, ...closers],
      meta: structuredClone(handle.header),
      inheritedEventCount: handle.inheritedEventCount,
      eventState: coldRead.eventState,
    })
    const stored: StoredSession = { handle, storedCount: persisted.length + closers.length }
    await appendUnstoredSuffix(stored, session)
    const initial = nativeThreadState(persisted, runtime.provider.name)
    return await publish(runtime, ownerCtx, options, session, stored, 'resume', initial)
  } catch (error: unknown) {
    /* v8 ignore next -- handle.close() is idempotent; a closed handle does not reject here. */
    await handle.close().catch(() => {})
    throw error
  }
}

/** Compose the operator around a prepared session, run setup, and publish both registries. */
async function publish(
  runtime: OperatorRuntime,
  ownerCtx: Context,
  options: CreateAgentOptions | ResumeAgentOptions,
  session: Session,
  stored: StoredSession | undefined,
  source: SessionStartSource,
  initial: OperatorInitialState = { lastTurn: 0 },
): Promise<AgentHandle> {
  const ctx = runtime.ctx
  const id: SessionId = session.id
  const agent = new OperatorAgent(
    ctx,
    id,
    options.agentOptions ?? {},
    session,
    runtime.provider,
    runtime.permissionMode,
    runtime.exposure,
    runtime.location,
    initial,
  )
  const ownerAbort = new AbortController()
  let detachSession: (() => void) | undefined
  let detachAgent: (() => void) | undefined
  /* v8 ignore next -- overwritten by the owner-effect registration below before any dispose can call it. */
  let unfollowOwner: () => void | Promise<void> = () => {}
  let disposing: Promise<void> | undefined
  // Reverse teardown, memoized so every racing owner awaits one quiescence:
  // stop the driver, revoke the grant, unwind the scope, close the write path,
  // leave both registries, and release the owner effect.
  const dispose = (ownerTriggered = false): Promise<void> => (disposing ??= (async () => {
    ownerAbort.abort(new Error(`agent "${id}" lifecycle disposed`))
    const failures: unknown[] = []
    try {
      agent.cancel({ kind: 'disposed' })
      await agent.whenIdle()
      agent.revokeMcpGrant()
      await agent.scope.dispose()
    } catch (error: unknown) {
      /* v8 ignore next -- a failing teardown is collected and rethrown after every cleanup step. */
      failures.push(error)
    }
    try {
      await stored?.handle.close()
    } catch (error: unknown) {
      /* v8 ignore next -- a failing close is collected and rethrown after every cleanup step. */
      failures.push(error)
    }
    try {
      detachAgent?.()
      detachSession?.()
    } finally {
      if (!ownerTriggered) await unfollowOwner()
    }
    /* v8 ignore start -- no exercised path fails disposal; the aggregate preserves racing teardown failures. */
    if (failures.length === 1) throw failures[0]
    if (failures.length > 1) throw new AggregateError(failures, `agent "${id}" disposal failed`)
    /* v8 ignore stop */
  })())
  try {
    unfollowOwner = ownerCtx.effect(function* () {
      yield agent.scope.rawDispose
      yield () => { if (disposing === undefined) return dispose(true) }
    }, `operatorExternal.lifecycle(${id})`)
    const commit = await options.setup?.(agent.ctx, agent)
    commit?.commit()
    await appendUnstoredSuffix(stored, session)
    detachSession = ctx.sessions.enter(session)
    detachAgent = ctx.agents.enter(agent, options.parentAgent)
    ctx.sessions.announce(session)
    await ctx.agents.announce(agent, source, ownerAbort.signal)
    return { agent, dispose }
  } catch (error: unknown) {
    // Rollback swallows a disposal rejection: the setup failure is primary.
    /* v8 ignore next -- rollback contains a failing disposal instead of masking the setup error. */
    await dispose().catch(() => {})
    throw error
  }
}
