import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import AgentRegistry, {
  agentPresetForOperator,
  OPERATOR_PRESET_PREFIX,
  operatorFromAgentPreset,
} from '@deepseek-ai/dsh-agent'

import type { Agent, AgentFactory, CreateAgentOptions, ResumeAgentOptions } from '@deepseek-ai/dsh-agent'

function stubAgent(rawId: string): Agent {
  const id = SessionId(rawId)
  return {
    id,
    options: {},
    session: Session.create(id),
    inbox: { nextTurn: [], nextStep: [] } as never,
    status: 'idle',
    ctx: new Context(),
    send: () => {},
    followup: () => {},
    steer: () => ({ outcome: Promise.resolve({ status: 'rejected' as const }) }),
    inject: () => {},
    cancel() {},
    runMaintenance: task => task(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
}

function stubFactory(label: string) {
  const calls: {
    create: Array<{ ownerCtx: Context; options: CreateAgentOptions }>
    resume: Array<{ ownerCtx: Context; options: ResumeAgentOptions }>
  } = { create: [], resume: [] }
  const factory: AgentFactory = {
    async createAgent(ownerCtx, options) {
      calls.create.push({ ownerCtx, options })
      return { agent: stubAgent(options.sessionId), dispose: () => Promise.resolve() }
    },
    async resume(ownerCtx, options) {
      calls.resume.push({ ownerCtx, options })
      return { agent: stubAgent(options.resumeSessionId), dispose: () => Promise.resolve() }
    },
  }
  return { factory, calls, label }
}

describe('operator preset helpers', () => {
  it('round-trips an operator id and ignores absent or ordinary preset values', () => {
    expect(OPERATOR_PRESET_PREFIX).toBe('operator:')
    expect(agentPresetForOperator('claude-code')).toBe('operator:claude-code')
    expect(operatorFromAgentPreset('operator:claude-code')).toBe('claude-code')
    expect(operatorFromAgentPreset('standard')).toBeUndefined()
    expect(operatorFromAgentPreset(undefined)).toBeUndefined()
    expect(operatorFromAgentPreset('operator:')).toBeUndefined()
  })
})

describe('AgentRegistry operator seam', () => {
  it('keeps the default factory for a conversation that names no operator', async () => {
    const ctx = new Context()
    await ctx.plugin(AgentRegistry)
    const fallback = stubFactory('default')
    const operator = stubFactory('operator')
    ctx.agents.setFactory(fallback.factory)
    ctx.agents.registerOperator('claude-code', operator.factory)

    await ctx.agents.create({ sessionId: SessionId('default-s'), meta: { agentPreset: 'standard' } })
    await ctx.agents.resume({ resumeSessionId: SessionId('default-r'), agentPreset: 'standard' })

    expect(fallback.calls.create).toHaveLength(1)
    expect(fallback.calls.resume).toHaveLength(1)
    expect(operator.calls.create).toHaveLength(0)
    expect(operator.calls.resume).toHaveLength(0)
  })

  it('routes create to the operator named by the durable agentPreset', async () => {
    const ctx = new Context()
    await ctx.plugin(AgentRegistry)
    const fallback = stubFactory('default')
    const operator = stubFactory('operator')
    ctx.agents.setFactory(fallback.factory)
    ctx.agents.registerOperator('claude-code', operator.factory)

    const handle = await ctx.agents.create({
      sessionId: SessionId('operator-s'),
      meta: { cwd: '/workspace', agentPreset: agentPresetForOperator('claude-code') },
    })

    expect(operator.calls.create).toHaveLength(1)
    expect(operator.calls.create[0]?.options.sessionId).toBe(SessionId('operator-s'))
    expect(operator.calls.create[0]?.options.meta?.agentPreset).toBe('operator:claude-code')
    expect(fallback.calls.create).toHaveLength(0)
    expect(ctx.agents.operators()).toEqual(['claude-code'])
    await handle.dispose()
  })

  it('routes resume for the same operator the conversation was created with', async () => {
    const ctx = new Context()
    await ctx.plugin(AgentRegistry)
    const fallback = stubFactory('default')
    const operator = stubFactory('operator')
    ctx.agents.setFactory(fallback.factory)
    ctx.agents.registerOperator('claude-code', operator.factory)

    const handle = await ctx.agents.resume({
      resumeSessionId: SessionId('operator-r'),
      agentPreset: agentPresetForOperator('claude-code'),
    })

    expect(operator.calls.resume).toHaveLength(1)
    expect(operator.calls.resume[0]?.options.resumeSessionId).toBe(SessionId('operator-r'))
    expect(fallback.calls.resume).toHaveLength(0)
    await handle.dispose()
  })

  it('fails loud when a named operator is not registered on create or resume', async () => {
    const ctx = new Context()
    await ctx.plugin(AgentRegistry)
    const fallback = stubFactory('default')
    ctx.agents.setFactory(fallback.factory)

    await expect(ctx.agents.create({
      sessionId: SessionId('missing-create'),
      meta: { agentPreset: agentPresetForOperator('missing') },
    })).rejects.toThrow('agent operator "missing" is not registered')
    await expect(ctx.agents.resume({
      resumeSessionId: SessionId('missing-resume'),
      agentPreset: agentPresetForOperator('missing'),
    })).rejects.toThrow('agent operator "missing" is not registered')
    expect(fallback.calls.create).toHaveLength(0)
    expect(fallback.calls.resume).toHaveLength(0)
  })

  it('removes the operator on dispose so a later selection fails instead of falling back', async () => {
    const ctx = new Context()
    await ctx.plugin(AgentRegistry)
    ctx.agents.setFactory(stubFactory('default').factory)
    const operator = stubFactory('operator')
    const dispose = ctx.agents.registerOperator('claude-code', operator.factory)
    expect(ctx.agents.operators()).toEqual(['claude-code'])

    dispose()
    expect(ctx.agents.operators()).toEqual([])
    await expect(ctx.agents.create({
      sessionId: SessionId('after-dispose'),
      meta: { agentPreset: agentPresetForOperator('claude-code') },
    })).rejects.toThrow('agent operator "claude-code" is not registered')
    expect(operator.calls.create).toHaveLength(0)
  })

  it('rejects a duplicate operator id and an empty id', async () => {
    const ctx = new Context()
    await ctx.plugin(AgentRegistry)
    ctx.agents.registerOperator('claude-code', stubFactory('first').factory)
    expect(() => ctx.agents.registerOperator('claude-code', stubFactory('second').factory))
      .toThrow('operator "claude-code" is already registered')
    expect(() => ctx.agents.registerOperator('', stubFactory('empty').factory))
      .toThrow('operator id must not be empty')
    expect(ctx.agents.operators()).toEqual(['claude-code'])
  })

  it('serves an operator with no default factory registered', async () => {
    const ctx = new Context()
    await ctx.plugin(AgentRegistry)
    const operator = stubFactory('operator')
    ctx.agents.registerOperator('claude-code', operator.factory)

    await expect(ctx.agents.create({ sessionId: SessionId('no-default') })).rejects.toThrow(/no agent factory/)
    await ctx.agents.create({
      sessionId: SessionId('operator-only'),
      meta: { agentPreset: agentPresetForOperator('claude-code') },
    })
    expect(operator.calls.create).toHaveLength(1)
  })

  it('clears every operator registration when its owner is disposed (HMR)', async () => {
    const ctx = new Context()
    await ctx.plugin(AgentRegistry)
    ctx.agents.setFactory(stubFactory('default').factory)
    const owner = await ctx.plugin(Object.assign((inner: Context) => {
      inner.agents.registerOperator('claude-code', stubFactory('operator').factory)
    }, { inject: ['agents'] }))
    expect(ctx.agents.operators()).toEqual(['claude-code'])

    await owner.dispose()
    expect(ctx.agents.operators()).toEqual([])
  })
})
