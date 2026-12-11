// @vitest-environment jsdom
/** The plugin registers the ChatGPT card once the authorization namespace is ready and disposes the sign-in. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, expect, it } from 'vitest'
import type { SubscriptionCard } from '@dv/ui-kit/cloud-subscriptions.ts'
import { createRegistry } from '@dv/ui-kit/registries.ts'
import { apply, inject } from '../src/client/index.ts'
import { apply as applyHost } from '../src/index.ts'
import { FakeForm, fakeRemote } from './support.client.ts'

afterEach(cleanup)

function mount(authorization: unknown) {
  const registry = createRegistry<SubscriptionCard>(card => [card.id], card => card.name)
  const form = new FakeForm()
  const disposers: (() => void)[] = []
  const effect = (register: () => (() => void) | undefined): void => {
    const dispose = register()
    if (dispose !== undefined) disposers.push(dispose)
  }
  const ctx = {
    dvSubscriptions: registry,
    configForms: { get: (namespace: string) => { expect(namespace).toBe('llm-pi-ai'); return form } },
    remote: { ...authorization === undefined ? {} : { authorization } },
    effect,
    // The ChatGPT card waits for the `remote.authorization` namespace; a host without the controller never runs it.
    inject: (names: string[], callback: (scope: unknown) => void) => {
      expect(names).toEqual(['remote.authorization'])
      if (authorization !== undefined) callback({ remote: { authorization }, effect })
    },
  }
  apply(ctx as never)
  return { registry, form, disposers }
}

it('registers the ChatGPT card alone and disposes it', () => {
  const { registry, disposers } = mount(fakeRemote().remote)
  expect(inject).toEqual(['dvSubscriptions', 'configForms', 'remote'])
  expect(registry.getSnapshot().map(card => card.id)).toEqual(['chatgpt'])
  for (const dispose of disposers) dispose()
  expect(registry.getSnapshot()).toEqual([])
})

it('registers no card on a host without the authorization controller', () => {
  const { registry } = mount(undefined)
  expect(registry.getSnapshot()).toEqual([])
})

it('turns the ChatGPT route on once the host reports the sign-in authorized', async () => {
  const remote = fakeRemote()
  const { registry, form } = mount(remote.remote)
  const Panel = registry.getSnapshot()[0]!.Panel
  render(createElement(Panel, { onChanged: () => {}, onClose: () => {} }))
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
  remote.state.signedIn = true
  act(() => { remote.stream.current.push({ type: 'settled', status: 'authorized' }); remote.stream.current.end() })
  await waitFor(() => { expect(form.mutate).toHaveBeenCalledWith([{ op: 'set', path: ['providers', 'openai-codex'], value: {} }], 3) })
})

it('treats the host plugin as an empty entry', () => {
  expect(() => { applyHost() }).not.toThrow()
})
