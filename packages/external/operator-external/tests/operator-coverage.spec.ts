import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import AgentRegistry, { agentPresetForOperator } from '@deepseek-ai/dsh-agent'
import type { Agent, AgentHandle, AssistantStreamFrame } from '@deepseek-ai/dsh-agent'
import ExternalHarnessService from '@deepseek-ai/dsh-external-harness'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import * as OperatorPlugin from '../src/index.ts'
import { OperatorStreamAttempt } from '../src/stream.ts'
import { ManualProvider } from './fake-provider.ts'

const OPERATOR = 'claude-code'

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

/** Build a user message with one text block. */
function userMessage(text: string): UserMessage {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

interface Harness {
  readonly ctx: Context
  readonly provider: ManualProvider
}

async function mount(options: { persistent?: string } = {}): Promise<Harness> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(AgentRegistry)
  if (options.persistent !== undefined) {
    await ctx.plugin(JsonlSessionPersistence, { root: options.persistent })
  }
  await ctx.plugin(ExternalHarnessService)
  const provider = new ManualProvider(OPERATOR)
  ctx.externalHarness.registerProvider(provider)
  await ctx.plugin(OperatorPlugin, { permissionMode: 'supervised', toolExposure: 'deferred', directTools: [] })
  return { ctx, provider }
}

function createAgent(ctx: Context, sessionId = 'session-1'): Promise<AgentHandle> {
  return ctx.agents.create({
    sessionId: SessionId(sessionId),
    meta: { cwd: '/tmp/project', agentPreset: agentPresetForOperator(OPERATOR) },
  })
}

function eventsOf(agent: Agent): readonly SessionEvent[] {
  return agent.session.snapshotEvents()
}

function turnsOf(agent: Agent): number[] {
  return eventsOf(agent)
    .filter(event => event.type === 'turn/start')
    .map(event => event.data.turn)
}

describe('operator event mapping edge cases', () => {
  it('serializes absent tool input as null and settles a result for an unseen call', async () => {
    const { ctx, provider } = await mount()
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('hello'))
    const run = await provider.nextRun()
    run.emit({ type: 'tool-call', callId: 'c1', name: 'Bash', input: undefined })
    run.emit({ type: 'tool-result', callId: 'ghost', output: 'boom', isError: true })
    run.emit({ type: 'turn-completed' })
    run.finish()
    await handle.agent.whenIdle()

    const call = eventsOf(handle.agent).find(event => event.type === 'tool/call')
    expect(call?.data.arguments).toBe('null')
    const result = eventsOf(handle.agent).find(event => event.type === 'tool/result')
    expect(result?.data).toMatchObject({ error: { name: 'external-tool', code: 'EXTERNAL_HARNESS_TOOL' } })
    await handle.dispose()
  })

  it('accepts a non-streaming message event and a turn-started without a native id', async () => {
    const { ctx, provider } = await mount()
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('hello'))
    const run = await provider.nextRun()
    run.emit({ type: 'turn-started' })
    run.emit({ type: 'message', text: 'whole message' })
    run.emit({ type: 'turn-completed' })
    run.finish()
    await handle.agent.whenIdle()

    const assistant = eventsOf(handle.agent).find(event => event.type === 'assistant/message')
    expect(assistant?.data.message.content).toEqual([{ type: 'text', text: 'whole message' }])
    expect(eventsOf(handle.agent).some(event => event.type === 'external-harness/native-session')).toBe(false)
    await handle.dispose()
  })

  it('keeps a cancelled stream prefix with its reported usage', async () => {
    const { ctx, provider } = await mount()
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('hello'))
    const run = await provider.nextRun()
    run.emit({ type: 'turn-started', nativeId: 'n' })
    run.emit({ type: 'text-delta', text: 'partial' })
    run.emit({ type: 'turn-completed', usage: { inputTokens: 4, outputTokens: 5 } })
    handle.agent.cancel({ kind: 'user' })
    await handle.agent.whenIdle()

    const assistant = eventsOf(handle.agent).find(event => event.type === 'assistant/message')
    expect(assistant?.data).toMatchObject({ interrupted: true, usage: { inputTokens: 4, outputTokens: 5 } })
    await handle.dispose()
  })

  it('ends a turn with an error when the session has no cwd', async () => {
    const { ctx } = await mount()
    const handle = await ctx.agents.create({
      sessionId: SessionId('no-cwd'),
      meta: { agentPreset: agentPresetForOperator(OPERATOR) },
    })
    handle.agent.followup(userMessage('hello'))
    await handle.agent.whenIdle()
    const reason = eventsOf(handle.agent).at(-1)?.data
    expect(reason).toMatchObject({ reason: { kind: 'error' } })
    await handle.dispose()
  })
})

