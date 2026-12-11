import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import AgentRegistry, { agentPresetForOperator } from '@deepseek-ai/dsh-agent'
import type { Agent, AgentHandle, AssistantStreamFrame } from '@deepseek-ai/dsh-agent'
import ExternalHarnessService from '@deepseek-ai/dsh-external-harness'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionEventType } from '@deepseek-ai/dsh-session'
import JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import * as OperatorPlugin from '../src/index.ts'
import type { ExternalHarnessPermissionMode } from '../src/index.ts'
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
async function mount(options: {
  permissionMode?: ExternalHarnessPermissionMode
  persistent?: string
} = {}): Promise<Harness> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(AgentRegistry)
  if (options.persistent !== undefined) {
    await ctx.plugin(JsonlSessionPersistence, { root: options.persistent })
  }
  await ctx.plugin(ExternalHarnessService)
  const provider = new ManualProvider(OPERATOR)
  ctx.externalHarness.registerProvider(provider)
  await ctx.plugin(OperatorPlugin, { permissionMode: options.permissionMode ?? 'supervised', toolExposure: 'deferred', directTools: [], harnessRoot: '/srv/dreamverse' })
  return { ctx, provider }
}

/** Create one operator conversation at the standard identity. */
function createAgent(ctx: Context, sessionId = 'session-1'): Promise<AgentHandle> {
  return ctx.agents.create({
    sessionId: SessionId(sessionId),
    meta: { cwd: '/tmp/project', agentPreset: agentPresetForOperator(OPERATOR) },
  })
}

/** Read one session's committed event types. */
function typesOf(agent: Agent): SessionEventType[] {
  return agent.session.snapshotEvents().map(event => event.type)
}

/** Read one session's committed events. */
function eventsOf(agent: Agent): readonly SessionEvent[] {
  return agent.session.snapshotEvents()
}

/** Collect `agent/assistant-stream` frames dispatched on the context. */
function collectFrames(ctx: Context): AssistantStreamFrame[] {
  const frames: AssistantStreamFrame[] = []
  ctx.on('agent/assistant-stream', ({ frame }) => { frames.push(frame) })
  return frames
}

describe('operator-external plugin', () => {
  it('registers one operator per provider, including providers added later', async () => {
    const { ctx } = await mount()
    expect(ctx.agents.operators()).toContain(OPERATOR)
    const later = new ManualProvider('codex')
    ctx.externalHarness.registerProvider(later)
    expect(ctx.agents.operators()).toContain('codex')
  })

  it('does not re-register an operator for a provider it already knows', async () => {
    const { ctx, provider } = await mount()
    // Re-emitting the already-registered provider must not throw on the duplicate operator id.
    expect(() => { ctx.emit('external-harness/provider-added', provider) }).not.toThrow()
    expect(ctx.agents.operators().filter(name => name === OPERATOR)).toHaveLength(1)
  })

  it('maps the configured permission level onto every start spec', async () => {
    for (const mode of ['supervised', 'auto-edit', 'auto', 'full'] as const) {
      const { ctx, provider } = await mount({ permissionMode: mode })
      const handle = await createAgent(ctx)
      handle.agent.followup(userMessage('hello'))
      const run = await provider.nextRun()
      expect(provider.specs[0]?.permissionMode).toBe(mode)
      run.emit({ type: 'turn-completed' })
      run.finish()
      await handle.agent.whenIdle()
      await handle.dispose()
    }
  })
})

describe('operator configuration', () => {
  it('defaults to the auto permission level and leaves the harness root to detection', () => {
    const config = OperatorPlugin.Config({})
    expect(config.permissionMode).toBe('auto')
    expect(config.harnessRoot).toBeUndefined()
    // @ts-expect-error -- an unknown permission level is rejected at load.
    expect(() => OperatorPlugin.Config({ permissionMode: 'bypass' })).toThrow()
  })

  it('names the detected checkout root and DSH_HOME when no root is configured', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(ExternalHarnessService)
    const provider = new ManualProvider(OPERATOR)
    ctx.externalHarness.registerProvider(provider)
    await ctx.plugin(OperatorPlugin, { toolExposure: 'deferred', directTools: [] })
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('hello'))
    const run = await provider.nextRun()
    const root = OperatorPlugin.findHarnessRoot(dirname(fileURLToPath(import.meta.url)))
    expect(provider.specs[0]?.prompt).toContain(`runs from ${root}, and its state and logs are in ${resolveDshHome()} (DSH_HOME)`)
    expect(provider.specs[0]?.permissionMode).toBe('auto')
    run.emit({ type: 'turn-completed' })
    run.finish()
    await handle.agent.whenIdle()
    await handle.dispose()
  })
})

