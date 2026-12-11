import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import AgentRegistry, { agentPresetForOperator } from '@deepseek-ai/dsh-agent'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import ExternalHarnessService from '@deepseek-ai/dsh-external-harness'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionEventType } from '@deepseek-ai/dsh-session'
import JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import ApprovalService from '@deepseek-ai/dsh-user-approval'
import * as OperatorPlugin from '../src/index.ts'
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

/** Mount the operator plugin over one manual provider. */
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

/** Create one operator conversation at the standard identity. */
function createAgent(ctx: Context, sessionId = 'session-1'): Promise<AgentHandle> {
  return ctx.agents.create({
    sessionId: SessionId(sessionId),
    meta: { cwd: '/tmp/project', agentPreset: agentPresetForOperator(OPERATOR) },
  })
}

/** Read one session's committed events. */
function eventsOf(agent: Agent): readonly SessionEvent[] {
  return agent.session.snapshotEvents()
}

/** Read one session's committed event types. */
function typesOf(agent: Agent): SessionEventType[] {
  return eventsOf(agent).map(event => event.type)
}

/** Run one scripted turn to completion. */
async function runTurn(
  provider: ManualProvider,
  script: (run: Awaited<ReturnType<ManualProvider['nextRun']>>) => void,
): Promise<void> {
  const run = await provider.nextRun()
  script(run)
  run.finish()
}

describe('operator approvals', () => {
  it('allows a supervised tool call when the approval service grants it', async () => {
    const { ctx, provider } = await mount()
    await ctx.plugin(ApprovalService)
    ctx.on('approval/request', () => Promise.resolve('allowed-once'))
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('hello'))
    const run = await provider.nextRun()
    run.emit({ type: 'turn-started', nativeId: 'n' })
    await expect(provider.specs[0]?.approve({ tool: 'Bash', reason: 'needs to run' })).resolves.toBe('allow')
    run.emit({ type: 'turn-completed' })
    run.finish()
    await handle.agent.whenIdle()
    expect(typesOf(handle.agent)).toContain('approval/asked')
    expect(typesOf(handle.agent)).toContain('approval/decided')
    await handle.dispose()
  })

  it('denies a supervised tool call when the approval service rejects it', async () => {
    const { ctx, provider } = await mount()
    await ctx.plugin(ApprovalService)
    ctx.on('approval/request', () => Promise.resolve('rejected'))
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('hello'))
    const run = await provider.nextRun()
    run.emit({ type: 'turn-started', nativeId: 'n' })
    await expect(provider.specs[0]?.approve({ tool: 'Bash' })).resolves.toBe('deny')
    run.emit({ type: 'turn-completed' })
    run.finish()
    await handle.agent.whenIdle()
    await handle.dispose()
  })

  it('denies a supervised tool call when no approval service is mounted', async () => {
    const { ctx, provider } = await mount()
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('hello'))
    const run = await provider.nextRun()
    run.emit({ type: 'turn-started', nativeId: 'n' })
    await expect(provider.specs[0]?.approve({ tool: 'Bash' })).resolves.toBe('deny')
    run.emit({ type: 'turn-completed' })
    run.finish()
    await handle.agent.whenIdle()
    await handle.dispose()
  })
})

