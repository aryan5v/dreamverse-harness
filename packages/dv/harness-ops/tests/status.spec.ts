/** The `dv_ops_status` report builder and its route join against fake services. */
import { fileURLToPath } from 'node:url'
import { dirname } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildLlmRouteReports, buildStatusReport, type StatusDeps } from '../src/status.ts'

/** An existing folder for the disk facts. */
const PACKAGE_ROOT = dirname(fileURLToPath(new URL('../package.json', import.meta.url)))

/** A directory entry with the four required fields. */
function entry(provider: string, settingsNs: string, settingsPath: readonly string[], declared?: boolean) {
  return { provider, displayName: provider.toUpperCase(), settingsNs, settingsPath, ...declared === undefined ? {} : { declared } }
}

/** The full fake service set; individual tests remove the fields they mean to leave unmounted. */
function deps(): Required<StatusDeps> {
  return {
    llm: {
      listProviders: () => [{ id: 'deepseek-official', name: 'DeepSeek' }, { id: 'orphan', name: 'Orphan Route' }, { id: 'rejected-route', name: 'Rejected' }],
      listConfigurableProviders: () => [
        entry('deepseek-official', 'llm-deepseek', []),
        entry('llm-route', 'llm-pi-ai', ['providers', 'anthropic'], true),
        entry('no-ref', 'llm-ambient', ['profile']),
        entry('rejected-route', 'llm-pi-ai', ['providers', 'openai'], true),
        entry('bad-path', 'llm-bad', ['profile']),
      ],
    },
    settings: {
      describe: () => [
        { ns: 'llm-pi-ai', value: { providers: { anthropic: { apiKeyEnv: 'ANTHROPIC_OAUTH_TOKEN' }, openai: { apiKeyEnv: 'OPENAI_API_KEY' } } }, revision: 1 },
        { ns: 'llm-ambient', value: { profile: { baseURL: 'http://localhost' } }, revision: 2 },
        { ns: 'llm-bad', value: 'not-an-object', revision: 3 },
      ],
    },
    credentials: {
      describe: ref => Promise.resolve({ configured: ref !== 'OPENAI_API_KEY' }),
    },
    agentDefaultModel: {
      currentSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat', reasoningEffort: 'high' }),
    },
    dvModels: {
      list: () => [
        { modality: 'video', task: 't2v', provider: 'fastvideo', model: 'fasth3' },
        { modality: 'video', task: 'ref2v', provider: 'fastvideo', model: 'fasth3' },
        { modality: 'image', task: 't2i', provider: 'openrouter', model: 'flux' },
      ],
    },
    dvHardware: {
      list: () => [{
        id: 'gpu-1', label: 'GPU one', provider: 'fastvideo', transport: 'api', enabled: true, status: 'ready',
        reachable: true, busy: false, loadedModel: 'fasth3', loadingModel: null,
      }],
    },
    dvProject: {
      listProjects: () => [{ path: `${PACKAGE_ROOT}/sample-project` }],
    },
  }
}

