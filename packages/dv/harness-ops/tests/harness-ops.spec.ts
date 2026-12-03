/** The harness-operations tools in a direct Cordis composition with fake services. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { afterEach, describe, expect, it } from 'vitest'
import type { ConfigSetResult, ConfigView, RecentErrorsReport, StatusReport, SwitchModelResult } from '../src/index.ts'
import { AGENT, allowApproval, boot, call, configWith, descriptor, toolCall, toolResult, turnEndError, type Harness } from './support.ts'

/** An existing folder for the disk facts. */
const PACKAGE_ROOT = dirname(fileURLToPath(new URL('../package.json', import.meta.url)))

const harnesses: Harness[] = []
const dirs: string[] = []

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.stop()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** Boot a harness and dispose it after the test. */
async function start(options: Parameters<typeof boot>[0] = {}): Promise<Harness> {
  const harness = await boot(options)
  harnesses.push(harness)
  return harness
}

/** Await a successful tool result's value. */
async function ok<T>(pending: ReturnType<typeof call>): Promise<T> {
  const result = await pending
  if (result.isError) throw new Error(result.error.message)
  return result.value as T
}

/** Await a failed tool result's message. */
async function fail(pending: ReturnType<typeof call>): Promise<string> {
  const result = await pending
  if (!result.isError) throw new Error('expected the tool call to fail')
  return result.error.message
}

/** Mount one active, keyless LLM route. */
function usableRoute(harness: Harness): void {
  harness.llm.providers = [{ id: 'deepseek-official', name: 'DeepSeek' }]
  harness.llm.directory = [{ provider: 'deepseek-official', displayName: 'DeepSeek', settingsNs: 'llm-deepseek', settingsPath: [] }]
}

/** Emit one session event from a fake session. */
function emit(harness: Harness, session: string, event: SessionEvent): void {
  harness.ctx.emit('session/event', { id: session } as never, event)
}

describe('dv_ops_status', () => {
  it('reports every mounted service', async () => {
    const harness = await start()
    harness.llm.providers = [{ id: 'deepseek-official', name: 'DeepSeek' }]
    harness.llm.directory = [{ provider: 'deepseek-official', displayName: 'DeepSeek', settingsNs: 'llm-deepseek', settingsPath: [] }]
    harness.defaultModel.selection = { provider: 'deepseek-official', model: 'deepseek-chat', reasoningEffort: 'high' }
    harness.models.entries = [{ modality: 'video', task: 't2v', provider: 'fastvideo', model: 'fasth3' }]
    harness.hardware.workers = [{
      id: 'gpu-1', label: 'GPU one', provider: 'fastvideo', transport: 'api', enabled: true, status: 'ready',
      reachable: true, busy: false, loadedModel: null, loadingModel: null,
    }]
    harness.project.projects = [{ path: `${PACKAGE_ROOT}/sample-project` }]
    const report = await ok<StatusReport>(call(harness, 'dv_ops_status'))
    expect(report.defaultModel).toEqual({ provider: 'deepseek-official', model: 'deepseek-chat', reasoningEffort: 'high' })
    expect(report.llmRoutes).toHaveLength(1)
    expect(report.generationProviders).toEqual([{ provider: 'fastvideo', models: ['fasth3'], tasks: ['t2v'], modalities: ['video'] }])
    expect(report.hardware).toHaveLength(1)
    expect(report.process.projectsFolder).toBe(PACKAGE_ROOT)
    expect(report.process.freeDiskBytes).toBeGreaterThan(0)
  })

  it('reports absent services without failing', async () => {
    const harness = await start({ mount: [] })
    const report = await ok<StatusReport>(call(harness, 'dv_ops_status'))
    expect(report).toMatchObject({
      defaultModel: null, llmRoutes: [], generationProviders: [], hardware: null, process: { projectsFolder: null },
    })
  })

  it('marks the read-only tools as concurrency safe', async () => {
    const harness = await start()
    const tools = harness.ctx.get('tools')
    for (const [name, args] of [['dv_ops_status', {}], ['dv_ops_recent_errors', {}], ['dv_ops_config_get', { plugin: 'llm-pi-ai' }]] as const) {
      expect(tools?.get(name)?.isConcurrencySafe?.(args)).toBe(true)
    }
  })
})

