/**
 * The external-harness conversation operator: a thin Agent whose every turn is
 * produced by a registered {@link ExternalHarnessProvider}. It opens durable
 * turn/step boundaries, appends the user message, runs one provider turn,
 * maps the provider's normalized events onto ordinary Session events and live
 * assistant frames, and closes every terminal path with an explicit reason.
 *
 * @module @deepseek-ai/dsh-operator-external/agent
 */

import type { Context } from '@deepseek-ai/cordis'
import type {
  Agent,
  AgentCancelCause,
  AgentEventDispatch,
  AgentOptions,
  AgentStatus,
  CancelOptions,
  Inbox,
  InboxTarget,
} from '@deepseek-ai/dsh-agent'
import { agentEvents } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {
  ExternalHarnessEvent,
  ExternalHarnessPermissionMode,
  ExternalHarnessProvider,
  ExternalHarnessRun,
  ExternalHarnessSpec,
} from '@deepseek-ai/dsh-external-harness'
import { createAssistantMessage, createToolResultMessage, errorChain } from '@deepseek-ai/dsh-llm'
import type { LlmFailure, MessageId, ToolCallId, UserMessage } from '@deepseek-ai/dsh-llm'
import { createScope } from '@deepseek-ai/dsh-scope'
import type { Scope } from '@deepseek-ai/dsh-scope'
import type { Session, SessionId, TurnEndReason } from '@deepseek-ai/dsh-session'
// Side-effect type import: declaration-merges `ctx.approval` used by the approval bridge.
import type {} from '@deepseek-ai/dsh-user-approval'
import { loggedToolCall } from './exposure.ts'
import { harnessNoteMessage } from './harness-note.ts'
import { OperatorStreamAttempt } from './stream.ts'
import type { McpExposure, McpGrant } from './types.ts'

/** Tool identity carried while its call has no recorded result. */
interface OpenToolCall {
  /** Recorded `tool/call` name. */
  readonly name: string
  /** The harness's own tool name, when it differs from the recorded name. */
  readonly harnessTool?: string
}

/** Mutable per-turn results collected from the provider's event stream. */
interface DriveState {
  /** Terminal harness error text, when the harness reported one. */
  failure: string | undefined
  /** Token accounting the harness reported for the turn. */
  usage: { readonly inputTokens: number; readonly outputTokens: number } | undefined
}

type Phase =
  | { kind: 'idle'; lastTurn: number }
  | { kind: 'maintenance'; abort: AbortController; lastTurn: number; wakeRequested: boolean }
  | {
    kind: 'running'
    abort: AbortController
    lastTurn: number
    turn: number
    step: number
    wakeRequested: boolean
  }

/** The process-local permission level an operator requests from its provider. */
export type { ExternalHarnessPermissionMode } from '@deepseek-ai/dsh-external-harness'

/** Where the hosting harness runs from and where its state lives, named in the first-turn note. */
export interface HarnessLocation {
  /** The harness install or repository root. */
  readonly root: string
  /** The harness state directory (`DSH_HOME`). */
  readonly home: string
}

/** Read the cancellation cause a loop-owned turn signal carries, when aborted. */
function abortedCause(signal: AbortSignal): AgentCancelCause | undefined {
  if (!signal.aborted) return undefined
  // `cancel()` is the only aborter of the signals this operator owns.
  const cause = signal.reason as AgentCancelCause
  switch (cause.kind) {
    case 'user':
    case 'parent':
    case 'disposed':
      return { kind: cause.kind }
    case 'hook':
      return { kind: 'hook', reason: cause.reason }
  }
}

/** Flatten any thrown value into the structured failure a `turn/end` records. */
function failureOf(error: unknown): LlmFailure {
  return { message: errorChain(error), code: 'EXTERNAL_HARNESS' }
}

/** Join one user message's text blocks into the provider prompt. */
function promptText(message: UserMessage): string {
  return message.content
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('')
}

/** Serialize raw harness tool input for the durable `tool/call` argument string. */
function toolArguments(input: unknown): string {
  // JSON.stringify returns undefined for the values JSON cannot represent.
  const serialized = JSON.stringify(input) as string | undefined
  return serialized ?? 'null'
}

