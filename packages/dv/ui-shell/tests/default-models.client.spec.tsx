// @vitest-environment jsdom
/** Default model rows name the provider, and warn about a saved default that is no longer offered. */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ConfigForm, ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CloudModelSettings } from '@dv/ui-kit/cloud-model-settings.ts'
import { createRegistry } from '@dv/ui-kit/registries.ts'
import type { WireModelEntry } from '@dv/ui-kit/types.ts'
import { DefaultModels, type DefaultModelsProps } from '../src/client/DefaultModels.tsx'
import type { CodingAgent } from '@dv/ui-kit/coding-agents.ts'
import { CLAUDE_AGENT, CODEX_AGENT, OPENCODE_AGENT, agentsStore } from './coding-agents-support.client.ts'

beforeEach(() => { document.documentElement.lang = 'en' })
afterEach(cleanup)

function form<T>(value: T) {
  const snapshot: ConfigFormSnapshot<T> = { status: 'ready', mode: 'host', writable: true, revision: 3, value, base: {}, user: {} }
  return { getSnapshot: () => snapshot, subscribe: () => () => {}, mutate: vi.fn(async () => true),
    set: async () => true, unset: async () => true } satisfies ConfigForm<T>
}

const entry = (provider: string, model: string, display: string): WireModelEntry =>
  ({ modality: 'video', task: 't2v', provider, model, description: model, display_name: display, schema: {} })

function setup(defaults: Record<string, { provider: string; model: string }>, entries: WireModelEntry[] | Error,
  operator?: { saved?: string; offered?: readonly { id: string; displayName: string }[] | Error }, agents: readonly CodingAgent[] = []) {
  const providers = createRegistry<CloudModelSettings>(p => [p.id], p => p.name)
  providers.register({ id: 'reactor', name: 'Reactor', logo: () => null } as never)
  const mediaForm = form({ defaults, ...operator?.saved === undefined ? {} : { operator: operator.saved } })
  const llmForm = form({ provider: 'deepseek', model: 'chat' })
  const source: DefaultModelsProps['source'] = {
    llmForm, mediaForm,
    llmCatalog: vi.fn(async () => ({ groups: [{ id: 'deepseek', name: 'DeepSeek', models: [{ id: 'chat', name: 'Chat' }] }], routableProviders: ['deepseek'] }) as never),
    mediaCatalog: vi.fn(async () => { if (entries instanceof Error) throw entries; return entries }),
    operators: vi.fn(async () => {
      if (operator?.offered instanceof Error) throw operator.offered
      return operator?.offered ?? []
    }),
  }
  render(<DefaultModels source={source} providers={providers} codingAgents={agentsStore(agents).store} />)
  return { mediaForm, llmForm, source }
}

it('names the provider beside the saved default model, falling back to the capitalized id', async () => {
  setup({ video: { provider: 'reactor', model: 'fast' } }, [entry('reactor', 'fast', 'FastH3-Omni'), entry('uniserve', 'fast', 'FastH3-Omni')])
  const video = await screen.findByRole('button', { name: 'Video model' })
  await waitFor(() => { expect(video.textContent).toBe('FastH3-Omni · Reactor') })
  fireEvent.click(video)
  const menu = screen.getByRole('menu')
  expect(within(menu).getByRole('menuitem', { name: 'FastH3-Omni · Reactor' })).toBeTruthy()
  expect(within(menu).getByRole('menuitem', { name: 'FastH3-Omni · Uniserve' })).toBeTruthy()
})

it('warns about a default that is no longer offered and clears it on request', async () => {
  const { mediaForm } = setup({ video: { provider: 'reactor', model: 'retired' }, image: { provider: 'x', model: 'y' } },
    [entry('reactor', 'fast', 'FastH3-Omni')])
  const alerts = await screen.findAllByRole('alert')
  expect(alerts.map(alert => alert.textContent).join(' ')).toContain('retired is no longer available')
  expect(screen.getByRole('button', { name: 'Video model' }).textContent).toBe('retired · Unavailable')
  fireEvent.click(within(alerts[0]!).getByRole('button', { name: 'Use Auto' }))
  await waitFor(() => { expect(mediaForm.mutate).toHaveBeenCalledWith([{ op: 'set', path: ['defaults'], value: { image: { provider: 'x', model: 'y' } } }], 3) })
})

it('does not call a default stale while the generation catalog has not loaded', async () => {
  const { source } = setup({ video: { provider: 'reactor', model: 'retired' } }, new Error('offline'))
  await waitFor(() => { expect(source.mediaCatalog).toHaveBeenCalled() })
  expect(screen.queryByRole('alert')).toBeNull()
})

