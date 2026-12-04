// @vitest-environment jsdom
/** The ChatGPT card: unavailable without the authorization namespace, the sign-in attempt, and the route written after it. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OpenAiLogo } from '@dv/ui-kit/brand-marks.tsx'
import { CHATGPT_ROUTE, chatGptCard, enableChatGptRoute } from '../src/client/chatgpt.tsx'
import { createChatGptSignIn } from '../src/client/sign-in.ts'
import { fakeHost, fakeRemote } from './support.client.ts'

const signal = () => new AbortController().signal
beforeEach(() => { document.documentElement.lang = 'en' })
afterEach(cleanup)

function mount(options: Parameters<typeof fakeRemote>[0] = {}, hostOptions: Parameters<typeof fakeHost>[0] = {}, available = true) {
  const remoteState = fakeRemote(options)
  const hostState = fakeHost(hostOptions)
  const signIn = createChatGptSignIn(available ? remoteState.remote : undefined, () => enableChatGptRoute(hostState.host))
  const card = chatGptCard(hostState.host, signIn, available)
  const onChanged = vi.fn()
  const onClose = vi.fn()
  const Panel = card.Panel
  render(<Panel onChanged={onChanged} onClose={onClose} />)
  return { ...remoteState, ...hostState, card, onChanged, onClose, signIn }
}

it('describes the card', () => {
  const { card } = mount()
  expect(card).toMatchObject({ id: 'chatgpt', name: 'ChatGPT', routes: [CHATGPT_ROUTE], provides: ['llm'], logo: OpenAiLogo })
  expect(card.description((_zh, en) => en)).toContain('Sign in with ChatGPT')
})

it('says sign-in is not available when the host mounts no authorization namespace', async () => {
  mount({}, {}, false)
  expect(screen.getByText('Sign in with ChatGPT is not available on this host.')).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
})

it('says the same when the host does not offer the ChatGPT flow', async () => {
  mount({ offered: false })
  expect(await screen.findByText('Sign in with ChatGPT is not available on this host.')).toBeTruthy()
})

it('shows the sign-in page link and code, answers a prompt, writes the route after authorization, and then shows Sign out', async () => {
  const { stream, state, routes, log, onChanged } = mount()
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
  expect(screen.getByText('Starting sign-in…')).toBeTruthy()
  act(() => {
    stream.current.push({ type: 'notice', notice: { message: 'Open this page and enter the code.', url: 'https://auth.example/device', code: 'ABCD-1234' } })
    stream.current.push({ type: 'notice', notice: { message: 'Waiting for you.' } })
    stream.current.push({ type: 'prompt', id: 'p1', prompt: { kind: 'select', message: 'How to sign in', preferred: 'device_code',
      options: [{ id: 'browser', label: 'Browser' }, { id: 'device_code', label: 'Device code', description: 'Works remotely' }] } })
  })
  expect((await screen.findByRole('link', { name: 'https://auth.example/device' })).getAttribute('href')).toBe('https://auth.example/device')
  expect(screen.getByText('ABCD-1234')).toBeTruthy()
  const group = screen.getByRole('group', { name: 'How to sign in' })
  expect(within(group).getAllByRole('button').map(button => button.textContent)).toEqual(['Device code', 'Browser'])
  fireEvent.click(within(group).getByRole('button', { name: 'Device code' }))
  state.signedIn = true
  act(() => {
    stream.current.push({ type: 'settled', status: 'authorized' })
    stream.current.end()
  })
  expect(await screen.findByRole('button', { name: 'Sign out' })).toBeTruthy()
  expect(log).toEqual(['set openai-codex {}'])
  expect(routes.get(CHATGPT_ROUTE)).toEqual({ apiKeyEnv: undefined, displayName: undefined })
  await waitFor(() => { expect(screen.getByText('Connected')).toBeTruthy() })
  expect(onChanged).toHaveBeenCalled()
})

it('submits a typed prompt, declines one, and cancels the attempt', async () => {
  const { stream, calls } = mount()
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
  act(() => { stream.current.push({ type: 'prompt', id: 'p1', prompt: { kind: 'secret', message: 'Paste the code', placeholder: 'code' } }) })
  const field = await screen.findByLabelText('Paste the code') as HTMLInputElement
  expect(field.type).toBe('password')
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Submit' }).disabled).toBe(true)
  fireEvent.change(field, { target: { value: '123' } })
  fireEvent.click(screen.getByRole('button', { name: 'Submit' }))
  await waitFor(() => { expect(calls).toContain('answer llm-pi-ai/openai-codex p1 123') })
  act(() => { stream.current.push({ type: 'prompt', id: 'p2', prompt: { kind: 'text', message: 'Name' } }) })
  expect((await screen.findByLabelText<HTMLInputElement>('Name')).type).toBe('text')
  fireEvent.click(screen.getByRole('button', { name: 'Decline' }))
  await waitFor(() => { expect(calls).toContain('decline llm-pi-ai/openai-codex p2') })
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(await screen.findByRole('button', { name: 'Sign in with ChatGPT' })).toBeTruthy()
})

it('shows a failed attempt and offers another try', async () => {
  const { stream } = mount()
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }))
  act(() => { stream.current.fail(new Error('code expired')) })
  expect((await screen.findByRole('alert')).textContent).toBe('Sign-in failed: code expired')
  expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
})

it('lets the user cancel an attempt another browser started', async () => {
  const { calls } = mount({ inFlight: true })
  expect(await screen.findByText('Another browser is signing in.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  await waitFor(() => { expect(calls).toContain('cancel llm-pi-ai/openai-codex') })
})

it('offers to finish connecting when signed in without the route, and writes it', async () => {
  const { log, routes, onChanged } = mount({ signedIn: true })
  expect(await screen.findByText('Signed in, not turned on yet.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Finish connecting' }))
  await waitFor(() => { expect(routes.has(CHATGPT_ROUTE)).toBe(true) })
  expect(log).toEqual(['set openai-codex {}'])
  expect(await screen.findByText('Connected')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Finish connecting' })).toBeNull()
  expect(onChanged).toHaveBeenCalled()
})

it('signs out, then removes the route, and closes the panel', async () => {
  const route = { [CHATGPT_ROUTE]: { apiKeyEnv: undefined, displayName: undefined } }
  const { calls, log, routes, onClose } = mount({ signedIn: true }, { routes: route })
  expect(await screen.findByText('Connected')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
  await waitFor(() => { expect(onClose).toHaveBeenCalledOnce() })
  expect(calls).toContain('signOut llm-pi-ai/openai-codex')
  expect(log).toEqual(['unset openai-codex'])
  expect(routes.has(CHATGPT_ROUTE)).toBe(false)
})

it('reports a route write that fails, with a generic sentence for a non-error failure', async () => {
  const { host } = (() => { const h = mount({ signedIn: true }); return h })()
  host.setRoute = async () => { throw new Error('settings changed') }
  fireEvent.click(await screen.findByRole('button', { name: 'Finish connecting' }))
  expect((await screen.findByRole('alert')).textContent).toBe('settings changed')
  host.setRoute = async () => { throw 'broken' }
  fireEvent.click(screen.getByRole('button', { name: 'Finish connecting' }))
  await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('That did not work. Try again.') })
})

it('shows a refused host call as an error', async () => {
  mount({ listFails: true })
  expect((await screen.findByRole('alert')).textContent).toBe('list refused')
})

it('reads the status from the route and the signed-in state', async () => {
  const status = async (remote: Parameters<typeof fakeRemote>[0], host: Parameters<typeof fakeHost>[0], available = true) => {
    const remoteState = fakeRemote(remote)
    const hostState = fakeHost(host)
    const signIn = createChatGptSignIn(available ? remoteState.remote : undefined, async () => {})
    return await chatGptCard(hostState.host, signIn, available).status(signal())
  }
  const route = { [CHATGPT_ROUTE]: { apiKeyEnv: undefined, displayName: undefined } }
  expect(await status({}, {})).toEqual({ state: 'missing' })
  expect(await status({ signedIn: true }, { routes: route })).toEqual({ state: 'connected' })
  expect(await status({}, { routes: route })).toMatchObject({ state: 'attention', message: 'Not signed in to ChatGPT.' })
  expect(await status({ signedIn: true }, {})).toMatchObject({ state: 'attention', message: 'Signed in, not turned on yet.' })
  expect(await status({}, { routes: route }, false)).toMatchObject({ state: 'attention' })
})

it('disconnects without a route to remove, and keeps the route write order', async () => {
  const remoteState = fakeRemote({ signedIn: true })
  const hostState = fakeHost()
  const signIn = createChatGptSignIn(remoteState.remote, async () => {})
  await chatGptCard(hostState.host, signIn, true).disconnect()
  expect(remoteState.calls).toEqual(['signOut llm-pi-ai/openai-codex'])
  expect(hostState.log).toEqual([])
  await enableChatGptRoute(hostState.host)
  await enableChatGptRoute(hostState.host)
  expect(hostState.log).toEqual(['set openai-codex {}'])
})

it('renders Chinese copy', async () => {
  document.documentElement.lang = 'zh-CN'
  mount({ offered: false })
  expect(await screen.findByText('此主机不支持使用 ChatGPT 登录。')).toBeTruthy()
  cleanup()
  mount()
  expect(await screen.findByRole('button', { name: '使用 ChatGPT 登录' })).toBeTruthy()
})

it('keeps the panel usable when the settings read fails', async () => {
  const remoteState = fakeRemote()
  const hostState = fakeHost()
  hostState.host.route = async () => { throw new Error('settings down') }
  const signIn = createChatGptSignIn(remoteState.remote, async () => {})
  const Panel = chatGptCard(hostState.host, signIn, true).Panel
  render(<Panel onChanged={() => {}} onClose={() => {}} />)
  expect(await screen.findByRole('button', { name: 'Sign in with ChatGPT' })).toBeTruthy()
  expect(screen.getByText('Checking…')).toBeTruthy()
})

it('ignores a status that settles after the panel closed', async () => {
  const remoteState = fakeRemote()
  const hostState = fakeHost()
  let release: (route: null) => void = () => {}
  hostState.host.route = () => new Promise<null>((resolve) => { release = resolve })
  const signIn = createChatGptSignIn(remoteState.remote, async () => {})
  const Panel = chatGptCard(hostState.host, signIn, true).Panel
  render(<Panel onChanged={() => {}} onClose={() => {}} />)
  await screen.findByText('Checking…')
  cleanup()
  await act(async () => { release(null) })
})