/**
 * Build the `tool/result` meta of one harness tool call. `harnessTool` keeps
 * the name the harness model called when the recorded `tool/call` names the
 * deployment tool instead.
 */
function resultMeta(call: OpenToolCall | undefined): { externalHarness: true; harnessTool?: string } {
  return call?.harnessTool === undefined ? { externalHarness: true } : { externalHarness: true, harnessTool: call.harnessTool }
}

/** Plain in-memory pending-message lists owned by one operator agent. */
export class OperatorInbox implements Inbox {
  private nextTurnList: UserMessage[] = []
  private nextStepList: UserMessage[] = []

  /** Prompts awaiting individual turns. */
  get nextTurn(): readonly UserMessage[] { return this.nextTurnList }
  /** Input awaiting the next step boundary. */
  get nextStep(): readonly UserMessage[] { return this.nextStepList }

  /** Whether any message is pending. */
  get hasPending(): boolean { return this.nextTurnList.length > 0 || this.nextStepList.length > 0 }

  /** Durably cancel all pending input, clearing next-step before next-turn. */
  clear(): void {
    this.nextStepList = []
    this.nextTurnList = []
  }

  /**
   * Append one message to a pending list.
   * @param target - pending list to extend.
   * @param message - message to append.
   */
  append(target: InboxTarget, message: UserMessage): void {
    this.list(target).push(message)
  }

  /**
   * Prepend one message to a pending list.
   * @param target - pending list to extend.
   * @param message - message to prepend.
   */
  prepend(target: InboxTarget, message: UserMessage): void {
    this.list(target).unshift(message)
  }

  /**
   * Replace one pending message in place.
   * @param messageId - identity of the pending message to replace.
   * @param newMessage - replacement message.
   * @returns whether the message was still pending.
   */
  replace(messageId: MessageId, newMessage: UserMessage): boolean {
    for (const list of [this.nextTurnList, this.nextStepList]) {
      const index = list.findIndex(message => message.id === messageId)
      if (index !== -1) {
        list[index] = newMessage
        return true
      }
    }
    return false
  }

  /**
   * Remove one pending message.
   * @param messageId - identity of the pending message to remove.
   * @returns whether the message was still pending.
   */
  remove(messageId: MessageId): boolean {
    for (const list of [this.nextTurnList, this.nextStepList]) {
      const index = list.findIndex(message => message.id === messageId)
      if (index !== -1) {
        list.splice(index, 1)
        return true
      }
    }
    return false
  }

  /**
   * Apply standard splice semantics to a pending list.
   * @param target - pending list to mutate.
   * @param start - splice position.
   * @param deleteCount - maximum number of messages to remove.
   * @param inserted - messages to insert at the resolved position.
   * @returns messages removed by the splice.
   */
  splice(target: InboxTarget, start: number, deleteCount: number, inserted: UserMessage[]): UserMessage[] {
    return this.list(target).splice(start, deleteCount, ...inserted)
  }

  /** Remove and return every pending message for the next turn, preferring next-turn work. */
  claim(): UserMessage[] {
    if (this.nextTurnList.length > 0) return this.take(this.nextTurnList, 'next-turn')
    return this.take(this.nextStepList, 'next-step')
  }

  private take(list: UserMessage[], target: InboxTarget): UserMessage[] {
    const messages = [...list]
    if (target === 'next-turn') this.nextTurnList = []
    else this.nextStepList = []
    return messages
  }

  private list(target: InboxTarget): UserMessage[] {
    return target === 'next-turn' ? this.nextTurnList : this.nextStepList
  }
}

/** Initial durable state a resumed or seeded operator continues from. */
export interface OperatorInitialState {
  /** Turn number of the last `turn/start` in the seed log, or 0. */
  readonly lastTurn: number
  /** Native harness thread id recorded for this provider, when one exists. */
  readonly nativeId?: string
}

/** One Session's operator driver over a registered external harness provider. */
export class OperatorAgent implements Agent {
  readonly inbox: OperatorInbox
  readonly scope: Scope
  readonly ctx: Context
  private phase: Phase
  private activityDone: Promise<void> = Promise.resolve()
  private readonly dispatch: AgentEventDispatch
  private attemptCounter = 0
  private nativeId: string | undefined
  private mcpGrant: McpGrant | undefined
  private readonly openTools = new Map<string, OpenToolCall>()
  private turnStarted: PromiseWithResolvers<boolean> | undefined

