import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import ExternalHarnessService from '@deepseek-ai/dsh-external-harness'
import type { ExternalHarnessCli, ExternalHarnessCliStatus } from '@deepseek-ai/dsh-external-harness'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import SessionStore from '@deepseek-ai/dsh-session'
import * as OperatorPlugin from '../src/index.ts'
import { CLI_STATUS_PATH, CLI_UPDATE_PATH, cliRoutes } from '../src/cli-routes.ts'
import { ManualProvider } from './fake-provider.ts'

const SIGNED_IN: ExternalHarnessCliStatus = { installed: true, path: '/opt/claude', version: '2.1.337', signedIn: true, plan: 'Max' }

/** A scripted CLI whose status and update answers are fixed. */
function fakeCli(status: ExternalHarnessCliStatus = SIGNED_IN, update = vi.fn(async () => ({ ok: true, output: 'updated' }))) {
  return {
    loginCommand: ['claude', 'auth', 'login'],
    updateCommand: ['claude', 'update'],
    status: vi.fn(async (_refresh: boolean) => status),
    update,
  } satisfies ExternalHarnessCli
}

/** A context with the registry, one provider with a CLI, and one without. */
async function mounted(cli: ExternalHarnessCli) {
  const ctx = new Context()
  await ctx.plugin(ExternalHarnessService)
  const withCli = Object.assign(new ManualProvider('claude-code'), { cli })
  ctx.externalHarness.registerProvider(withCli)
  ctx.externalHarness.registerProvider(new ManualProvider('plain'))
  const warnings: string[] = []
  ctx.logger.warn = ((message: unknown) => { warnings.push(String(message)) }) as typeof ctx.logger.warn
  const [status, update] = cliRoutes(ctx) as [ConnectionFetchRoute, ConnectionFetchRoute]
  return { ctx, status, update, warnings }
}

const get = (query = '') => new Request(`http://host${CLI_STATUS_PATH}${query}`)
const post = (body: string) => new Request(`http://host${CLI_UPDATE_PATH}`, { method: 'POST', body })

describe('coding-agent CLI routes', () => {
  it('lists every provider that runs a CLI with its commands, probing again on refresh', async () => {
    const cli = fakeCli()
    const { status } = await mounted(cli)
    expect(status).toMatchObject({ path: CLI_STATUS_PATH, methods: ['GET'] })
    const response = await status.fetch(get())
    await expect(response.json()).resolves.toEqual({ data: [{
      id: 'claude-code', displayName: 'Manual Harness', ...SIGNED_IN,
      loginCommand: 'claude auth login', updateCommand: 'claude update',
    }] })
    expect(cli.status).toHaveBeenLastCalledWith(false)
    await status.fetch(get('?refresh=1'))
    expect(cli.status).toHaveBeenLastCalledWith(true)
  })

  it('answers a failed status read with one fixed message and logs the cause', async () => {
    const cli = fakeCli()
    cli.status.mockRejectedValue(new Error('probe crashed'))
    const { status, warnings } = await mounted(cli)
    const response = await status.fetch(get())
    expect(response.status).toBe(500)
    await expect(response.json()).resolves.toEqual({ error: 'Could not read the coding agents. Check the harness log.' })
    expect(warnings).toEqual(['operator-external: read the coding agents failed: probe crashed'])
  })

  it('runs the fixed update once for concurrent requests and returns the fresh status', async () => {
    const finish = Promise.withResolvers<{ ok: boolean; output: string }>()
    const cli = fakeCli(SIGNED_IN, vi.fn(() => finish.promise))
    const { update } = await mounted(cli)
    expect(update).toMatchObject({ path: CLI_UPDATE_PATH, methods: ['POST'] })
    const first = update.fetch(post('{"id":"claude-code"}'))
    const second = update.fetch(post('{"id":"claude-code"}'))
    finish.resolve({ ok: true, output: 'Updated to 2.1.338' })
    for (const response of await Promise.all([first, second])) {
      await expect(response.json()).resolves.toMatchObject({ data: { ok: true, output: 'Updated to 2.1.338', agent: { id: 'claude-code' } } })
    }
    expect(cli.update).toHaveBeenCalledTimes(1)
    expect(cli.status).toHaveBeenLastCalledWith(true)
    await update.fetch(post('{"id":"claude-code"}'))
    expect(cli.update).toHaveBeenCalledTimes(2)
  })

  it('refuses a body that names no provider with a CLI', async () => {
    const { update } = await mounted(fakeCli())
    for (const body of ['not json', '"claude-code"', 'null', '{"id":3}', '{"id":"plain"}', '{"id":"rm -rf"}']) {
      const response = await update.fetch(post(body))
      expect(response.status).toBe(400)
      await expect(response.json()).resolves.toEqual({ error: 'Choose an installed coding agent.' })
    }
  })

  it('answers a failed update with one fixed message and logs the cause', async () => {
    const { update, warnings } = await mounted(fakeCli(SIGNED_IN, vi.fn(async () => { throw 'disk full' })))
    const response = await update.fetch(post('{"id":"claude-code"}'))
    expect(response.status).toBe(500)
    await expect(response.json()).resolves.toEqual({ error: 'Could not update Manual Harness. Check the harness log.' })
    expect(warnings).toEqual(['operator-external: update Manual Harness failed: disk full'])
  })

  it('registers both routes on the connection service when the host serves one', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(ExternalHarnessService)
    const register = vi.fn((_route: ConnectionFetchRoute) => async () => {})
    ctx.provide('connection', { fetch: { register } } as never)
    await ctx.plugin(OperatorPlugin, { toolExposure: 'deferred', directTools: [], harnessRoot: '/srv/dv' })
    expect(register.mock.calls.map(([route]) => route.path)).toEqual([CLI_STATUS_PATH, CLI_UPDATE_PATH])
  })
})
