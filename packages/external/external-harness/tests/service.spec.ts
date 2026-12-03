import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import ExternalHarnessService from '../src/index.ts'
import type { ExternalHarnessProvider, ExternalHarnessRun, ExternalHarnessSpec } from '../src/index.ts'

/** A provider whose run does nothing; registry tests never start it. */
function fakeProvider(name: string): ExternalHarnessProvider {
  return {
    name,
    displayName: name,
    capabilities: { resume: false, steer: false, approvals: false },
    start: async (_spec: ExternalHarnessSpec): Promise<ExternalHarnessRun> => ({
      nativeId: () => undefined,
      events: (async function* () {})(),
      interrupt: async () => {},
      dispose: async () => {},
    }),
  }
}

async function mounted(): Promise<{ ctx: Context; service: ExternalHarnessService }> {
  const ctx = new Context()
  await ctx.plugin(ExternalHarnessService)
  return { ctx, service: ctx.externalHarness }
}

describe('external-harness service', () => {
  it('registers, resolves, and lists providers in insertion order', async () => {
    const { service } = await mounted()
    const first = fakeProvider('claude-code')
    const second = fakeProvider('codex')
    service.registerProvider(first)
    service.registerProvider(second)
    expect(service.get('claude-code')).toBe(first)
    expect(service.get('codex')).toBe(second)
    expect(service.get('missing')).toBeUndefined()
    expect(service.list()).toEqual(['claude-code', 'codex'])
    expect(service.providers()).toEqual([first, second])
  })

  it('rejects a duplicate provider name', async () => {
    const { service } = await mounted()
    service.registerProvider(fakeProvider('claude-code'))
    expect(() => service.registerProvider(fakeProvider('claude-code')))
      .toThrow('an external harness provider named "claude-code" is already registered')
  })

  it('emits provider-added and provider-removed as the registration comes and goes', async () => {
    const { ctx, service } = await mounted()
    const added = vi.fn()
    const removed = vi.fn()
    ctx.on('external-harness/provider-added', added)
    ctx.on('external-harness/provider-removed', removed)
    const provider = fakeProvider('claude-code')
    const dispose = service.registerProvider(provider)
    expect(added).toHaveBeenCalledWith(provider)
    expect(removed).not.toHaveBeenCalled()
    dispose()
    expect(removed).toHaveBeenCalledWith('claude-code')
    expect(service.get('claude-code')).toBeUndefined()
  })

  it('removes the service from the context when its owning fiber disposes (HMR)', async () => {
    const ctx = new Context()
    const fiber = await ctx.plugin(ExternalHarnessService)
    ctx.externalHarness.registerProvider(fakeProvider('claude-code'))
    await fiber.dispose()
    expect(ctx.externalHarness).toBeUndefined()
  })

  it('rolls back a registration when a provider-added listener throws', async () => {
    const { ctx, service } = await mounted()
    ctx.on('external-harness/provider-added', () => { throw new Error('added boom') })
    expect(() => service.registerProvider(fakeProvider('claude-code'))).toThrow('added boom')
    expect(service.get('claude-code')).toBeUndefined()
  })

  it('exposes the session identity on a start spec', async () => {
    const { service } = await mounted()
    const provider = fakeProvider('claude-code')
    service.registerProvider(provider)
    const spec: ExternalHarnessSpec = {
      sessionId: SessionId('session-1'),
      cwd: '/tmp',
      prompt: 'hello',
      permissionMode: 'supervised',
      mcp: null,
      signal: new AbortController().signal,
      approve: async () => 'deny',
    }
    expect(spec.sessionId).toBe('session-1')
    await expect(provider.start(spec)).resolves.toBeDefined()
  })
})