describe('operator inbox and cancellation edge cases', () => {
  it('runs a steer-only turn and an injected context', async () => {
    const { ctx, provider } = await mount()
    const handle = await createAgent(ctx)
    handle.agent.inject(userMessage('context'))
    handle.agent.steer(userMessage('steer'))
    const run = await provider.nextRun()
    run.emit({ type: 'turn-completed' })
    run.finish()
    await handle.agent.whenIdle()
    const messages = eventsOf(handle.agent).filter(event => event.type === 'user/message')
    // The first turn opens with the operator's harness note.
    expect(messages).toHaveLength(3)
    await handle.dispose()
  })

  it('runs every queued follow-up as its own turn', async () => {
    const { ctx, provider } = await mount()
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('one'))
    handle.agent.followup(userMessage('two'))
    const first = await provider.nextRun()
    first.emit({ type: 'turn-completed' })
    first.finish()
    const second = await provider.nextRun()
    second.emit({ type: 'turn-completed' })
    second.finish()
    await handle.agent.whenIdle()
    expect(turnsOf(handle.agent)).toEqual([1, 2])
    await handle.dispose()
  })

  it('preserves queued work when cancellation keeps the inbox', async () => {
    const { ctx, provider } = await mount()
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('one'))
    const first = await provider.nextRun()
    first.emit({ type: 'turn-started', nativeId: 'n' })
    handle.agent.inject(userMessage('kept'))
    handle.agent.cancel({ kind: 'user' }, { keepInbox: true })
    const second = await provider.nextRun()
    second.emit({ type: 'turn-completed' })
    second.finish()
    await handle.agent.whenIdle()
    expect(turnsOf(handle.agent)).toEqual([1, 2])
    await handle.dispose()
  })

  it('queues a follow-up sent while an aborted turn is still running', async () => {
    const { ctx, provider } = await mount()
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('one'))
    const first = await provider.nextRun()
    first.emit({ type: 'turn-started', nativeId: 'n' })
    handle.agent.cancel({ kind: 'user' })
    handle.agent.followup(userMessage('two'))
    const second = await provider.nextRun()
    second.emit({ type: 'turn-completed' })
    second.finish()
    await handle.agent.whenIdle()
    expect(turnsOf(handle.agent)).toEqual([1, 2])
    await handle.dispose()
  })

  it('does not latch a follow-up sent after a disposed cancellation', async () => {
    const { ctx, provider } = await mount()
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('one'))
    const first = await provider.nextRun()
    first.emit({ type: 'turn-started', nativeId: 'n' })
    handle.agent.cancel({ kind: 'disposed' })
    handle.agent.followup(userMessage('two'))
    const second = await provider.nextRun()
    second.emit({ type: 'turn-completed' })
    second.finish()
    await handle.agent.whenIdle()
    expect(turnsOf(handle.agent)).toEqual([1, 2])
    await handle.dispose()
  })

  it('maps an aborted provider start rejection onto the turn abort', async () => {
    const { ctx, provider } = await mount()
    provider.gateStart()
    provider.failNextStart = new Error('launch after abort')
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('hello'))
    await Promise.resolve()
    handle.agent.cancel({ kind: 'user' })
    provider.releaseStart()
    await handle.agent.whenIdle()
    expect(eventsOf(handle.agent).at(-1)?.data).toEqual({
      turn: 1,
      reason: { kind: 'aborted', reason: { kind: 'user' } },
    })
    await handle.dispose()
  })
})

describe('operator maintenance and MCP caching', () => {
  it('runs a turn queued while a maintenance task owns the agent', async () => {
    const { ctx, provider } = await mount()
    const handle = await createAgent(ctx)
    const gate = Promise.withResolvers<boolean>()
    const maintenance = handle.agent.runMaintenance(async () => {
      await gate.promise
      return 'done'
    })
    handle.agent.followup(userMessage('queued'))
    expect(handle.agent.inbox.nextTurn.length + handle.agent.inbox.nextStep.length).toBeGreaterThan(0)
    gate.resolve(true)
    await expect(maintenance).resolves.toBe('done')
    const run = await provider.nextRun()
    run.emit({ type: 'turn-completed' })
    run.finish()
    await handle.agent.whenIdle()
    await handle.dispose()
  })

  it('mints one MCP grant and reuses it across turns', async () => {
    const { ctx, provider } = await mount()
    const revoke = vi.fn()
    const open = vi.fn(() => ({ url: 'http://127.0.0.1:9/mcp', headers: {}, revoke }))
    ctx.provide('mcpHost', { open })
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('one'))
    const first = await provider.nextRun()
    first.emit({ type: 'turn-completed' })
    first.finish()
    handle.agent.followup(userMessage('two'))
    const second = await provider.nextRun()
    second.emit({ type: 'turn-completed' })
    second.finish()
    await handle.agent.whenIdle()
    expect(open).toHaveBeenCalledTimes(1)
    await handle.dispose()
    expect(revoke).toHaveBeenCalledTimes(1)
  })

  it('disposes a live operator through its owner fiber', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(ExternalHarnessService)
    ctx.externalHarness.registerProvider(new ManualProvider(OPERATOR))
    await ctx.plugin(OperatorPlugin, { permissionMode: 'supervised', toolExposure: 'deferred', directTools: [] })
    await createAgent(ctx)
    await ctx.fiber.dispose()
  })
})