it('picks a model for a media type and returns it to Auto', async () => {
  const { mediaForm, source } = setup({}, [entry('reactor', 'fast', 'FastH3-Omni')])
  const row = await screen.findByRole('button', { name: 'Video model' })
  await waitFor(() => { expect(source.mediaCatalog).toHaveBeenCalled() })
  fireEvent.click(row)
  fireEvent.click(await screen.findByRole('menuitem', { name: 'FastH3-Omni · Reactor' }))
  await waitFor(() => { expect(mediaForm.mutate).toHaveBeenCalledWith([{ op: 'set', path: ['defaults'],
    value: { video: { provider: 'reactor', model: 'fast' } } }], 3) })
})

it('saves the director LLM and reports a refused write', async () => {
  const { llmForm } = setup({}, [])
  fireEvent.click(await screen.findByRole('button', { name: 'Director LLM' }))
  llmForm.mutate.mockResolvedValueOnce(false)
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Chat' }))
  expect((await screen.findByRole('alert')).textContent).toContain('Settings changed elsewhere')
  fireEvent.click(await screen.findByRole('button', { name: 'Director LLM' }))
  llmForm.mutate.mockRejectedValueOnce(new Error('transport'))
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Chat' }))
  await waitFor(() => { expect(screen.getByRole('alert').textContent).toContain('Could not save the default model') })
})

const claude = { id: 'claude-code', displayName: 'Claude Code' }

it('hides the Run conversations with row while the host offers no operator', async () => {
  const { source } = setup({}, [])
  await waitFor(() => { expect(source.operators).toHaveBeenCalled() })
  expect(screen.queryByRole('button', { name: 'Run conversations with' })).toBeNull()
})

it('hides the row when the operators cannot be listed', async () => {
  const { source } = setup({}, [], { offered: new Error('offline') })
  await waitFor(() => { expect(source.operators).toHaveBeenCalled() })
  expect(screen.queryByRole('button', { name: 'Run conversations with' })).toBeNull()
})

it('offers DreamVerse and each operator the host reports, and saves the choice', async () => {
  const { mediaForm } = setup({}, [], { offered: [claude] })
  const row = await screen.findByRole('button', { name: 'Run conversations with' })
  expect(row.textContent).toBe('DDreamVerse')
  fireEvent.click(row)
  const menu = screen.getByRole('menu')
  expect(within(menu).getByRole('menuitem', { name: /^DreamVerse · uses the LLM chosen below/ })).toBeTruthy()
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'Claude Code · uses its own agent loop and model' }))
  await waitFor(() => { expect(mediaForm.mutate).toHaveBeenCalledWith([{ op: 'set', path: ['operator'], value: 'claude-code' }], 3) })
})

