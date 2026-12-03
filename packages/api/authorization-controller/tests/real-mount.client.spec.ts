/**
 * The browser plugin mounts through the real client gateway, not a stand-in.
 * A mount that never settles is what leaves the web app on "Loading plugins…".
 */
import { Context } from '@deepseek-ai/cordis'
import type {
  ClientConnectionRpc, ConnectionGenerationSource, ConnectionHandle, ConnectionLoop,
} from '@deepseek-ai/dsh-client-connection/client'
import { apply as gatewayApply, inject as gatewayInject } from '@deepseek-ai/dsh-api-gateway/client'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { describe, expect, it } from 'vitest'
import { apply, inject } from '../src/client/index.ts'

/** In-process carrier. Mounting a namespace must not open a socket. */
function connection(): ConnectionHandle {
  let source: ConnectionGenerationSource | undefined
  const rpc: ClientConnectionRpc = {
    async call() {
      return { ok: true, value: undefined }
    },
    async *open() {
      throw new Error('real-mount test did not expect a stream')
    },
  }
  const start = (): ConnectionLoop => ({ stop() {} })
  return {
    isLoopback: true,
    generation: {
      getSnapshot: () => undefined,
      subscribe: () => () => {},
    },
    state: {
      getSnapshot: () => undefined,
      subscribe: () => () => {},
    },
    rpc,
    reconnect() {},
    registerGenerationSource(next) {
      source = next
      return () => {
        if (source === next) source = undefined
      }
    },
    start,
  }
}

describe('authorization client real mount', () => {
  it('finishes mounting the authorization Remote and withdraws it', async () => {
    const ctx = new Context()
    await ctx.plugin(TypertRegistry)
    ctx.provide('connection', connection())
    await ctx.plugin({ inject: [...gatewayInject], apply: gatewayApply })
    try {
      const plugin = ctx.plugin({ inject: [...inject], apply })
      const outcome = await Promise.race([
        plugin.then(() => 'ready' as const),
        new Promise<'timeout'>((resolve) => { setTimeout(() => { resolve('timeout') }, 4000) }),
      ])
      expect(outcome).toBe('ready')
      expect(ctx.get('remote.authorization')).toBeDefined()
      await plugin.dispose()
      expect(ctx.get('remote.authorization')).toBeUndefined()
    } finally {
      await ctx.fiber.dispose()
    }
  }, 10000)
})
