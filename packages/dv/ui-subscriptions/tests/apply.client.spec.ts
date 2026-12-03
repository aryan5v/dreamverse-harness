// @vitest-environment jsdom
/** The plugin registers the three cards, binds them to the settings form and credential service, and disposes the sign-in. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { SubscriptionCard } from '@dv/ui-kit/cloud-subscriptions.ts'
import { createRegistry } from '@dv/ui-kit/registries.ts'
import { apply, inject } from '../src/client/index.ts'
import { apply as applyHost } from '../src/index.ts'
import { FakeForm, fakeRemote } from './support.client.ts'

afterEach(cleanup)

function mount(authorization: unknown) {
  const registry = createRegistry<SubscriptionCard>(card => [card.id], card => card.name)
  const form = new FakeForm()
  const credentials = {
    describe: vi.fn(async (refs: string[]) => ({
      ok: true as const, value: Object.fromEntries(refs.map(ref => [ref, { configured: true }])),
    })),
    set: vi.fn(async () => ({ ok: true })),
    unset: vi.fn(async () => ({ ok: true })),
  }
  const discoverModels = vi.fn(async () => ({ ok: true, value: [] }))
  const disposers: (() => void)[] = []
  const effect = (register: () => (() => void) | undefined): void => {
    const dispose = register()
    if (dispose !== undefined) disposers.push(dispose)
  }
  const ctx = {
    dvSubscriptions: registry,
    configForms: { get: (namespace: string) => { expect(namespace).toBe('llm-pi-ai'); return form } },
    remote: { credentials, llm: { discoverModels }, ...authorization === undefined ? {} : { authorization } },
    effect,
    // The ChatGPT card waits for the `remote.authorization` namespace; a host without the controller never runs it.
    inject: (names: string[], callback: (scope: unknown) => void) => {
      expect(names).toEqual(['remote.authorization'])
      if (authorization !== undefined) callback({ remote: { authorization }, effect })
    },
  }
  apply(ctx as never)
  return { registry, form, credentials, discoverModels, disposers }
}

it('registers Claude, ChatGPT and OpenCode Go and disposes them', () => {
  const { registry, disposers } = mount(fakeRemote().remote)
  expect(inject).toContain('dvSubscriptions')
  expect(registry.getSnapshot().map(card => card.id)).toEqual(['claude', 'opencode-go', 'chatgpt'])
  for (const dispose of disposers) dispose()
  expect(registry.getSnapshot()).toEqual([])
})

it('leaves the ChatGPT card out on a host without the authorization controller', () => {
  const { registry } = mount(undefined)
  expect(registry.getSnapshot().map(card => card.id)).toEqual(['claude', 'opencode-go'])
})

it('connects Claude through the settings form and the credential service', async () => {
  const { registry, form, credentials } = mount(undefined)
  const claude = registry.getSnapshot()[0]!
  expect(await claude.status(new AbortController().signal)).toEqual({ state: 'missing' })
  form.replace({ value: { providers: { anthropic: { apiKeyEnv: 'ANTHROPIC_OAUTH_TOKEN' } } } })
  expect(await claude.status(new AbortController().signal)).toEqual({ state: 'connected' })
  expect(credentials.describe).toHaveBeenCalledWith(['ANTHROPIC_OAUTH_TOKEN'])
  await claude.disconnect()
  expect(form.mutate).toHaveBeenCalledWith([{ op: 'unset', path: ['providers', 'anthropic'] }], 3)
  expect(credentials.unset).toHaveBeenCalledWith('ANTHROPIC_OAUTH_TOKEN')
})

it('checks and stores an OpenCode Go key through model discovery and the credential service', async () => {
  const { registry, discoverModels, credentials, form } = mount(undefined)
  const opencode = registry.getSnapshot()[1]!
  const Panel = opencode.Panel
  render(createElement(Panel, { onChanged: () => {}, onClose: () => {} }))
  fireEvent.change(await screen.findByLabelText('API key'), { target: { value: 'oc-key' } })
  fireEvent.click(screen.getByRole('button', { name: 'Check key' }))
  expect(await screen.findByText('Key works.')).toBeTruthy()
  expect(discoverModels).toHaveBeenCalledWith('llm-pi-ai', { api: 'openai-completions', baseURL: 'https://opencode.ai/zen/go/v1', apiKey: 'oc-key' })
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  await screen.findByText('OpenCode Go connected.')
  expect(credentials.set).toHaveBeenCalledWith('OPENCODE_API_KEY', 'oc-key')
  expect(form.mutate).toHaveBeenCalledWith([{ op: 'set', path: ['providers', 'opencode-go'], value: { apiKeyEnv: 'OPENCODE_API_KEY' } }], 3)
})

it('turns the ChatGPT route on once the host reports the sign-in authorized', async () => {
  const remote = fakeRemote()
  const { registry, form } = mount(remote.remote)
  const Panel = registry.getSnapshot()[2]!.Panel
  render(createElement(Panel, { onChanged: () => {}, onClose: () => {} }))
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
  remote.state.signedIn = true
  act(() => { remote.stream.current.push({ type: 'settled', status: 'authorized' }); remote.stream.current.end() })
  await waitFor(() => { expect(form.mutate).toHaveBeenCalledWith([{ op: 'set', path: ['providers', 'openai-codex'], value: {} }], 3) })
})

it('treats the host plugin as an empty entry', () => {
  expect(() => { applyHost() }).not.toThrow()
})
