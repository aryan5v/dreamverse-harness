// @vitest-environment jsdom
/** The host reads routes once settings load and writes them through the revision fence. */
import { expect, it } from 'vitest'
import { createSubscriptionHost } from '../src/client/host.ts'
import { FakeForm } from './support.client.ts'

const signal = () => new AbortController().signal

it('reads a route, normalizing blank or non-string fields', async () => {
  const form = new FakeForm({ value: { providers: { anthropic: { apiKeyEnv: 'K', displayName: 'Work' }, blank: { apiKeyEnv: '', displayName: 4 } } } })
  const host = createSubscriptionHost(form)
  expect(await host.route('anthropic', signal())).toEqual({ apiKeyEnv: 'K', displayName: 'Work' })
  expect(await host.route('blank', signal())).toEqual({ apiKeyEnv: undefined, displayName: undefined })
  expect(await host.route('missing', signal())).toBeNull()
})

it('waits while the settings load, answers null when they are unavailable, and stops waiting when cancelled', async () => {
  const form = new FakeForm({ status: 'loading', value: undefined })
  const host = createSubscriptionHost(form)
  const pending = host.route('anthropic', signal())
  form.replace({ status: 'unavailable' })
  expect(await pending).toBeNull()
  const loading = new FakeForm({ status: 'loading', value: undefined })
  const controller = new AbortController()
  const waiting = createSubscriptionHost(loading).route('anthropic', controller.signal)
  loading.replace({ revision: 9 })
  controller.abort()
  await expect(waiting).rejects.toThrow('The read was cancelled.')
  const cancelled = new AbortController()
  cancelled.abort()
  await expect(createSubscriptionHost(new FakeForm()).route('x', cancelled.signal)).rejects.toThrow('cancelled')
})

it('writes one set or unset operation fenced at the current revision', async () => {
  const form = new FakeForm()
  const host = createSubscriptionHost(form)
  await host.setRoute('anthropic', { apiKeyEnv: 'KEY' })
  expect(form.mutate).toHaveBeenLastCalledWith([{ op: 'set', path: ['providers', 'anthropic'], value: { apiKeyEnv: 'KEY' } }], 3)
  await host.unsetRoute('anthropic')
  expect(form.mutate).toHaveBeenLastCalledWith([{ op: 'unset', path: ['providers', 'anthropic'] }], 3)
})

it('refuses route writes while the settings are unavailable, read-only, or changed elsewhere', async () => {
  await expect(createSubscriptionHost(new FakeForm({ status: 'unavailable' })).setRoute('a', {})).rejects.toThrow('Model settings are unavailable.')
  await expect(createSubscriptionHost(new FakeForm({ writable: false })).unsetRoute('a')).rejects.toThrow('unavailable')
  const conflicting = new FakeForm()
  conflicting.mutate.mockResolvedValue(false)
  await expect(createSubscriptionHost(conflicting).setRoute('a', {})).rejects.toThrow('Model settings changed. Try again.')
})
