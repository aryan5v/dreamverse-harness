// @vitest-environment jsdom
/** Subscription cards list as connection rows and as add-drawer tiles, one entry per provider. */
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest'
import type { CloudModelSettings } from '@dv/ui-kit/cloud-model-settings.ts'
import type { SubscriptionCard, SubscriptionStatus } from '@dv/ui-kit/cloud-subscriptions.ts'
import { createRegistry } from '@dv/ui-kit/registries.ts'

vi.mock('@deepseek-ai/dsh-client-ui-settings-models/client', () => ({
  providerUsable: (row: { configured: boolean }) => row.configured,
  protocolChoices: () => ['openai'],
  ProviderEditor: ({ displayName }: { displayName: string }) => <div data-testid="editor">{displayName}</div>,
  CustomProviderCard: () => <div data-testid="custom" />,
}))

import { agentsStore } from './coding-agents-support.client.ts'
const { Connections, ModelsPage } = await import('../src/client/CloudModelsSettings.tsx')
const { CloudConnections } = await import('../src/client/cloud-connections.ts')
const { createLlmReadiness } = await import('../src/client/llm-readiness.ts')
const { claimsRoute } = await import('../src/client/Subscriptions.tsx')

beforeEach(() => { document.documentElement.lang = 'en' })
afterEach(cleanup)

interface FakeOptions {
  id: string
  name: string
  routes: string[]
  status: SubscriptionStatus | Error
  disconnect?: () => Promise<void>
}

function card({ id, name, routes, status, disconnect }: FakeOptions): SubscriptionCard & { read: Mock<() => Promise<SubscriptionStatus>> } {
  const read = vi.fn<() => Promise<SubscriptionStatus>>(async () => { if (status instanceof Error) throw status; return status })
  return {
    id, name, logo: () => <i data-testid={`logo-${id}`} />, description: text => text('中文说明', `Use ${name}`), provides: ['llm'], routes,
    status: read, disconnect: disconnect ?? (async () => {}), read,
    Panel: ({ onChanged, onClose }) => <div data-testid={`panel-${id}`}>
      <button type="button" onClick={onChanged}>Changed</button><button type="button" onClick={onClose}>Close panel</button>
    </div>,
  }
}

const NO_ROWS: never[] = []
const row = (provider: string, displayName: string, configured: boolean) => ({
  entry: { provider, displayName, active: true, settingsNs: 'llm-pi-ai', settingsPath: ['providers', provider] },
  configured, removable: false, apiKeyEnv: undefined, credential: { configured },
})

function setup(cards: SubscriptionCard[], rows: ReturnType<typeof row>[] = []) {
  const providers = createRegistry<CloudModelSettings>(p => [p.id], p => p.name)
  const subscriptions = createRegistry<SubscriptionCard>(c => [c.id], c => c.name)
  for (const entry of cards) subscriptions.register(entry)
  const connections = new CloudConnections()
  const page = { rows, namespaces: new Map([['llm-pi-ai', { revision: 1 }]]), writable: true, operations: {}, remove: async () => undefined, schema: {}, status: 'ready', t: (k: string) => k }
  render(<Connections providers={providers} connections={connections} subscriptions={subscriptions} page={page as never} />)
  return { connections, subscriptions }
}