describe('operator turn lifecycle', () => {
  it('runs one turn in durable order and settles the assistant message', async () => {
    const { ctx, provider } = await mount()
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('hello'))
    const run = await provider.nextRun()
    run.emit({ type: 'turn-started', nativeId: 'native-1' })
    run.emit({ type: 'text-delta', text: 'Hi ' })
    run.emit({ type: 'text-delta', text: 'there' })
    run.emit({ type: 'reasoning-delta', text: 'thinking' })
    run.emit({ type: 'turn-completed', usage: { inputTokens: 3, outputTokens: 2 } })
    run.finish()
    await handle.agent.whenIdle()

    expect(typesOf(handle.agent)).toEqual([
      'turn/start',
      'user/message',
      'user/message',
      'step/start',
      'external-harness/native-session',
      'assistant/message',
      'step/end',
      'turn/end',
    ])
    const [note, user] = eventsOf(handle.agent).filter(event => event.type === 'user/message')
    expect(note?.data).toMatchObject({ source: { kind: 'operator-external', form: 'instructions' } })
    expect(user?.data).toMatchObject({ source: { kind: 'user' } })
    const noteText = 'The app hosting this conversation runs from /srv/dreamverse, and its state and logs are in '
    expect(provider.specs[0]?.prompt.startsWith(noteText)).toBe(true)
    expect(provider.specs[0]?.prompt.endsWith('\n\nhello')).toBe(true)
    const assistant = eventsOf(handle.agent).find(event => event.type === 'assistant/message')
    expect(assistant?.data).toMatchObject({
      turn: 1,
      step: 1,
      usage: { inputTokens: 3, outputTokens: 2 },
    })
    expect(assistant?.data.message.content).toEqual([
      { type: 'text', text: 'Hi there' },
      { type: 'reasoning', text: 'thinking' },
    ])
    expect(eventsOf(handle.agent).at(-1)?.data).toEqual({
      turn: 1,
      reason: { kind: 'completed' },
    })
    await handle.dispose()
  })

  it('publishes live assistant frames around the durable settlement', async () => {
    const { ctx, provider } = await mount()
    const frames = collectFrames(ctx)
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('hello'))
    const run = await provider.nextRun()
    run.emit({ type: 'text-delta', text: 'one' })
    run.emit({ type: 'text-delta', text: 'two' })
    run.emit({ type: 'turn-completed' })
    run.finish()
    await handle.agent.whenIdle()

    expect(frames.map(frame => frame.type)).toEqual(['start', 'chunk', 'chunk', 'end'])
    expect(frames[0]).toMatchObject({ type: 'start', turn: 1, step: 1 })
    const chunks = frames.filter(frame => frame.type === 'chunk')
    expect(chunks.map(frame => frame.index)).toEqual([0, 1])
    expect(chunks.map(frame => frame.chunk)).toEqual([
      { type: 'text-delta', index: 0, text: 'one' },
      { type: 'text-delta', index: 0, text: 'two' },
    ])
    expect(frames.at(-1)).toMatchObject({
      type: 'end',
      index: 2,
      outcome: { kind: 'committed', eventType: 'assistant/message' },
    })
    await handle.dispose()
  })

  it('records harness tool calls and results with external metadata', async () => {
    const { ctx, provider } = await mount()
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('draw'))
    const run = await provider.nextRun()
    run.emit({ type: 'turn-started', nativeId: 'native-1' })
    run.emit({ type: 'tool-call', callId: 'call-1', name: 'mcp__dv__dv_shot_render', input: { shot: 's1' } })
    run.emit({ type: 'tool-result', callId: 'call-1', output: 'rendered', isError: false })
    run.emit({ type: 'tool-call', callId: 'call-2', name: 'Bash', input: { command: 'ls' } })
    run.emit({ type: 'tool-result', callId: 'call-2', output: 'failed', isError: true })
    run.emit({ type: 'turn-completed' })
    run.finish()
    await handle.agent.whenIdle()

    const events = eventsOf(handle.agent)
    const call = events.find(event => event.type === 'tool/call')
    expect(call?.data).toMatchObject({
      turn: 1,
      step: 1,
      callId: 'call-1',
      name: 'mcp__dv__dv_shot_render',
      arguments: '{"shot":"s1"}',
    })
    const results = events.filter(event => event.type === 'tool/result')
    expect(results).toHaveLength(2)
    expect(results[0]?.data.message).toMatchObject({ toolCallId: 'call-1', isError: false })
    expect(results[0]?.data.meta).toEqual({ externalHarness: true })
    expect(results[1]?.data).toMatchObject({
      error: { name: 'Bash', code: 'EXTERNAL_HARNESS_TOOL' },
      meta: { externalHarness: true },
    })
    await handle.dispose()
  })

  it('records the deployment tool a grant call reached, unwrapping call_tool into its target and arguments', async () => {
    const { ctx, provider } = await mount()
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('cut'))
    const run = await provider.nextRun()
    run.emit({ type: 'tool-call', callId: 'direct', name: 'mcp__claude-code__dv_shot_render', mcpTool: 'dv_shot_render', input: { shot: 's1' } })
    run.emit({ type: 'tool-result', callId: 'direct', output: 'rendered', isError: false })
    run.emit({
      type: 'tool-call',
      callId: 'deferred',
      name: 'mcp__claude-code__call_tool',
      mcpTool: 'call_tool',
      input: { name: 'dv_timeline_clip_add', arguments: { clip: 'c1' } },
    })
    run.emit({ type: 'tool-result', callId: 'deferred', output: 'clip missing', isError: true })
    run.emit({ type: 'tool-call', callId: 'search', name: 'mcp__claude-code__find_tools', mcpTool: 'find_tools', input: { query: 'clip' } })
    run.emit({ type: 'tool-call', callId: 'open', name: 'mcp__claude-code__call_tool', mcpTool: 'call_tool', input: { name: 'dv_proj_state' } })
    run.emit({ type: 'turn-completed' })
    run.finish()
    await handle.agent.whenIdle()

    const events = eventsOf(handle.agent)
    expect(events.filter(event => event.type === 'tool/call').map(event => [event.data.name, event.data.arguments])).toEqual([
      ['dv_shot_render', '{"shot":"s1"}'],
      ['dv_timeline_clip_add', '{"clip":"c1"}'],
      ['find_tools', '{"query":"clip"}'],
      ['dv_proj_state', '{}'],
    ])
    const results = events.filter(event => event.type === 'tool/result')
    expect(results.map(event => [event.data.error, event.data.meta])).toEqual([
      [undefined, { externalHarness: true, harnessTool: 'mcp__claude-code__dv_shot_render' }],
      [
        { name: 'dv_timeline_clip_add', code: 'EXTERNAL_HARNESS_TOOL' },
        { externalHarness: true, harnessTool: 'mcp__claude-code__call_tool' },
      ],
      [{ name: 'find_tools', code: 'EXTERNAL_HARNESS_UNSETTLED' }, { externalHarness: true, harnessTool: 'mcp__claude-code__find_tools' }],
      [{ name: 'dv_proj_state', code: 'EXTERNAL_HARNESS_UNSETTLED' }, { externalHarness: true, harnessTool: 'mcp__claude-code__call_tool' }],
    ])
    await handle.dispose()
  })

  it('settles a tool call left open when the harness ends the turn', async () => {
    const { ctx, provider } = await mount()
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('draw'))
    const run = await provider.nextRun()
    run.emit({ type: 'tool-call', callId: 'open-1', name: 'Bash', input: null })
    run.emit({ type: 'turn-completed' })
    run.finish()
    await handle.agent.whenIdle()

    const result = eventsOf(handle.agent).find(event => event.type === 'tool/result')
    expect(result?.data).toMatchObject({
      error: { name: 'Bash', code: 'EXTERNAL_HARNESS_UNSETTLED' },
      meta: { externalHarness: true },
    })
    expect(result?.data.message.isError).toBe(true)
    await handle.dispose()
  })

  it('ends the turn with an error reason when the harness reports one', async () => {
    const { ctx, provider } = await mount()
    const errors: unknown[] = []
    ctx.on('agent/error', ({ error }) => { errors.push(error) })
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('hello'))
    const run = await provider.nextRun()
    run.emit({ type: 'error', message: 'harness exploded' })
    run.finish()
    await handle.agent.whenIdle()

    expect(errors).toHaveLength(1)
    expect(eventsOf(handle.agent).at(-1)?.data).toEqual({
      turn: 1,
      reason: { kind: 'error', error: { message: 'harness exploded', code: 'EXTERNAL_HARNESS' } },
    })
    await handle.dispose()
  })

  it('ends the turn with an error reason when the provider start rejects', async () => {
    const { ctx, provider } = await mount()
    provider.start = () => Promise.reject(new Error('cannot launch'))
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('hello'))
    await handle.agent.whenIdle()
    expect(eventsOf(handle.agent).at(-1)?.data).toEqual({
      turn: 1,
      reason: { kind: 'error', error: { message: 'cannot launch', code: 'EXTERNAL_HARNESS' } },
    })
    await handle.dispose()
  })

  it('contains a provider whose start throws synchronously', async () => {
    const { ctx, provider } = await mount()
    provider.start = () => { throw new Error('sync launch failure') }
    const handle = await createAgent(ctx)
    handle.agent.followup(userMessage('hello'))
    await handle.agent.whenIdle()
    expect(eventsOf(handle.agent).at(-1)?.data).toEqual({
      turn: 1,
      reason: { kind: 'error', error: { message: 'sync launch failure', code: 'EXTERNAL_HARNESS' } },
    })
    await handle.dispose()
  })
})