describe('dv_ops_recent_errors', () => {
  it('observes failed turns and tool calls, and forgets a disposed session', async () => {
    const harness = await start()
    emit(harness, 's1', toolCall(1, 'c1', 'dv_shot_render'))
    emit(harness, 's1', toolResult(2, 'c1', { name: 'ProviderError', code: 'UPSTREAM', reason: 'renderer said no' }))
    emit(harness, 's1', turnEndError(3, 'RATE_LIMITED', 'slow down'))
    const report = await ok<RecentErrorsReport>(call(harness, 'dv_ops_recent_errors', { session_id: 's1' }))
    expect(report.session).toBe('s1')
    expect(report.total).toBe(2)
    expect(report.errors).toEqual([
      { seq: 3, time: 3, kind: 'turn', turn: 3, code: 'RATE_LIMITED', message: 'slow down' },
      { seq: 2, time: 2, kind: 'tool', turn: 1, step: 2, name: 'dv_shot_render', code: 'UPSTREAM', message: 'renderer said no' },
    ])
    expect(report.hostLog).toBeNull()
    harness.ctx.emit('session/disposed', { id: 's1' } as never)
    expect(await ok<RecentErrorsReport>(call(harness, 'dv_ops_recent_errors', { session_id: 's1' }))).toMatchObject({ total: 0, errors: [] })
  })

  it('defaults to the calling agent session and the default limit', async () => {
    const harness = await start()
    emit(harness, 's2', turnEndError(1, 'A', 'failure'))
    const report = await ok<RecentErrorsReport>(call(harness, 'dv_ops_recent_errors', {}, { id: 'agent-1', session: { id: 's2' } }))
    expect(report).toMatchObject({ session: 's2', total: 1 })
  })

  it('reports no session without one', async () => {
    const harness = await start()
    expect(await ok<RecentErrorsReport>(call(harness, 'dv_ops_recent_errors'))).toMatchObject({ session: null, total: 0, errors: [] })
  })

  it('validates the limit', async () => {
    const harness = await start()
    expect(await fail(call(harness, 'dv_ops_recent_errors', { limit: 0 }))).toContain('limit must be a whole number between 1 and 100')
    expect(await fail(call(harness, 'dv_ops_recent_errors', { limit: 101 }))).toContain('limit must be a whole number between 1 and 100')
  })

  it('reports the configured host log tail', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dv-harness-ops-log-'))
    dirs.push(dir)
    writeFileSync(join(dir, 'host.log'), 'first\n\nsecond\nthird\n')
    const harness = await start({ config: configWith({ hostLogPath: join(dir, 'host.log') }) })
    const report = await ok<RecentErrorsReport>(call(harness, 'dv_ops_recent_errors'))
    expect(report.hostLog).toEqual({ path: join(dir, 'host.log'), lines: ['first', 'second', 'third'] })
  })

  it('reports no host log when the configured file cannot be read', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dv-harness-ops-log-'))
    dirs.push(dir)
    const harness = await start({ config: configWith({ hostLogPath: join(dir, 'missing.log') }) })
    expect((await ok<RecentErrorsReport>(call(harness, 'dv_ops_recent_errors'))).hostLog).toBeNull()
  })
})