  /**
   * @param runtimeCtx - operator plugin context that owns the scoped world.
   * @param id - shared agent/session identity.
   * @param options - per-agent options carried by the runtime contract.
   * @param session - the live durable session this operator drives.
   * @param provider - the external harness provider backing this conversation.
   * @param permissionMode - the process-local permission level passed to each run.
   * @param exposure - the tool filter and direct-listing predicate of this agent's MCP grant.
   * @param location - the harness root and state directory the first-turn note names.
   * @param initial - resumed turn number and recorded native thread id.
   */
  constructor(
    private readonly runtimeCtx: Context,
    readonly id: SessionId,
    readonly options: AgentOptions,
    readonly session: Session,
    private readonly provider: ExternalHarnessProvider,
    private readonly permissionMode: ExternalHarnessPermissionMode,
    private readonly exposure: McpExposure,
    private readonly location: HarnessLocation,
    initial: OperatorInitialState,
  ) {
    this.dispatch = agentEvents(runtimeCtx, this)
    this.scope = createScope(runtimeCtx, this)
    this.ctx = this.scope.ctx
    this.phase = { kind: 'idle', lastTurn: initial.lastTurn }
    this.nativeId = initial.nativeId
    this.inbox = new OperatorInbox()
  }

  /** Whether a turn or maintenance task currently owns this agent. */
  get status(): AgentStatus {
    return this.phase.kind === 'idle' ? 'idle' : 'running'
  }

  /**
   * Route identified input to an inbox boundary and optionally wake the driver.
   * @param message - identified content and the source that supplied it.
   * @param target - the preferred next-turn or next-step inbox boundary.
   * @param wakeup - whether delivery may wake the driver.
   */
  send(message: UserMessage, target: InboxTarget, wakeup: boolean): void {
    const wakingAfterAbort = wakeup && this.phase.kind === 'running' && this.phase.abort.signal.aborted
    this.inbox.append(wakingAfterAbort ? 'next-turn' : target, message)
    if (wakeup) this.wakeDriver(wakingAfterAbort)
  }

  /**
   * Queue an ordinary follow-up turn and wake the driver.
   * @param message - identified prompt content and the source that supplied it.
   */
  followup(message: UserMessage): void {
    this.send(message, 'next-turn', true)
  }

  /**
   * Submit steering for the nearest step. An idle driver starts a turn.
   * @param message - identified steering content and the source that supplied it.
   */
  steer(message: UserMessage): void {
    this.send(message, 'next-step', true)
  }

  /**
   * Queue model-facing context for the next step without waking the driver.
   * @param message - identified injected context and the source that supplied it.
   */
  inject(message: UserMessage): void {
    this.send(message, 'next-step', false)
  }

  /**
   * Clear pending work unless `keepInbox` and abort the active turn.
   * @param cause - the stable caller intent carried by the active operation signal.
   * @param options - cancellation options; `keepInbox` preserves pending work.
   */
  cancel(cause: AgentCancelCause, options: CancelOptions = {}): void {
    if (!options.keepInbox) {
      this.inbox.clear()
      if (this.phase.kind === 'running') this.phase.wakeRequested = false
    }
    if (this.phase.kind !== 'idle') this.phase.abort.abort(cause)
  }