describe('buildLlmRouteReports', () => {
  it('joins the directory with the live routes and resolves each credential', async () => {
    const routes = await buildLlmRouteReports(deps())
    expect(routes).toEqual([
      { provider: 'deepseek-official', displayName: 'DEEPSEEK-OFFICIAL', active: true, declared: false, credentialRef: null, credentialConfigured: null, usable: true, error: null },
      { provider: 'llm-route', displayName: 'LLM-ROUTE', active: false, declared: true, credentialRef: 'ANTHROPIC_OAUTH_TOKEN', credentialConfigured: true, usable: false, error: null },
      { provider: 'no-ref', displayName: 'NO-REF', active: false, declared: false, credentialRef: null, credentialConfigured: null, usable: false, error: null },
      { provider: 'rejected-route', displayName: 'REJECTED-ROUTE', active: true, declared: true, credentialRef: 'OPENAI_API_KEY', credentialConfigured: false, usable: false, error: null },
      { provider: 'bad-path', displayName: 'BAD-PATH', active: false, declared: false, credentialRef: null, credentialConfigured: null, usable: false, error: null },
      { provider: 'orphan', displayName: 'Orphan Route', active: true, declared: false, credentialRef: null, credentialConfigured: null, usable: true, error: null },
    ])
  })

  it('reports an adapter diagnostic and a dormant route with no credential as unusable', async () => {
    const routes = await buildLlmRouteReports({
      llm: {
        listProviders: () => [],
        listConfigurableProviders: () => [{ ...entry('broken', 'llm-broken', []), error: 'no api key configured' }],
      },
    })
    expect(routes).toEqual([
      { provider: 'broken', displayName: 'BROKEN', active: false, declared: false, credentialRef: null, credentialConfigured: null, usable: false, error: 'no api key configured' },
    ])
  })

  it('leaves a named credential unconfigured when no credential seam is mounted', async () => {
    const bare = deps()
    const routes = await buildLlmRouteReports({ llm: bare.llm, settings: bare.settings })
    expect(routes.find(route => route.provider === 'llm-route')).toMatchObject({ credentialRef: 'ANTHROPIC_OAUTH_TOKEN', credentialConfigured: null, usable: false })
  })

  it('reports no route without the llm seam', async () => {
    expect(await buildLlmRouteReports({ settings: deps().settings })).toEqual([])
  })

  it('treats a route whose settings namespace is absent as naming no credential', async () => {
    const routes = await buildLlmRouteReports({
      llm: { listProviders: () => [{ id: 'r', name: 'R' }], listConfigurableProviders: () => [] },
      settings: { describe: () => [] },
    })
    expect(routes).toEqual([{ provider: 'r', displayName: 'R', active: true, declared: false, credentialRef: null, credentialConfigured: null, usable: true, error: null }])
  })

  it('treats an empty or non-string apiKeyEnv as no credential', async () => {
    const routes = await buildLlmRouteReports({
      llm: {
        listProviders: () => [],
        listConfigurableProviders: () => [entry('empty', 'ns', ['a']), entry('wrong-type', 'ns', ['b']), entry('scalar', 'ns', ['c'])],
      },
      settings: {
        describe: () => [{ ns: 'ns', value: { a: { apiKeyEnv: '' }, b: { apiKeyEnv: 7 }, c: 'scalar' }, revision: 1 }],
      },
    })
    expect(routes.map(route => route.credentialRef)).toEqual([null, null, null])
  })
})

describe('buildStatusReport', () => {
  it('reports every seam when they are mounted', async () => {
    const report = await buildStatusReport(deps(), 1234)
    expect(report.generatedAt).toBe(1234)
    expect(report.defaultModel).toEqual({ provider: 'deepseek-official', model: 'deepseek-chat', reasoningEffort: 'high' })
    expect(report.llmRoutes).toHaveLength(6)
    expect(report.generationProviders).toEqual([
      { provider: 'fastvideo', models: ['fasth3'], tasks: ['ref2v', 't2v'], modalities: ['video'] },
      { provider: 'openrouter', models: ['flux'], tasks: ['t2i'], modalities: ['image'] },
    ])
    expect(report.hardware).toEqual([{
      id: 'gpu-1', label: 'GPU one', provider: 'fastvideo', transport: 'api', enabled: true, status: 'ready',
      reachable: true, busy: false, loadedModel: 'fasth3', loadingModel: null,
    }])
    expect(report.process).toMatchObject({ nodeVersion: process.version, platform: process.platform, arch: process.arch, pid: process.pid })
    expect(report.process.uptimeSec).toBeGreaterThanOrEqual(0)
    expect(report.process.freeDiskBytes).toBeGreaterThan(0)
    expect(report.process.totalDiskBytes).toBeGreaterThan(0)
    expect(report.process.projectsFolder).toBe(PACKAGE_ROOT)
  })

  it('reports the namespaces that are not mounted as absent', async () => {
    const report = await buildStatusReport({}, 7)
    expect(report).toMatchObject({
      generatedAt: 7,
      defaultModel: null,
      llmRoutes: [],
      generationProviders: [],
      hardware: null,
      process: { projectsFolder: null, freeDiskBytes: null, totalDiskBytes: null },
    })
  })

  it('reports a default model without a reasoning effort as null', async () => {
    const report = await buildStatusReport({ agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: 'm' }) } }, 1)
    expect(report.defaultModel).toEqual({ provider: 'p', model: 'm', reasoningEffort: null })
  })

  it('leaves the disk figures unknown when the projects folder cannot be read', async () => {
    const report = await buildStatusReport({ dvProject: { listProjects: () => [{ path: '/nonexistent-dvh-t7-harness-ops/project' }] } }, 1)
    expect(report.process.projectsFolder).toBe('/nonexistent-dvh-t7-harness-ops')
    expect(report.process.freeDiskBytes).toBeNull()
    expect(report.process.totalDiskBytes).toBeNull()
  })

  it('reports routes with no settings seam as keyless and usable when active', async () => {
    const full = deps()
    const report = await buildStatusReport({ llm: full.llm, credentials: full.credentials }, 1)
    expect(report.llmRoutes.find(route => route.provider === 'llm-route')).toMatchObject({ credentialRef: null, usable: false })
  })
})