describe('operator cancellation', () => {
  it('waits for turn-started, interrupts, settles open tool calls, and ends aborted', async () => {
    const { ctx, provider } = await mount()
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('hello'))
    const run = await provider.nextRun()
    run.emit({ type: 'tool-call', callId: 'open-1', name: 'Bash', input: { command: 'sleep 100' } })
    handle.agent.cancel({ kind: 'user' })
    await Promise.resolve()
    expect(run.interruptCalls).toBe(0)
    run.emit({ type: 'turn-started', nativeId: 'n' })
    await handle.agent.whenIdle()

    expect(run.interruptCalls).toBe(1)
    expect(typesOf(handle.agent)).toEqual([
      'turn/start',
      'user/message',
      'user/message',
      'step/start',
      'tool/call',
      'external-harness/native-session',
      'assistant/attempt',
      'tool/result',
      'step/end',
      'turn/end',
    ])
    expect(eventsOf(handle.agent).at(-1)?.data).toEqual({
      turn: 1,
      reason: { kind: 'aborted', reason: { kind: 'user' } },
    })
    const settled = eventsOf(handle.agent).find(event => event.type === 'tool/result')
    expect(settled?.data).toMatchObject({ error: { code: 'EXTERNAL_HARNESS_UNSETTLED' } })
    await handle.dispose()
  })

  it('preserves the visible text prefix when cancellation interrupts a stream', async () => {
    const { ctx, provider } = await mount()
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('hello'))
    const run = await provider.nextRun()
    run.emit({ type: 'turn-started', nativeId: 'n' })
    run.emit({ type: 'text-delta', text: 'partial' })
    handle.agent.cancel({ kind: 'user' })
    await handle.agent.whenIdle()

    const assistant = eventsOf(handle.agent).find(event => event.type === 'assistant/message')
    expect(assistant?.data).toMatchObject({ interrupted: true })
    expect(assistant?.data.message.content).toEqual([{ type: 'text', text: 'partial' }])
    await handle.dispose()
  })

  it('aborts a run cancelled before the provider start resolves', async () => {
    const { ctx, provider } = await mount()
    provider.gateStart()
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('hello'))
    await Promise.resolve()
    handle.agent.cancel({ kind: 'user' })
    provider.releaseStart()
    const run = await provider.nextRun()
    run.emit({ type: 'turn-started', nativeId: 'n' })
    await handle.agent.whenIdle()
    expect(run.interruptCalls).toBe(1)
    await handle.dispose()
  })

  it('reports a non-user cancellation cause on the turn boundary', async () => {
    const { ctx, provider } = await mount()
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('hello'))
    const run = await provider.nextRun()
    run.emit({ type: 'turn-started', nativeId: 'n' })
    handle.agent.cancel({ kind: 'hook', reason: 'policy' })
    await handle.agent.whenIdle()
    expect(eventsOf(handle.agent).at(-1)?.data).toEqual({
      turn: 1,
      reason: { kind: 'aborted', reason: { kind: 'hook', reason: 'policy' } },
    })
    await handle.dispose()
  })
})

describe('operator resume', () => {
  it('continues the native thread on the next turn after a restart', async () => {
    const root = await mkdtemp(join(tmpdir(), 'operator-resume-'))
    dirs.push(root)
    const { ctx, provider } = await mount({ persistent: root })
    const first = await createAgent(ctx)
    first.agent.followup(userMessage('first'))
    await runTurn(provider, (run) => {
      run.emit({ type: 'turn-started', nativeId: 'native-42' })
      run.emit({ type: 'text-delta', text: 'done' })
      run.emit({ type: 'turn-completed' })
    })
    await first.agent.whenIdle()
    await first.dispose()

    const resumed = await ctx.agents.resume({
      resumeSessionId: SessionId('session-1'),
      agentPreset: agentPresetForOperator(OPERATOR),
    })
    resumed.agent.followup(userMessage('second'))
    await runTurn(provider, (run) => {
      run.emit({ type: 'turn-started', nativeId: 'native-42' })
      run.emit({ type: 'turn-completed' })
    })
    await resumed.agent.whenIdle()

    expect(provider.specs[1]?.resumeId).toBe('native-42')
    const events = eventsOf(resumed.agent)
    expect(events.filter(event => event.type === 'turn/start').map(event => event.data.turn)).toEqual([1, 2])
    expect(events.filter(event => event.type === 'external-harness/native-session')).toHaveLength(1)
    await resumed.dispose()
  })

  it('repairs a crash-orphaned turn and keeps the recorded native id', async () => {
    const root = await mkdtemp(join(tmpdir(), 'operator-crash-'))
    dirs.push(root)
    const { ctx, provider } = await mount({ persistent: root })
    const detached = ctx.sessions.prepare(SessionId('crashed'), { meta: { cwd: '/tmp/project' } })
    const handle = await ctx.sessionPersistence.create(detached.header)
    const opened: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
      {
        type: 'external-harness/native-session',
        seq: SessionSeq(1),
        time: 2,
        data: { provider: OPERATOR, nativeId: 'native-crash' },
        ignorable: true,
      },
    ]
    await handle.append(opened)
    await handle.close()

    const resumed = await ctx.agents.resume({
      resumeSessionId: SessionId('crashed'),
      agentPreset: agentPresetForOperator(OPERATOR),
    })
    resumed.agent.followup(userMessage('again'))
    await runTurn(provider, (run) => {
      run.emit({ type: 'turn-started', nativeId: 'native-crash' })
      run.emit({ type: 'turn-completed' })
    })
    await resumed.agent.whenIdle()

    expect(provider.specs[0]?.resumeId).toBe('native-crash')
    const turns = eventsOf(resumed.agent)
    expect(turns.some(event => event.type === 'turn/end' && event.data.reason.kind === 'interrupted')).toBe(true)
    expect(turns.filter(event => event.type === 'turn/start').map(event => event.data.turn)).toEqual([1, 2])
    await resumed.dispose()
  })

  it('rejects a resume when no persistence backend is mounted', async () => {
    const { ctx } = await mount()
    await expect(ctx.agents.resume({
      resumeSessionId: SessionId('missing'),
      agentPreset: agentPresetForOperator(OPERATOR),
    })).rejects.toThrow('session persistence is not configured')
  })
})