describe('dv_ops_switch_model', () => {
  it('requires the llm service', async () => {
    const harness = await start({ mount: ['agentDefaultModel'] })
    allowApproval(harness)
    expect(await fail(call(harness, 'dv_ops_switch_model', { provider: 'p', model: 'm' }, AGENT))).toContain('llm service is not mounted')
  })

  it('rejects a route that is not configured', async () => {
    const harness = await start()
    allowApproval(harness)
    expect(await fail(call(harness, 'dv_ops_switch_model', { provider: 'p', model: 'm' }, AGENT))).toContain('No LLM route "p" is configured')
  })

  it('rejects a route that no adapter serves', async () => {
    const harness = await start()
    allowApproval(harness)
    harness.llm.directory = [{ provider: 'p', displayName: 'P', settingsNs: '', settingsPath: [] }]
    expect(await fail(call(harness, 'dv_ops_switch_model', { provider: 'p', model: 'm' }, AGENT))).toContain('is declared but no adapter serves it')
  })

  it('rejects a route whose credential is not stored', async () => {
    const harness = await start()
    allowApproval(harness)
    harness.llm.providers = [{ id: 'p', name: 'P' }]
    harness.llm.directory = [{ provider: 'p', displayName: 'P', settingsNs: 'ns', settingsPath: ['providers', 'p'] }]
    harness.settings.descriptors = [descriptor('ns', { providers: { p: { apiKeyEnv: 'P_API_KEY' } } })]
    expect(await fail(call(harness, 'dv_ops_switch_model', { provider: 'p', model: 'm' }, AGENT)))
      .toContain('is not usable')
  })

  it('requires the default-model service', async () => {
    const harness = await start({ mount: ['llm', 'credentials', 'settings'] })
    allowApproval(harness)
    usableRoute(harness)
    expect(await fail(call(harness, 'dv_ops_switch_model', { provider: 'deepseek-official', model: 'm' }, AGENT)))
      .toContain('agent-default-model service is not mounted')
  })

  it('saves the selection with a reasoning effort', async () => {
    const harness = await start()
    allowApproval(harness)
    usableRoute(harness)
    const result = await ok<SwitchModelResult>(call(harness, 'dv_ops_switch_model', {
      provider: 'deepseek-official', model: 'deepseek-reasoner', reasoning_effort: 'high',
    }, AGENT))
    expect(result).toEqual({
      provider: 'deepseek-official', model: 'deepseek-reasoner', reasoningEffort: 'high',
      previous: { provider: 'deepseek-official', model: 'deepseek-chat' },
      route: { usable: true, credentialRef: null },
    })
    expect(harness.defaultModel.saved[0]).toMatchObject({ provider: 'deepseek-official', model: 'deepseek-reasoner', reasoningEffort: 'high' })
  })

  it('saves a selection without a reasoning effort', async () => {
    const harness = await start()
    allowApproval(harness)
    usableRoute(harness)
    const result = await ok<SwitchModelResult>(call(harness, 'dv_ops_switch_model', { provider: 'deepseek-official', model: 'deepseek-chat' }, AGENT))
    expect(result.reasoningEffort).toBeNull()
    expect(harness.defaultModel.saved[0]).not.toHaveProperty('reasoningEffort')
  })

  it('switches to a keyless route without a settings or credential seam', async () => {
    const harness = await start({ mount: ['llm', 'agentDefaultModel'] })
    allowApproval(harness)
    usableRoute(harness)
    const result = await ok<SwitchModelResult>(call(harness, 'dv_ops_switch_model', { provider: 'deepseek-official', model: 'deepseek-chat' }, AGENT))
    expect(result.route).toEqual({ usable: true, credentialRef: null })
  })

  it('is denied without an approval channel', async () => {
    const harness = await start()
    usableRoute(harness)
    expect(await fail(call(harness, 'dv_ops_switch_model', { provider: 'deepseek-official', model: 'm' }, AGENT))).toContain('Approval to change the default operator model')
  })
})