describe('operator seeded and resumed sessions', () => {
  it('derives the turn counter and ignores another provider native id from a seed', async () => {
    const { ctx, provider } = await mount()
    const seed: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
      { type: 'turn/end', seq: SessionSeq(1), time: 2, data: { turn: 1, reason: { kind: 'completed' } } },
      {
        type: 'external-harness/native-session',
        seq: SessionSeq(2),
        time: 3,
        data: { provider: 'other-harness', nativeId: 'other-native' },
        ignorable: true,
      },
    ]
    const handle = await ctx.agents.create({
      sessionId: SessionId('seeded'),
      meta: { cwd: '/tmp/project', agentPreset: agentPresetForOperator(OPERATOR) },
      seed,
      inheritedEventCount: SessionLogOffset(0),
    })
    handle.agent.followup(userMessage('next'))
    const run = await provider.nextRun()
    expect(provider.specs[0]?.resumeId).toBeUndefined()
    run.emit({ type: 'turn-completed' })
    run.finish()
    await handle.agent.whenIdle()
    expect(turnsOf(handle.agent)).toEqual([1, 2])
    await handle.dispose()
  })

  it('resumes a session that recorded no native id', async () => {
    const root = await mkdtemp(join(tmpdir(), 'operator-no-native-'))
    dirs.push(root)
    const { ctx, provider } = await mount({ persistent: root })
    const detached = ctx.sessions.prepare(SessionId('plain'), { meta: { cwd: '/tmp/project' } })
    const handle = await ctx.sessionPersistence.create(detached.header)
    await handle.append([
      { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
      { type: 'turn/end', seq: SessionSeq(1), time: 2, data: { turn: 1, reason: { kind: 'completed' } } },
    ])
    await handle.close()

    const resumed = await ctx.agents.resume({
      resumeSessionId: SessionId('plain'),
      agentPreset: agentPresetForOperator(OPERATOR),
    })
    resumed.agent.followup(userMessage('again'))
    const run = await provider.nextRun()
    expect(provider.specs[0]?.resumeId).toBeUndefined()
    run.emit({ type: 'turn-completed' })
    run.finish()
    await resumed.agent.whenIdle()
    expect(turnsOf(resumed.agent)).toEqual([1, 2])
    await resumed.dispose()
  })

  it('closes the write handle when resume setup throws', async () => {
    const root = await mkdtemp(join(tmpdir(), 'operator-resume-fail-'))
    dirs.push(root)
    const { ctx } = await mount({ persistent: root })
    const detached = ctx.sessions.prepare(SessionId('resume-fail'), { meta: { cwd: '/tmp/project' } })
    const handle = await ctx.sessionPersistence.create(detached.header)
    await handle.append([
      { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
      { type: 'turn/end', seq: SessionSeq(1), time: 2, data: { turn: 1, reason: { kind: 'completed' } } },
    ])
    await handle.close()

    await expect(ctx.agents.resume({
      resumeSessionId: SessionId('resume-fail'),
      agentPreset: agentPresetForOperator(OPERATOR),
      setup: () => { throw new Error('resume setup boom') },
    })).rejects.toThrow('resume setup boom')
  })
})

describe('operator stream attempt', () => {
  it('publishes an abandonment frame when the durable append fails', () => {
    const frames: AssistantStreamFrame[] = []
    const attempt = new OperatorStreamAttempt(SessionId('s'), 1, 1, 1, (frame) => { frames.push(frame) })
    attempt.start()
    attempt.pushText('hello')
    attempt.pushReasoning('why')
    expect(attempt.blocks()).toEqual([
      { type: 'text', text: 'hello' },
      { type: 'reasoning', text: 'why' },
    ])
    expect(attempt.interruptedBlocks()).toEqual([
      { type: 'text', text: 'hello' },
      { type: 'reasoning', text: 'why' },
    ])
    expect(() => {
      attempt.settle('assistant/message', () => { throw new Error('append boom') })
    }).toThrow('append boom')
    expect(frames.at(-1)).toMatchObject({ type: 'end', outcome: { kind: 'abandoned' } })
  })
})
