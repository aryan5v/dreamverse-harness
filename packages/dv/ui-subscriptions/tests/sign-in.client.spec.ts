// @vitest-environment jsdom
/** The sign-in store follows one attempt stream, answers its prompts, and reloads the signed-in state when it ends. */
import { expect, it, vi } from 'vitest'
import { createChatGptSignIn, CHATGPT_FLOW_KEY, type AuthorizationRemote, type SignInFrame } from '../src/client/sign-in.ts'
import { fakeRemote } from './support.client.ts'

const flush = async (): Promise<void> => { for (let i = 0; i < 6; i++) await Promise.resolve() }
const settledAuthorized: SignInFrame = { type: 'settled', status: 'authorized' }

it('does nothing without an authorization namespace', async () => {
  const store = createChatGptSignIn(undefined, async () => {})
  await store.load()
  store.start()
  await store.answer('x')
  await store.decline()
  await store.cancel()
  await store.signOut()
  store.dispose()
  expect(store.getSnapshot()).toMatchObject({ offered: false, signedIn: false, attempt: undefined })
})

it('reads whether the host offers the flow and whether it is signed in, and keeps a refused list as an error', async () => {
  const listener = vi.fn()
  const { remote } = fakeRemote({ signedIn: true, inFlight: true })
  const store = createChatGptSignIn(remote, async () => {})
  const stop = store.subscribe(listener)
  await store.load()
  expect(store.getSnapshot()).toMatchObject({ offered: true, signedIn: true, inFlight: true, error: null })
  expect(listener).toHaveBeenCalled()
  stop()
  const none = createChatGptSignIn(fakeRemote({ offered: false }).remote, async () => {})
  await none.load()
  expect(none.getSnapshot().offered).toBe(false)
  const refused = createChatGptSignIn(fakeRemote({ listFails: true }).remote, async () => {})
  await refused.load()
  expect(refused.getSnapshot().error).toBe('list refused')
})

it('streams notices and a prompt, sends each answer once, and enables the route after an authorized settle', async () => {
  const onAuthorized = vi.fn(async () => {})
  const { remote, stream, calls, state } = fakeRemote()
  const store = createChatGptSignIn(remote, onAuthorized)
  store.start()
  store.start()
  expect(calls).toEqual([`begin ${CHATGPT_FLOW_KEY}`])
  expect(store.getSnapshot().attempt).toEqual({ status: 'running', notices: [] })
  stream.current.push({ type: 'notice', notice: { message: 'Open the page', url: 'https://auth.example/device', code: 'ABCD-1234' } })
  stream.current.push({ type: 'prompt', id: 'p1', prompt: { kind: 'select', message: 'Method', options: [{ id: 'device_code', label: 'Device code' }], preferred: 'device_code' } })
  await flush()
  expect(store.getSnapshot().attempt).toMatchObject({ status: 'running', notices: [{ code: 'ABCD-1234' }], prompt: { id: 'p1', kind: 'select' } })
  await store.answer('device_code')
  await store.answer('device_code')
  expect(calls.filter(call => call.startsWith('answer'))).toEqual([`answer ${CHATGPT_FLOW_KEY} p1 device_code`])
  state.signedIn = true
  stream.current.push(settledAuthorized)
  stream.current.end()
  await flush()
  expect(onAuthorized).toHaveBeenCalledOnce()
  expect(store.getSnapshot()).toMatchObject({ attempt: undefined, signedIn: true, error: null })
})

it('drops a withdrawn prompt only when its id matches, declines a prompt, and does not enable the route on a cancelled settle', async () => {
  const onAuthorized = vi.fn(async () => {})
  const { remote, stream, calls } = fakeRemote()
  const store = createChatGptSignIn(remote, onAuthorized)
  store.start()
  stream.current.push({ type: 'prompt', id: 'p1', prompt: { kind: 'text', message: 'Code', placeholder: 'x' } })
  await flush()
  stream.current.push({ type: 'prompt-withdrawn', id: 'other' })
  await flush()
  expect(store.getSnapshot().attempt).toMatchObject({ prompt: { id: 'p1' } })
  stream.current.push({ type: 'prompt-withdrawn', id: 'p1' })
  await flush()
  expect(store.getSnapshot().attempt).toEqual({ status: 'running', notices: [] })
  stream.current.push({ type: 'prompt', id: 'p2', prompt: { kind: 'secret', message: 'Secret' } })
  await flush()
  await store.decline()
  await store.decline()
  expect(calls.filter(call => call.startsWith('decline'))).toEqual([`decline ${CHATGPT_FLOW_KEY} p2`])
  stream.current.push({ type: 'settled', status: 'cancelled' })
  stream.current.end()
  await flush()
  expect(onAuthorized).not.toHaveBeenCalled()
  expect(store.getSnapshot().attempt).toBeUndefined()
})