it('lists a connected subscription as one row, with its account label, and hides the same route from the LLM rows', async () => {
  const claude = card({ id: 'claude', name: 'Claude', routes: ['anthropic'], status: { state: 'connected', account: 'Work' } })
  const { connections } = setup([claude], [row('anthropic', 'anthropic', true), row('deepseek', 'DeepSeek', true)])
  expect(await screen.findByText('Connected')).toBeTruthy()
  expect(screen.getByText('· Work')).toBeTruthy()
  expect(screen.getAllByText('LLM').length).toBeGreaterThan(0)
  expect(screen.queryByRole('button', { name: 'Manage anthropic' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Manage DeepSeek' })).toBeTruthy()
  expect(screen.getByText('2 connected')).toBeTruthy()
  connections.dispose()
})

it('keeps a route that an API key serves while its subscription card is not connected', async () => {
  const claude = card({ id: 'claude', name: 'Claude', routes: ['anthropic'], status: { state: 'missing' } })
  const { connections } = setup([claude], [row('anthropic', 'anthropic', true), row('opencode', 'OpenCode', false)])
  await waitFor(() => { expect(claude.read).toHaveBeenCalled() })
  expect(screen.getByRole('button', { name: 'Manage anthropic' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Add a connection' }))
  const drawer = screen.getByRole('dialog', { name: 'Add a connection' })
  // A sign-in card is one tile among the LLM providers, with no section of its own.
  expect(within(drawer).queryAllByRole('heading', { level: 4 })).toEqual([])
  expect(within(drawer).getByText('Anthropic')).toBeTruthy()
  expect(within(drawer).getAllByText('Claude')).toHaveLength(1)
  connections.dispose()
})

it('offers each sign-in card as a provider tile and hides an unconfigured route of the same provider', async () => {
  const claude = card({ id: 'claude', name: 'Claude', routes: ['anthropic'], status: { state: 'connected' } })
  const opencode = card({ id: 'opencode-go', name: 'OpenCode Go', routes: ['opencode-go'], status: { state: 'missing' } })
  const { connections } = setup([claude, opencode], [row('anthropic', 'anthropic', true), row('opencode-go', 'opencode-go', false), row('deepseek', 'DeepSeek', false)])
  await screen.findByText('Connected')
  fireEvent.click(screen.getByRole('button', { name: 'Add a connection' }))
  const drawer = screen.getByRole('dialog', { name: 'Add a connection' })
  expect(within(drawer).getByText('Use Claude')).toBeTruthy()
  expect(within(drawer).getByText('Connected')).toBeTruthy()
  expect(within(drawer).queryByText('Anthropic')).toBeNull()
  expect(within(drawer).queryByText('Opencode Go')).toBeNull()
  expect(within(drawer).getByText('DeepSeek')).toBeTruthy()
  const grid = within(drawer).getByText('Use Claude').closest('button')?.parentElement
  expect(grid?.contains(within(drawer).getByText('DeepSeek'))).toBe(true)
  fireEvent.click(within(drawer).getByRole('button', { name: 'Video' }))
  expect(within(drawer).queryByText('Use Claude')).toBeNull()
  fireEvent.click(within(drawer).getByRole('button', { name: 'LLM' }))
  fireEvent.change(within(drawer).getByRole('searchbox', { name: 'Search providers' }), { target: { value: 'zzz' } })
  expect(within(drawer).queryByText('Use Claude')).toBeNull()
  fireEvent.change(within(drawer).getByRole('searchbox', { name: 'Search providers' }), { target: { value: 'open' } })
  expect(within(drawer).getByText('Use OpenCode Go')).toBeTruthy()
  expect(within(drawer).queryByText('Use Claude')).toBeNull()
  connections.dispose()
})

it('opens the connect panel from a tile, passes it the refresh and close callbacks, and goes back', async () => {
  const claude = card({ id: 'claude', name: 'Claude', routes: ['anthropic'], status: { state: 'missing' } })
  const { connections } = setup([claude])
  await waitFor(() => { expect(claude.read).toHaveBeenCalledTimes(1) })
  fireEvent.click(screen.getByRole('button', { name: 'Add a connection' }))
  fireEvent.click(screen.getByText('Use Claude'))
  expect(screen.getByTestId('panel-claude')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Changed' }))
  await waitFor(() => { expect(claude.read).toHaveBeenCalledTimes(2) })
  fireEvent.click(screen.getByRole('button', { name: 'All connections' }))
  expect(screen.queryByTestId('panel-claude')).toBeNull()
  fireEvent.click(screen.getByText('Use Claude'))
  fireEvent.click(screen.getByRole('button', { name: 'Close panel' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  connections.dispose()
})

it('disconnects from the row and reads statuses again, and says so when the host refuses', async () => {
  let status: SubscriptionStatus = { state: 'connected' }
  const disconnect = vi.fn()
    .mockRejectedValueOnce(new Error('refused'))
    .mockImplementation(async () => { status = { state: 'missing' } })
  const claude = card({ id: 'claude', name: 'Claude', routes: ['anthropic'], status: { state: 'connected' }, disconnect })
  claude.read.mockImplementation(async () => status)
  const { connections } = setup([claude])
  fireEvent.click(await screen.findByRole('button', { name: 'Disconnect Claude' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Could not disconnect. Try again.')
  expect(screen.getByRole('button', { name: 'Disconnect Claude' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect Claude' }))
  await waitFor(() => { expect(screen.queryByRole('button', { name: 'Disconnect Claude' })).toBeNull() })
  expect(disconnect).toHaveBeenCalledTimes(2)
  expect(screen.getByText('0 connected')).toBeTruthy()
  connections.dispose()
})

it('shows a card that needs attention with a Manage action that opens its panel, and keeps rows while a status read fails', async () => {
  const claude = card({ id: 'claude', name: 'Claude', routes: ['anthropic'], status: { state: 'attention', message: 'The saved token is missing.' } })
  const broken = card({ id: 'broken', name: 'Broken', routes: [], status: new Error('down') })
  const { connections } = setup([claude, broken])
  expect(await screen.findByText('Needs attention')).toBeTruthy()
  expect(screen.getByText('· The saved token is missing.').getAttribute('title')).toBe('The saved token is missing.')
  await waitFor(() => { expect(broken.read).toHaveBeenCalled() })
  expect(screen.queryByText('Broken')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Manage Claude' }))
  expect(screen.getByTestId('panel-claude')).toBeTruthy()
  connections.dispose()
})

it('renders Chinese copy and answers whether a card claims a route', async () => {
  document.documentElement.lang = 'zh-CN'
  const claude = card({ id: 'claude', name: 'Claude', routes: ['anthropic'], status: { state: 'connected' } })
  const { connections } = setup([claude])
  expect(await screen.findByRole('button', { name: '断开 Claude' })).toBeTruthy()
  expect(screen.getAllByText('语言模型').length).toBeGreaterThan(0)
  const entries = [{ card: claude, status: { state: 'missing' } as SubscriptionStatus }, { card: claude, status: undefined }]
  expect(claimsRoute(entries, 'anthropic', true)).toBe(true)
  expect(claimsRoute(entries, 'anthropic', false)).toBe(false)
  expect(claimsRoute(entries, 'other', true)).toBe(false)
  connections.dispose()
})

it('ignores a status that settles after the row unmounted', async () => {
  let release: (value: SubscriptionStatus) => void = () => {}
  const claude = card({ id: 'claude', name: 'Claude', routes: [], status: { state: 'missing' } })
  claude.read.mockImplementation(() => new Promise<SubscriptionStatus>((resolve) => { release = resolve }))
  const { connections } = setup([claude])
  cleanup()
  await act(async () => { release({ state: 'connected' }) })
  connections.dispose()
})

it('draws the subscription rows on the Models page when the page is given the registry', async () => {
  const providers = createRegistry<CloudModelSettings>(p => [p.id], p => p.name)
  const subscriptions = createRegistry<SubscriptionCard>(c => [c.id], c => c.name)
  subscriptions.register(card({ id: 'claude', name: 'Claude', routes: ['anthropic'], status: { state: 'connected' } }))
  const connections = new CloudConnections()
  const loading = { status: 'loading', writable: false, revision: 0 }
  const form = { getSnapshot: () => loading, subscribe: () => () => {} }
  const owner = { rows: NO_ROWS, namespaces: new Map(), writable: true, operations: {}, remove: async () => undefined, schema: {}, status: 'ready', t: (key: string) => key }
  render(createElement(ModelsPage, {
    codingAgents: agentsStore().store,
    ...owner, providers, connections, readiness: createLlmReadiness(), subscriptions,
    source: {
      llmForm: form, mediaForm: form, llmCatalog: async () => ({ groups: [], routableProviders: [] }),
      mediaCatalog: async () => [], operators: async () => [],
    },
  } as never))
  expect(await screen.findByRole('button', { name: 'Disconnect Claude' })).toBeTruthy()
  connections.dispose()
})