  /**
   * Run one non-turn maintenance task from the true idle phase.
   * @param task - operation whose fulfillment or rejection is preserved.
   * @returns the task promise.
   */
  runMaintenance<T>(task: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.phase.kind !== 'idle') throw new Error(`agent "${this.id}" already has active work`)
    const done = Promise.withResolvers<void>()
    const maintenance: Phase = {
      kind: 'maintenance',
      abort: new AbortController(),
      lastTurn: this.phase.lastTurn,
      wakeRequested: false,
    }
    this.setPhase(maintenance)
    this.activityDone = done.promise
    return (async () => {
      try {
        return await task(maintenance.abort.signal)
      } finally {
        this.setPhase({ kind: 'idle', lastTurn: maintenance.lastTurn })
        const cause = abortedCause(maintenance.abort.signal)
        if (cause?.kind !== 'disposed' && maintenance.wakeRequested && this.inbox.hasPending) this.wakeDriver()
        done.resolve()
      }
    })()
  }

  /** Resolve once no turn or maintenance activity remains. */
  async whenIdle(): Promise<void> {
    let activity: Promise<void>
    do {
      await (activity = this.activityDone)
    } while (activity !== this.activityDone)
  }

  /** Release the MCP grant this agent minted, when one exists. */
  revokeMcpGrant(): void {
    this.mcpGrant?.revoke()
    this.mcpGrant = undefined
  }

  /** Commit a phase and publish its externally visible status transition. */
  private setPhase(next: Phase): void {
    this.phase = next
    this.dispatch.emit('agent/status', { status: this.status })
  }

  /** Start one driver, or latch its wake behind maintenance or an aborted activity. */
  private wakeDriver(wakeAfterAbort = false): void {
    if (this.phase.kind !== 'idle') {
      const reason = abortedCause(this.phase.abort.signal)
      if (reason?.kind !== 'disposed' && (this.phase.kind === 'maintenance' || wakeAfterAbort)) {
        this.phase.wakeRequested = true
      }
      return
    }
    const driver = Promise.withResolvers<void>()
    this.activityDone = driver.promise
    this.setPhase({
      kind: 'running',
      abort: new AbortController(),
      lastTurn: this.phase.lastTurn,
      turn: this.phase.lastTurn,
      step: 0,
      wakeRequested: false,
    })
    this.runtimeCtx.agents.withInitiator(this, () => this.kick()).then(driver.resolve, driver.reject)
  }

  private async kick(): Promise<void> {
    try {
      while (await this.runOneTurn()) {}
    } catch {
      // Reported failures and cancellation are contained at the driver boundary.
    } finally {
      /* v8 ignore next -- kick() is only entered with a running phase. */
      if (this.phase.kind === 'running') {
        const { turn, wakeRequested } = this.phase
        this.setPhase({ kind: 'idle', lastTurn: turn })
        /* v8 ignore next -- a wake that arrives after the last claimed turn is replayed by the driver loop. */
        if (wakeRequested && this.inbox.hasPending) this.wakeDriver()
      }
    }
  }

  /** Open one turn over the next claimed message batch and close it with its reason. */
  private async runOneTurn(): Promise<boolean> {
    /* v8 ignore next 3 -- only kick() calls this, and only while it holds the running phase. */
    if (this.phase.kind !== 'running') {
      throw new Error(`agent "${this.id}": turn without driver reservation`)
    }
    const phase = this.phase
    const { signal } = phase.abort
    signal.throwIfAborted()
    const claimed = this.inbox.claim()
    /* v8 ignore next -- a wake always precedes the claim, so the batch is non-empty outside a cancel race. */
    if (claimed.length === 0) return false
    const turn = phase.lastTurn + 1
    // A conversation's first native turn opens with the logged harness note, so the harness sees it exactly once.
    const messages = turn === 1 && this.nativeId === undefined
      ? [harnessNoteMessage(this.location.root, this.location.home), ...claimed]
      : claimed
    const step = phase.step + 1
    this.session.append('turn/start', { turn })
    phase.turn = turn
    phase.lastTurn = turn
    phase.step = step
    for (const message of messages) {
      this.session.append('user/message', message, { surfaceOp: 'append' })
    }
    this.session.append('step/start', { turn, step })
    let reason: TurnEndReason = { kind: 'completed' }
    try {
      reason = await this.drive(turn, step, messages, signal)
    } catch (error: unknown) {
      const cause = abortedCause(signal)
      if (cause !== undefined) {
        reason = { kind: 'aborted', reason: cause }
      } else {
        reason = { kind: 'error', error: failureOf(error) }
        this.dispatch.emit('agent/error', { turn, step, error })
      }
    } finally {
      this.settleOpenTools(turn, step)
      this.session.append('step/end', { turn, step })
      this.session.append('turn/end', { turn, reason })
    }
    if (!this.inbox.hasPending) return false
    phase.abort = new AbortController()
    phase.wakeRequested = false
    phase.step = 0
    return true
  }

  /** Drive one provider turn and settle its assistant stream. */
  private async drive(
    turn: number,
    step: number,
    messages: UserMessage[],
    signal: AbortSignal,
  ): Promise<TurnEndReason> {
    const cwd = this.session.header.cwd
    if (cwd === undefined) {
      throw new Error(`agent "${this.id}" cannot start an external harness without a Session cwd`)
    }
    const attempt = new OperatorStreamAttempt(
      this.id,
      ++this.attemptCounter,
      turn,
      step,
      (frame) => { this.dispatch.emit('agent/assistant-stream', { frame }) },
    )
    const grant = this.openMcpGrant()
    const spec: ExternalHarnessSpec = {
      sessionId: this.id,
      cwd,
      prompt: messages.map(promptText).join('\n\n'),
      ...this.nativeId === undefined ? {} : { resumeId: this.nativeId },
      permissionMode: this.permissionMode,
      mcp: grant === undefined
        ? null
        : { name: this.provider.name, url: grant.url, headers: grant.headers },
      signal,
      approve: request => this.approve(request, signal),
    }
    const run = await this.provider.start(spec)
    const started = Promise.withResolvers<boolean>()
    const ended = Promise.withResolvers<void>()
    this.turnStarted = started
    const interruptWatcher = this.watchInterrupt(run, started.promise, ended.promise, signal)
    const state: DriveState = { failure: undefined, usage: undefined }
    try {
      attempt.start()
      for await (const event of run.events) {
        this.handleEvent(event, turn, step, attempt, state)
      }
    } finally {
      started.resolve(false)
      ended.resolve()
      this.turnStarted = undefined
      await interruptWatcher
      await run.dispose()
    }
    return this.settleTurn(turn, step, attempt, state, signal)
  }

  /** Resolve after the abort signal or the run's completion, then interrupt the harness. */
  private watchInterrupt(
    run: ExternalHarnessRun,
    started: Promise<boolean>,
    ended: Promise<void>,
    signal: AbortSignal,
  ): Promise<void> {
    const aborted = Promise.withResolvers<void>()
    const onAbort = (): void => { aborted.resolve() }
    if (signal.aborted) aborted.resolve()
    else signal.addEventListener('abort', onAbort, { once: true })
    return (async () => {
      try {
        await Promise.race([aborted.promise, ended])
        if (!signal.aborted) return
        await started
        await run.interrupt()
      } finally {
        signal.removeEventListener('abort', onAbort)
      }
    })()
  }

  /** Map one normalized provider event onto durable Session events and live frames. */
  private handleEvent(
    event: ExternalHarnessEvent,
    turn: number,
    step: number,
    attempt: OperatorStreamAttempt,
    state: DriveState,
  ): void {
    switch (event.type) {
      case 'turn-started':
        if (event.nativeId !== undefined) this.recordNativeId(event.nativeId)
        this.turnStarted?.resolve(true)
        return
      case 'text-delta':
      case 'message':
        attempt.pushText(event.text)
        return
      case 'reasoning-delta':
        attempt.pushReasoning(event.text)
        return
      case 'tool-call': {
        const call = loggedToolCall(event)
        this.openTools.set(event.callId, call.name === event.name ? { name: call.name } : { name: call.name, harnessTool: event.name })
        this.session.append('tool/call', {
          turn,
          step,
          callId: brandString<ToolCallId>(event.callId),
          name: call.name,
          arguments: toolArguments(call.input),
        })
        return
      }
      case 'tool-result': {
        const open = this.openTools.get(event.callId)
        this.openTools.delete(event.callId)
        this.session.append('tool/result', {
          turn,
          step,
          message: createToolResultMessage({
            callId: brandString<ToolCallId>(event.callId),
            content: [{ type: 'text', text: event.output }],
            isError: event.isError,
          }),
          ...event.isError ? { error: { name: open?.name ?? 'external-tool', code: 'EXTERNAL_HARNESS_TOOL' } } : {},
          meta: resultMeta(open),
        }, { surfaceOp: 'append' })
        return
      }
      case 'turn-completed':
        state.usage = event.usage
        return
      case 'error':
        state.failure = event.message
        return
    }
  }

  /** Record a native thread id once, durably, when it changes. */
  private recordNativeId(nativeId: string): void {
    if (this.nativeId === nativeId) return
    this.nativeId = nativeId
    // The marker lets a runtime that does not declare this bookkeeping type skip it on read.
    this.session.append(
      'external-harness/native-session',
      { provider: this.provider.name, nativeId },
      { ignorable: true },
    )
  }

  /** Append the assistant settlement and derive the turn's terminal reason. */
  private settleTurn(
    turn: number,
    step: number,
    attempt: OperatorStreamAttempt,
    state: DriveState,
    signal: AbortSignal,
  ): TurnEndReason {
    if (signal.aborted) {
      const cause = abortedCause(signal)
      // abortedCause() returns a cause exactly when the signal is aborted.
      /* v8 ignore next -- signal.aborted is true, so a cause exists. */
      if (cause === undefined) throw new Error(`agent "${this.id}" aborted without a cause`)
      const blocks = attempt.interruptedBlocks()
      if (blocks.length > 0) {
        attempt.settle('assistant/message', () => this.session.append('assistant/message', {
          turn,
          step,
          message: createAssistantMessage({
            content: blocks,
            source: { provider: this.provider.name, model: this.provider.name },
          }),
          interrupted: true,
          ...state.usage === undefined ? {} : { usage: state.usage },
          stream: attempt.stream,
        }, { surfaceOp: 'append' }).seq)
      } else {
        attempt.settle('assistant/attempt', () => this.session.append('assistant/attempt', {
          turn,
          step,
          stream: attempt.stream,
        }).seq)
      }
      return { kind: 'aborted', reason: cause }
    }
    if (state.failure !== undefined) {
      attempt.settle('assistant/attempt', () => this.session.append('assistant/attempt', {
        turn,
        step,
        stream: attempt.stream,
      }).seq)
      const error = new Error(state.failure)
      this.dispatch.emit('agent/error', { turn, step, error })
      return { kind: 'error', error: { message: state.failure, code: 'EXTERNAL_HARNESS' } }
    }
    attempt.settle('assistant/message', () => this.session.append('assistant/message', {
      turn,
      step,
      message: createAssistantMessage({
        content: attempt.blocks(),
        source: { provider: this.provider.name, model: this.provider.name },
      }),
      ...state.usage === undefined ? {} : { usage: state.usage },
      stream: attempt.stream,
    }, { surfaceOp: 'append' }).seq)
    return { kind: 'completed' }
  }

  /** Close every tool call the harness left without a result. */
  private settleOpenTools(turn: number, step: number): void {
    for (const [callId, call] of this.openTools) {
      this.session.append('tool/result', {
        turn,
        step,
        message: createToolResultMessage({
          callId: brandString<ToolCallId>(callId),
          content: [{ type: 'text', text: 'The external harness ended the turn without reporting a result for this tool call.' }],
          isError: true,
        }),
        error: { name: call.name, code: 'EXTERNAL_HARNESS_UNSETTLED' },
        meta: resultMeta(call),
      }, { surfaceOp: 'append' })
    }
    this.openTools.clear()
  }

  /** Mint the MCP grant on first use; a missing host yields no grant. */
  private openMcpGrant(): McpGrant | undefined {
    if (this.mcpGrant !== undefined) return this.mcpGrant
    const host = this.ctx.get('mcpHost')
    if (host === undefined) return undefined
    const { allow, direct } = this.exposure
    this.mcpGrant = host.open({
      sessionId: this.id,
      name: this.provider.name,
      allow,
      ...direct === undefined ? {} : { direct },
    })
    return this.mcpGrant
  }

  /** Bridge one harness approval request onto the conversation approval service. */
  private async approve(
    request: { readonly tool: string; readonly reason?: string; readonly input?: unknown },
    signal: AbortSignal,
  ): Promise<'allow' | 'deny'> {
    const approval = this.ctx.get('approval')
    if (approval === undefined) return 'deny'
    const outcome = await approval.request({
      agent: this,
      toolName: request.tool,
      ...request.reason === undefined ? {} : { reason: request.reason },
      signal,
    })
    return outcome === 'allowed-once' ? 'allow' : 'deny'
  }
}
