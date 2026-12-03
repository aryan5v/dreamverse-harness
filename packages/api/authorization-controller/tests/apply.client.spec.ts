/** Client plugin: mounts the authorization Remote and exposes the reusable sign-in store. */
import { Context, Service } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'

/** Scripted Remote methods. The mount does not call them. */
function client() {
  return {
    list: vi.fn(),
    begin: vi.fn(),
    answer: vi.fn(),
    decline: vi.fn(),
    cancel: vi.fn(),
    signOut: vi.fn(),
  }
}

/**
 * A gateway stand-in: `$mount` publishes `remote.authorization` the way the real gateway does.
 */
class FakeRemote extends Service {
  /** Set when the mount disposer runs. */
  disposed = false

  constructor(ctx: Context, private readonly methods: ReturnType<typeof client>) {
    super(ctx, 'remote')
  }

  /**
   * Publish the namespace, then return its disposer.
   * @returns disposer that drops the namespace.
   */
  async $mount(): Promise<() => Promise<void>> {
    const methods = this.methods
    const fiber = this.ctx.plugin(class extends Service {
      constructor(inner: Context) {
        super(inner, 'remote.authorization')
        Object.assign(this, methods)
      }
    })
    await fiber
    return async () => {
      this.disposed = true
      await fiber.dispose()
    }
  }
}

/** A gateway stand-in whose mount fails, so apply must propagate the failure. */
class FailingRemote extends Service {
  constructor(ctx: Context) {
    super(ctx, 'remote')
  }

  /** @returns never; the mount reports the transport failure. */
  $mount(): Promise<() => Promise<void>> {
    return Promise.reject(new Error('mount failed'))
  }
}

describe('authorization client apply', () => {
  it('declares the Remote service it waits for', () => {
    expect(inject).toEqual(['remote'])
  })

  it('mounts the authorization namespace and withdraws it', async () => {
    const ctx = new Context()
    const remote = new FakeRemote(ctx, client())
    try {
      const plugin = ctx.plugin({ inject: [...inject], apply })
      await plugin.await()
      expect(ctx.get('remote.authorization')).toBeDefined()
      await plugin.dispose()
      expect(remote.disposed).toBe(true)
      expect(ctx.get('remote.authorization')).toBeUndefined()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('propagates a mount failure', async () => {
    const ctx = new Context()
    new FailingRemote(ctx)
    try {
      await expect(ctx.plugin({ inject: [...inject], apply }).await()).rejects.toThrow('mount failed')
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
