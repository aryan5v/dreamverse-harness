// @vitest-environment jsdom
/** The host reads routes once settings load and writes them through the revision fence; secrets only reach credentials.set. */
import { expect, it, vi } from 'vitest'
import { createSubscriptionHost, type CredentialRemote } from '../src/client/host.ts'
import { FakeForm } from './support.client.ts'

const credentials = (overrides: Partial<CredentialRemote> = {}): CredentialRemote => ({
  describe: async refs => ({ ok: true, value: Object.fromEntries(refs.map(ref => [ref, { configured: ref === 'SET' }])) }),
  set: async () => ({ ok: true }),
  unset: async () => ({ ok: true }),
  ...overrides,
})
const signal = () => new AbortController().signal

it('reads a route, normalizing blank or non-string fields', async () => {
  const form = new FakeForm({ value: { providers: { anthropic: { apiKeyEnv: 'K', displayName: 'Work' }, blank: { apiKeyEnv: '', displayName: 4 } } } })
  const host = createSubscriptionHost(form, credentials())
  expect(await host.route('anthropic', signal())).toEqual({ apiKeyEnv: 'K', displayName: 'Work' })
  expect(await host.route('blank', signal())).toEqual({ apiKeyEnv: undefined, displayName: undefined })
  expect(await host.route('missing', signal())).toBeNull()
})

it('waits while the settings load, answers null when they are unavailable, and stops waiting when cancelled', async () => {
  const form = new FakeForm({ status: 'loading', value: undefined })
  const host = createSubscriptionHost(form, credentials())
  const pending = host.route('anthropic', signal())
  form.replace({ status: 'unavailable' })
  expect(await pending).toBeNull()
  const loading = new FakeForm({ status: 'loading', value: undefined })
  const controller = new AbortController()
  const waiting = createSubscriptionHost(loading, credentials()).route('anthropic', controller.signal)
  loading.replace({ revision: 9 })
  controller.abort()
  await expect(waiting).rejects.toThrow('The read was cancelled.')
  const cancelled = new AbortController()
  cancelled.abort()
  await expect(createSubscriptionHost(new FakeForm(), credentials()).route('x', cancelled.signal)).rejects.toThrow('cancelled')
})

it('writes one set or unset operation fenced at the current revision', async () => {
  const form = new FakeForm()
  const host = createSubscriptionHost(form, credentials())
  await host.setRoute('anthropic', { apiKeyEnv: 'ANTHROPIC_OAUTH_TOKEN' })
  expect(form.mutate).toHaveBeenLastCalledWith([{ op: 'set', path: ['providers', 'anthropic'], value: { apiKeyEnv: 'ANTHROPIC_OAUTH_TOKEN' } }], 3)
  await host.unsetRoute('anthropic')
  expect(form.mutate).toHaveBeenLastCalledWith([{ op: 'unset', path: ['providers', 'anthropic'] }], 3)
})

it('refuses route writes while the settings are unavailable, read-only, or changed elsewhere', async () => {
  await expect(createSubscriptionHost(new FakeForm({ status: 'unavailable' }), credentials()).setRoute('a', {})).rejects.toThrow('Model settings are unavailable.')
  await expect(createSubscriptionHost(new FakeForm({ writable: false }), credentials()).unsetRoute('a')).rejects.toThrow('unavailable')
  const conflicting = new FakeForm()
  conflicting.mutate.mockResolvedValue(false)
  await expect(createSubscriptionHost(conflicting, credentials()).setRoute('a', {})).rejects.toThrow('Model settings changed. Try again.')
})

it('reports whether a credential resolves and stores or removes it through the credential service', async () => {
  const set = vi.fn(async () => ({ ok: true }))
  const unset = vi.fn(async () => ({ ok: true }))
  const host = createSubscriptionHost(new FakeForm(), credentials({ set, unset }))
  expect(await host.configured('SET')).toBe(true)
  expect(await host.configured('OTHER')).toBe(false)
  await host.store('SET', 'secret')
  expect(set).toHaveBeenCalledWith('SET', 'secret')
  await host.remove('SET')
  expect(unset).toHaveBeenCalledWith('SET')
  const refusing = createSubscriptionHost(new FakeForm(), credentials({
    describe: async () => ({ ok: false }), set: async () => ({ ok: false }), unset: async () => ({ ok: false }),
  }))
  expect(await refusing.configured('SET')).toBe(false)
  await expect(refusing.store('SET', 'x')).rejects.toThrow('Could not store the credential.')
  await expect(refusing.remove('SET')).rejects.toThrow('Could not remove the credential.')
})