describe('operator MCP grant', () => {
  it('lists only the configured direct tools under the default deferred exposure', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(ExternalHarnessService)
    const provider = new ManualProvider(OPERATOR)
    ctx.externalHarness.registerProvider(provider)
    await ctx.plugin(OperatorPlugin, { permissionMode: 'supervised', toolExposure: 'deferred', directTools: ['dv_shot_render', 'skill'] })
    const open = vi.fn((_options: { allow(name: string): boolean; direct?(name: string): boolean }) => ({
      url: 'http://127.0.0.1:9/mcp', headers: {}, revoke: () => {},
    }))
    ctx.provide('mcpHost', { open })
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('draw a shot'))
    await runTurn(provider, (run) => { run.emit({ type: 'turn-completed' }) })
    await handle.agent.whenIdle()

    const options = open.mock.calls[0]?.[0]
    expect(options?.direct?.('dv_shot_render')).toBe(true)
    expect(options?.direct?.('skill')).toBe(true)
    expect(options?.direct?.('dv_timeline_clip_add')).toBe(false)
    await handle.dispose()
  })

  it('opens a grant without a direct predicate under all exposure', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(ExternalHarnessService)
    const provider = new ManualProvider(OPERATOR)
    ctx.externalHarness.registerProvider(provider)
    await ctx.plugin(OperatorPlugin, { permissionMode: 'supervised', toolExposure: 'all', directTools: ['dv_shot_render'] })
    const open = vi.fn((_options: object) => ({ url: 'http://127.0.0.1:9/mcp', headers: {}, revoke: () => {} }))
    ctx.provide('mcpHost', { open })
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('draw a shot'))
    await runTurn(provider, (run) => { run.emit({ type: 'turn-completed' }) })
    await handle.agent.whenIdle()

    expect(open.mock.calls[0]?.[0]).not.toHaveProperty('direct')
    await handle.dispose()
  })

  it('fails to load when directTools names a tool the grant does not expose', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(ExternalHarnessService)
    await expect(ctx.plugin(OperatorPlugin, { permissionMode: 'supervised', toolExposure: 'deferred', directTools: ['dv_shot_render', 'bash', 'read'] }))
      .rejects.toThrow('directTools "bash", "read" are not exposed to external harnesses')
  })

  it('opens a grant limited to dv_ tools and the skill loader, and revokes it on dispose', async () => {
    const { ctx, provider } = await mount()
    const revoke = vi.fn()
    const open = vi.fn((_options: { sessionId: SessionId; allow(name: string): boolean; name?: string }) => ({
      url: 'http://127.0.0.1:9/mcp',
      headers: { Authorization: 'Bearer grant' },
      revoke,
    }))
    ctx.provide('mcpHost', { open })
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('draw a shot'))
    await runTurn(provider, (run) => {
      run.emit({ type: 'turn-started', nativeId: 'n' })
      run.emit({ type: 'turn-completed' })
    })
    await handle.agent.whenIdle()

    expect(open).toHaveBeenCalledTimes(1)
    const options = open.mock.calls[0]?.[0]
    expect(options).toMatchObject({ sessionId: SessionId('session-1'), name: OPERATOR })
    expect(options?.allow('dv_shot_render')).toBe(true)
    expect(options?.allow('skill')).toBe(true)
    expect(options?.allow('bash')).toBe(false)
    expect(provider.specs[0]?.mcp).toEqual({
      name: OPERATOR,
      url: 'http://127.0.0.1:9/mcp',
      headers: { Authorization: 'Bearer grant' },
    })
    await handle.dispose()
    expect(revoke).toHaveBeenCalledTimes(1)
  })

  it('runs without a grant when the deployment hosts no MCP endpoint', async () => {
    const { ctx, provider } = await mount()
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('hello'))
    await runTurn(provider, (run) => {
      run.emit({ type: 'turn-completed' })
    })
    await handle.agent.whenIdle()
    expect(provider.specs[0]?.mcp).toBeNull()
    await handle.dispose()
  })
})