describe('dv_ops_config_get', () => {
  it('refuses a plugin outside the allow-list', async () => {
    const harness = await start()
    expect(await fail(call(harness, 'dv_ops_config_get', { plugin: 'other' }))).toContain('not in the harness-ops allow-list')
  })

  it('names an empty allow-list in the refusal', async () => {
    const harness = await start({ config: configWith({ allowedPlugins: [] }) })
    expect(await fail(call(harness, 'dv_ops_config_get', { plugin: 'llm-pi-ai' }))).toContain('(empty)')
  })

  it('requires the settings service', async () => {
    const harness = await start({ mount: [] })
    expect(await fail(call(harness, 'dv_ops_config_get', { plugin: 'llm-pi-ai' }))).toContain('settings service is not mounted')
  })

  it('reports a plugin that is not configurable', async () => {
    const harness = await start()
    expect(await fail(call(harness, 'dv_ops_config_get', { plugin: 'llm-pi-ai' }))).toContain('No configurable plugin "llm-pi-ai"')
  })

  it('returns the redacted settings view', async () => {
    const harness = await start()
    harness.settings.descriptors = [descriptor('llm-pi-ai', { providers: {} }, [{ path: ['providers', 'anthropic', 'apiKey'], set: true }])]
    const view = await ok<ConfigView>(call(harness, 'dv_ops_config_get', { plugin: 'llm-pi-ai' }))
    expect(view).toEqual({
      plugin: 'llm-pi-ai', revision: 1, value: { providers: {} }, schema: { type: 'object' },
      autoGenerate: false, secrets: [{ path: ['providers', 'anthropic', 'apiKey'], set: true }],
    })
  })
})

describe('dv_ops_config_set', () => {
  it('refuses a plugin outside the allow-list', async () => {
    const harness = await start()
    allowApproval(harness)
    expect(await fail(call(harness, 'dv_ops_config_set', { plugin: 'other', ops: [] }, AGENT))).toContain('not in the harness-ops allow-list')
  })

  it('requires the settings service', async () => {
    const harness = await start({ mount: [] })
    allowApproval(harness)
    expect(await fail(call(harness, 'dv_ops_config_set', { plugin: 'llm-pi-ai', ops: [] }, AGENT))).toContain('settings service is not mounted')
  })

  it('reports a plugin that is not configurable', async () => {
    const harness = await start()
    allowApproval(harness)
    expect(await fail(call(harness, 'dv_ops_config_set', { plugin: 'llm-pi-ai', ops: [] }, AGENT))).toContain('No configurable plugin "llm-pi-ai"')
  })

  it('applies set and unset edits and returns the new view', async () => {
    const harness = await start()
    allowApproval(harness)
    harness.settings.descriptors = [descriptor('llm-pi-ai', { providers: {} })]
    const result = await ok<ConfigSetResult>(call(harness, 'dv_ops_config_set', {
      plugin: 'llm-pi-ai',
      ops: [
        { op: 'set', path: ['providers', 'anthropic'], value: { apiKeyEnv: 'ANTHROPIC_OAUTH_TOKEN' } },
        { op: 'unset', path: ['providers', 'openai'] },
      ],
    }, AGENT))
    expect(result.applied).toBe(true)
    expect(result.revision).toBe(2)
    expect(harness.settings.writes[0]).toEqual({
      ns: 'llm-pi-ai',
      ops: [
        { op: 'set', path: ['providers', 'anthropic'], value: { apiKeyEnv: 'ANTHROPIC_OAUTH_TOKEN' } },
        { op: 'unset', path: ['providers', 'openai'] },
      ],
      expectedRevision: undefined,
    })
  })

  it('reports a settings namespace that vanished after the write', async () => {
    const harness = await start()
    allowApproval(harness)
    harness.settings.descriptors = [descriptor('llm-pi-ai', { providers: {} })]
    harness.settings.dropAfterWrite = true
    expect(await fail(call(harness, 'dv_ops_config_set', { plugin: 'llm-pi-ai', ops: [{ op: 'unset', path: ['providers'] }] }, AGENT)))
      .toContain('is no longer configurable after the write')
  })

  it('is denied without an approval channel', async () => {
    const harness = await start()
    harness.settings.descriptors = [descriptor('llm-pi-ai', { providers: {} })]
    expect(await fail(call(harness, 'dv_ops_config_set', { plugin: 'llm-pi-ai', ops: [] }, AGENT))).toContain('Approval to change plugin settings')
  })
})