it('reports a failed attempt, allows a restart, and reports a failed route write after authorization', async () => {
  const { remote, stream } = fakeRemote()
  const onAuthorized = vi.fn().mockRejectedValueOnce(new Error('route refused')).mockRejectedValueOnce('plain')
  const store = createChatGptSignIn(remote, onAuthorized)
  store.start()
  stream.current.fail(new Error('device code expired'))
  await flush()
  expect(store.getSnapshot().attempt).toEqual({ status: 'failed', message: 'device code expired' })
  store.start()
  expect(store.getSnapshot().attempt).toEqual({ status: 'running', notices: [] })
  stream.current.push(settledAuthorized)
  stream.current.end()
  await flush()
  expect(store.getSnapshot().error).toBe('route refused')
  store.start()
  stream.current.push(settledAuthorized)
  stream.current.end()
  await flush()
  expect(store.getSnapshot().error).toBe('plain')
  const stream$ = { [Symbol.asyncIterator]: () => ({
    // A stream that rejects with a non-Error, which the store reports through String().
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors
    next: () => Promise.reject('stream broke'),
  }) }
  const throwing: AuthorizationRemote = { ...remote, begin: () => stream$ }
  const raw = createChatGptSignIn(throwing, async () => {})
  raw.start()
  await flush()
  expect(raw.getSnapshot().attempt).toEqual({ status: 'failed', message: 'stream broke' })
})

it('cancels this browser\'s own attempt by closing its stream, and another browser\'s attempt through the host', async () => {
  const { remote, stream, calls, state } = fakeRemote({ inFlight: true })
  const store = createChatGptSignIn(remote, async () => {})
  await store.cancel()
  expect(calls).toEqual([`cancel ${CHATGPT_FLOW_KEY}`])
  state.inFlight = false
  store.start()
  stream.current.push({ type: 'notice', notice: { message: 'late' } })
  await store.cancel()
  expect(store.getSnapshot().attempt).toBeUndefined()
  expect(calls.filter(call => call.startsWith('cancel'))).toHaveLength(1)
  stream.current.push({ type: 'notice', notice: { message: 'after withdrawal' } })
  await flush()
  expect(store.getSnapshot().attempt).toBeUndefined()
  store.start()
  store.dispose()
  store.start()
  await flush()
  expect(calls.filter(call => call.startsWith('begin'))).toHaveLength(3)
})

it('keeps a refused answer, decline, cancel, or sign-out as an error, with a fallback sentence', async () => {
  const { remote, stream } = fakeRemote({ signedIn: true })
  const refusing = { ...remote, answer: async () => ({ ok: false }), decline: async () => ({ ok: false, error: { message: 'decline refused' } }),
    cancel: async () => ({ ok: false, error: { message: 'cancel refused' } }), signOut: async () => ({ ok: false, error: { message: 'out refused' } }) }
  const store = createChatGptSignIn(refusing, async () => {})
  store.start()
  stream.current.push({ type: 'prompt', id: 'p1', prompt: { kind: 'text', message: 'Code' } })
  await flush()
  await store.answer('1')
  expect(store.getSnapshot().error).toBe('The host refused the request.')
  stream.current.push({ type: 'prompt', id: 'p2', prompt: { kind: 'text', message: 'Code' } })
  await flush()
  await store.decline()
  expect(store.getSnapshot().error).toBe('decline refused')
  stream.current.end()
  await flush()
  await store.cancel()
  expect(store.getSnapshot().error).toBeNull()
  await store.signOut()
  expect(store.getSnapshot().error).toBe('out refused')
})

it('signs out through the host and reloads', async () => {
  const { remote, calls } = fakeRemote({ signedIn: true })
  const store = createChatGptSignIn(remote, async () => {})
  await store.load()
  expect(store.getSnapshot().signedIn).toBe(true)
  await store.signOut()
  expect(calls).toEqual([`signOut ${CHATGPT_FLOW_KEY}`])
  expect(store.getSnapshot().signedIn).toBe(false)
})