describe('operator lifecycle and inbox', () => {
  it('runs setup and its publication commit before announcing the agent', async () => {
    const { ctx } = await mount()
    const commit = vi.fn()
    const setup = vi.fn(() => ({ commit }))
    const handle = await ctx.agents.create({
      sessionId: SessionId('setup-1'),
      meta: { cwd: '/tmp/project', agentPreset: agentPresetForOperator(OPERATOR) },
      setup,
    })
    expect(setup).toHaveBeenCalledTimes(1)
    expect(commit).toHaveBeenCalledTimes(1)
    expect(ctx.agents.get(SessionId('setup-1'))).toBe(handle.agent)
    await handle.dispose()
  })

  it('rolls the transaction back when setup throws', async () => {
    const { ctx } = await mount()
    await expect(ctx.agents.create({
      sessionId: SessionId('setup-2'),
      meta: { cwd: '/tmp/project', agentPreset: agentPresetForOperator(OPERATOR) },
      setup: () => { throw new Error('setup boom') },
    })).rejects.toThrow('setup boom')
    expect(ctx.agents.get(SessionId('setup-2'))).toBeUndefined()
    expect(ctx.sessions.get(SessionId('setup-2'))).toBeUndefined()
  })

  it('reports status transitions across a turn', async () => {
    const { ctx, provider } = await mount()
    const statuses: string[] = []
    ctx.on('agent/status', ({ status }) => { statuses.push(status) })
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('hello'))
    await runTurn(provider, (run) => {
      run.emit({ type: 'turn-completed' })
    })
    await handle.agent.whenIdle()
    expect(statuses).toEqual(['running', 'idle'])
    await handle.dispose()
  })

  it('runs a maintenance task from the idle phase', async () => {
    const { ctx } = await mount()
    const handle = await createAgent(ctx)
    await expect(handle.agent.runMaintenance(async (signal) => {
      expect(signal.aborted).toBe(false)
      return 7
    })).resolves.toBe(7)
    await expect(handle.agent.runMaintenance(async () => 'second')).resolves.toBe('second')
    await handle.dispose()
  })

  it('rejects maintenance while a turn owns the agent', async () => {
    const { ctx, provider } = await mount()
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('hello'))
    const run = await provider.nextRun()
    run.emit({ type: 'turn-started', nativeId: 'n' })
    expect(() => handle.agent.runMaintenance(async () => undefined)).toThrow('already has active work')
    handle.agent.cancel({ kind: 'user' })
    await handle.agent.whenIdle()
    await handle.dispose()
  })

  it('manages pending input through the inbox contract', async () => {
    const { ctx } = await mount()
    const handle = await createAgent(ctx)
    const inbox = handle.agent.inbox
    const first = userMessage('first')
    const second = userMessage('second')
    const third = userMessage('third')
    inbox.append('next-turn', first)
    inbox.prepend('next-turn', second)
    expect(inbox.nextTurn.map(message => message.id)).toEqual([second.id, first.id])
    expect(inbox.replace(first.id, third)).toBe(true)
    expect(inbox.replace(first.id, third)).toBe(false)
    expect(inbox.remove(second.id)).toBe(true)
    expect(inbox.remove(second.id)).toBe(false)
    const removed = inbox.splice('next-turn', 0, 1, [second])
    expect(removed.map(message => message.id)).toEqual([third.id])
    inbox.append('next-step', first)
    expect(inbox.nextStep).toHaveLength(1)
    expect(inbox.nextTurn.length + inbox.nextStep.length).toBeGreaterThan(0)
    inbox.clear()
    expect(inbox.nextTurn.length + inbox.nextStep.length).toBe(0)
    expect(handle.agent.status).toBe('idle')
    await handle.dispose()
  })

  it('disposes a registered operator when the plugin unloads', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(ExternalHarnessService)
    ctx.externalHarness.registerProvider(new ManualProvider('claude-code'))
    const fiber = await ctx.plugin(OperatorPlugin, { permissionMode: 'supervised', toolExposure: 'deferred', directTools: [] })
    expect(ctx.agents.operators()).toContain('claude-code')
    await fiber.dispose()
    expect(ctx.agents.operators()).not.toContain('claude-code')
  })
})