it('shows the saved operator, a generic note for other harnesses, and DreamVerse when the saved one is gone', async () => {
  setup({}, [], { saved: 'claude-code', offered: [claude, { id: 'codex', displayName: 'Codex' }] })
  const row = await screen.findByRole('button', { name: 'Run conversations with' })
  await waitFor(() => { expect(row.textContent).toContain('Claude Code') })
  fireEvent.click(row)
  expect(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Codex · uses its own agent loop and model' })).toBeTruthy()
  cleanup()
  setup({}, [], { saved: 'gone', offered: [claude] })
  const stale = await screen.findByRole('button', { name: 'Run conversations with' })
  expect(stale.textContent).toBe('DDreamVerse')
})

it('draws brand marks for known routes and operators, and checks the saved choice in each menu', async () => {
  const providers = createRegistry<CloudModelSettings>(p => [p.id], p => p.name)
  const source: DefaultModelsProps['source'] = {
    llmForm: form({ provider: 'anthropic', model: 'sonnet' }),
    mediaForm: form({ defaults: {}, operator: 'claude-code' }),
    llmCatalog: vi.fn(async () => ({ groups: [
      { id: 'anthropic', name: 'Anthropic', models: [{ id: 'sonnet', name: 'Sonnet' }] },
      { id: 'deepseek', name: 'DeepSeek', models: [{ id: 'chat', name: 'Chat' }] },
    ], routableProviders: ['anthropic', 'deepseek'] }) as never),
    mediaCatalog: vi.fn(async () => []),
    operators: vi.fn(async () => [claude, { id: 'codex', displayName: 'Codex' }]),
  }
  render(<DefaultModels source={source} providers={providers} codingAgents={agentsStore().store} />)
  const director = await screen.findByRole('button', { name: 'Director LLM' })
  await waitFor(() => { expect(director.querySelector('svg[data-brand="anthropic"]')).not.toBeNull() })
  expect(director.querySelector('[title="Sonnet"]')).not.toBeNull()
  fireEvent.click(director)
  const llmMenu = screen.getByRole('menu')
  expect(within(llmMenu).getByRole('menuitem', { name: 'Sonnet' }).className).toMatch(/selected/)
  expect(within(llmMenu).getByRole('menuitem', { name: 'Chat' }).className).not.toMatch(/selected/)
  expect(within(llmMenu).getByRole('menuitem', { name: 'Chat' }).textContent).toBe('DChat')
  fireEvent.click(director)
  const operator = await screen.findByRole('button', { name: 'Run conversations with' })
  await waitFor(() => { expect(operator.querySelector('svg[data-brand="claude"]')).not.toBeNull() })
  fireEvent.click(operator)
  const operatorMenu = screen.getByRole('menu')
  expect(within(operatorMenu).getByRole('menuitem', { name: /^Codex · / }).querySelector('svg[data-brand="openai"]')).not.toBeNull()
  expect(within(operatorMenu).getByRole('menuitem', { name: /^Claude Code · / }).className).toMatch(/selected/)
})

it('keeps the saved director LLM without a catalog, and closes a menu on Escape', async () => {
  const providers = createRegistry<CloudModelSettings>(p => [p.id], p => p.name)
  const source: DefaultModelsProps['source'] = {
    llmForm: form({ provider: 'deepseek', model: 'chat' }), mediaForm: form({ defaults: {} }),
    llmCatalog: vi.fn(async () => { throw new Error('offline') }), mediaCatalog: vi.fn(async () => []), operators: vi.fn(async () => []),
  }
  render(<DefaultModels source={source} providers={providers} codingAgents={agentsStore().store} />)
  await waitFor(() => { expect(source.llmCatalog).toHaveBeenCalled() })
  expect(screen.getByRole('button', { name: 'Director LLM' }).textContent).toBe('Dchat')
  fireEvent.click(screen.getByRole('button', { name: 'Video model' }))
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
  await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
})

it('shows each coding agent\'s status in the operator menu and disables one that cannot run', async () => {
  const offered = [
    { id: 'claude-code', displayName: 'Claude Code' }, { id: 'codex', displayName: 'Codex' },
    { id: 'opencode', displayName: 'OpenCode' }, { id: 'other', displayName: 'Other' },
  ]
  setup({}, [], { offered }, [{ ...CLAUDE_AGENT, plan: undefined } as never, CODEX_AGENT, OPENCODE_AGENT])
  const row = await screen.findByRole('button', { name: 'Run conversations with' })
  await waitFor(() => { expect(row.textContent).toBe('DDreamVerse') })
  fireEvent.click(row)
  const menu = screen.getByRole('menu')
  await waitFor(() => { expect(within(menu).getByRole('menuitem', { name: 'Codex · signed out · run codex login' })).toBeTruthy() })
  expect(within(menu).getByRole('menuitem', { name: 'Claude Code · uses its own sign-in' }).hasAttribute('disabled')).toBe(false)
  expect(within(menu).getByRole('menuitem', { name: 'Codex · signed out · run codex login' }).hasAttribute('disabled')).toBe(true)
  expect(within(menu).getByRole('menuitem', { name: 'OpenCode · not installed' }).hasAttribute('disabled')).toBe(true)
  expect(within(menu).getByRole('menuitem', { name: 'Other · uses its own agent loop and model' })).toBeTruthy()
})

it('names the plan of a signed-in agent and warns when the saved agent cannot run', async () => {
  const { mediaForm } = setup({}, [], { saved: 'codex', offered: [{ id: 'claude-code', displayName: 'Claude Code' }, { id: 'codex', displayName: 'Codex' }] },
    [CLAUDE_AGENT, CODEX_AGENT])
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain('Codex is signed out · run codex login, so new conversations cannot start.')
  fireEvent.click(screen.getByRole('button', { name: 'Run conversations with' }))
  const menu = screen.getByRole('menu')
  expect(within(menu).getByRole('menuitem', { name: 'Claude Code · uses its own sign-in · Max' })).toBeTruthy()
  // The saved choice stays selectable so the menu still checks it.
  expect(within(menu).getByRole('menuitem', { name: 'Codex · signed out · run codex login' }).hasAttribute('disabled')).toBe(false)
  fireEvent.keyDown(document, { key: 'Escape' })
  fireEvent.click(within(alert).getByRole('button', { name: 'Use DreamVerse' }))
  await waitFor(() => { expect(mediaForm.mutate).toHaveBeenCalledWith([{ op: 'set', path: ['operator'], value: 'dreamverse' }], 3) })
})

it('writes the operator warning in Chinese', async () => {
  document.documentElement.lang = 'zh-CN'
  setup({}, [], { saved: 'opencode', offered: [{ id: 'opencode', displayName: 'OpenCode' }] }, [OPENCODE_AGENT])
  expect((await screen.findByRole('alert')).textContent).toContain('OpenCode未安装，新对话无法开始。')
})
