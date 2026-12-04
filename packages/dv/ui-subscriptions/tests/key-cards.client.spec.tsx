// @vitest-environment jsdom
/** The Claude and OpenCode Go cards: validation, the settings-then-credential write order, the replace guard, and disconnect. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SubscriptionCard } from '@dv/ui-kit/cloud-subscriptions.ts'
import { CLAUDE_COMMAND, CLAUDE_REF, claudeCard } from '../src/client/claude.ts'
import { OPENCODE_REF, openCodeGoCard } from '../src/client/opencode-go.ts'
import { ClaudeLogo, OpenCodeLogo } from '@dv/ui-kit/brand-marks.tsx'
import { fakeHost } from './support.client.ts'

const TOKEN = 'sk-ant-oat01-secret-value'
const signal = () => new AbortController().signal

beforeEach(() => { document.documentElement.lang = 'en' })
afterEach(cleanup)

function mountPanel(card: SubscriptionCard) {
  const onChanged = vi.fn()
  const onClose = vi.fn()
  const Panel = card.Panel
  render(<Panel onChanged={onChanged} onClose={onClose} />)
  return { onChanged, onClose }
}

it('describes the Claude card and draws the Claude mark', () => {
  const card = claudeCard(fakeHost().host)
  expect(card).toMatchObject({ id: 'claude', name: 'Claude', routes: ['anthropic'], provides: ['llm'], logo: ClaudeLogo })
  expect(card.description((_zh, en) => en)).toBe('Run DreamVerse on your Claude subscription.')
  expect(openCodeGoCard(fakeHost().host, vi.fn()).logo).toBe(OpenCodeLogo)
})

it('reads status from the route and the credential', async () => {
  const claude = (initial: Parameters<typeof fakeHost>[0]) => claudeCard(fakeHost(initial).host).status(signal())
  expect(await claude({})).toEqual({ state: 'missing' })
  expect(await claude({ routes: { anthropic: { apiKeyEnv: 'ANTHROPIC_API_KEY', displayName: undefined } }, credentials: ['ANTHROPIC_API_KEY'] })).toEqual({ state: 'missing' })
  expect(await claude({ routes: { anthropic: { apiKeyEnv: CLAUDE_REF, displayName: undefined } }, credentials: [CLAUDE_REF] })).toEqual({ state: 'connected' })
  expect(await claude({ routes: { anthropic: { apiKeyEnv: CLAUDE_REF, displayName: 'Work' } }, credentials: [CLAUDE_REF] })).toEqual({ state: 'connected', account: 'Work' })
  expect(await claude({ routes: { anthropic: { apiKeyEnv: CLAUDE_REF, displayName: undefined } } })).toMatchObject({ state: 'attention' })
})

it('shows the command with a copy button and a password field, and rejects a token without the prefix', async () => {
  const writeText = vi.fn(async () => {})
  Object.assign(navigator, { clipboard: { writeText } })
  const { log } = (() => { const h = fakeHost(); mountPanel(claudeCard(h.host)); return h })()
  expect(await screen.findByText('Not connected')).toBeTruthy()
  expect(screen.getByText(CLAUDE_COMMAND)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
  await waitFor(() => { expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy() })
  expect(writeText).toHaveBeenCalledWith(CLAUDE_COMMAND)
  const field = screen.getByLabelText<HTMLInputElement>('Claude token')
  expect(field.type).toBe('password')
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Connect' }).disabled).toBe(true)
  fireEvent.change(field, { target: { value: 'sk-ant-api03-nope' } })
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  expect((await screen.findByRole('alert')).textContent).toContain('sk-ant-oat01-')
  expect(log).toEqual([])
})

it('keeps the command visible when the browser refuses clipboard access', async () => {
  Object.assign(navigator, { clipboard: { writeText: async () => { throw new Error('denied') } } })
  mountPanel(claudeCard(fakeHost().host))
  fireEvent.click(await screen.findByRole('button', { name: 'Copy' }))
  await waitFor(() => { expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy() })
  expect(screen.getByText(CLAUDE_COMMAND)).toBeTruthy()
})

it('writes the route first and the credential second, keeps the label as the display name, and never shows the token again', async () => {
  const { host, log } = fakeHost()
  const { onChanged } = mountPanel(claudeCard(host))
  fireEvent.change(await screen.findByLabelText('Claude token'), { target: { value: `  ${TOKEN}  ` } })
  fireEvent.change(screen.getByLabelText('Account label (optional)'), { target: { value: 'Work' } })
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  expect(await screen.findByText('Claude connected.')).toBeTruthy()
  expect(log).toEqual(['set anthropic {"apiKeyEnv":"ANTHROPIC_OAUTH_TOKEN","displayName":"Work"}', `store ANTHROPIC_OAUTH_TOKEN ${TOKEN}`])
  expect(onChanged).toHaveBeenCalledOnce()
  expect(screen.getByLabelText<HTMLInputElement>('Claude token').value).toBe('')
  expect(document.body.innerHTML).not.toContain(TOKEN)
  expect((await screen.findByText('Connected · Work')).getAttribute('title')).toBe('Connected · Work')
})

it('leaves out the display name when no label is given', async () => {
  const { host, log } = fakeHost()
  mountPanel(claudeCard(host))
  fireEvent.change(await screen.findByLabelText('Claude token'), { target: { value: TOKEN } })
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  await screen.findByText('Claude connected.')
  expect(log[0]).toBe('set anthropic {"apiKeyEnv":"ANTHROPIC_OAUTH_TOKEN"}')
})

it('asks before replacing an existing API-key route, and writes nothing when cancelled', async () => {
  const { host, log } = fakeHost({ routes: { anthropic: { apiKeyEnv: 'ANTHROPIC_API_KEY', displayName: undefined } }, credentials: ['ANTHROPIC_API_KEY'] })
  mountPanel(claudeCard(host))
  fireEvent.change(await screen.findByLabelText('Claude token'), { target: { value: TOKEN } })
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  expect((await screen.findByRole('alert')).textContent).toContain('already has another credential')
  expect(log).toEqual([])
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Replace and connect' }))
  await screen.findByText('Claude connected.')
  expect(log).toEqual(['set anthropic {"apiKeyEnv":"ANTHROPIC_OAUTH_TOKEN"}', `store ANTHROPIC_OAUTH_TOKEN ${TOKEN}`])
})

it('reports a refused credential write in place', async () => {
  mountPanel(claudeCard(fakeHost({ failStore: true }).host))
  fireEvent.change(await screen.findByLabelText('Claude token'), { target: { value: TOKEN } })
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Could not store the credential.')
})

it('falls back to a generic sentence when a failure carries no message', async () => {
  const { host } = fakeHost()
  host.setRoute = async () => { throw 'broken' }
  mountPanel(claudeCard(host))
  fireEvent.change(await screen.findByLabelText('Claude token'), { target: { value: TOKEN } })
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  expect((await screen.findByRole('alert')).textContent).toBe('That did not work. Try again.')
})

it('disconnects: unsets the route, then the credential, and closes the panel', async () => {
  const { host, log, routes } = fakeHost({ routes: { anthropic: { apiKeyEnv: CLAUDE_REF, displayName: 'Work' } }, credentials: [CLAUDE_REF] })
  const { onChanged, onClose } = mountPanel(claudeCard(host))
  expect(await screen.findByText('Connected · Work')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Replace' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
  await waitFor(() => { expect(onClose).toHaveBeenCalledOnce() })
  expect(log).toEqual(['unset anthropic', `remove ${CLAUDE_REF}`])
  expect(routes.has('anthropic')).toBe(false)
  expect(onChanged).toHaveBeenCalledOnce()
})

it('disconnect leaves a route that another credential serves, and removes only the token', async () => {
  const { host, log } = fakeHost({ routes: { anthropic: { apiKeyEnv: 'ANTHROPIC_API_KEY', displayName: undefined } }, credentials: [CLAUDE_REF, 'ANTHROPIC_API_KEY'] })
  await claudeCard(host).disconnect()
  expect(log).toEqual([`remove ${CLAUDE_REF}`])
  const none = fakeHost({ credentials: [CLAUDE_REF] })
  await claudeCard(none.host).disconnect()
  expect(none.log).toEqual([`remove ${CLAUDE_REF}`])
})

it('shows a missing saved token as needing attention', async () => {
  mountPanel(claudeCard(fakeHost({ routes: { anthropic: { apiKeyEnv: CLAUDE_REF, displayName: undefined } } }).host))
  expect(await screen.findByText('The saved credential is missing. Connect again.')).toBeTruthy()
})

it('renders Chinese copy', async () => {
  document.documentElement.lang = 'zh-CN'
  mountPanel(claudeCard(fakeHost().host))
  expect(await screen.findByText('未连接')).toBeTruthy()
  expect(screen.getByRole('button', { name: '连接' })).toBeTruthy()
})

it('connects OpenCode Go with an API key and checks it through model discovery', async () => {
  const { host, log } = fakeHost()
  const discover = vi.fn().mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false })
  const card = openCodeGoCard(host, discover)
  expect(card).toMatchObject({ id: 'opencode-go', routes: ['opencode-go'] })
  expect(card.description((_zh, en) => en)).toContain('OpenCode Go')
  mountPanel(card)
  expect((await screen.findByRole('link', { name: 'Get a key from OpenCode' })).getAttribute('href')).toBe('https://opencode.ai/auth')
  expect(screen.queryByLabelText('Account label (optional)')).toBeNull()
  const field = await screen.findByLabelText('API key')
  fireEvent.change(field, { target: { value: 'oc-key' } })
  fireEvent.click(screen.getByRole('button', { name: 'Check key' }))
  expect(await screen.findByText('Key works.')).toBeTruthy()
  expect(discover).toHaveBeenCalledWith({ api: 'openai-completions', baseURL: 'https://opencode.ai/zen/go/v1', apiKey: 'oc-key' })
  fireEvent.click(screen.getByRole('button', { name: 'Check key' }))
  expect((await screen.findByRole('alert')).textContent).toBe('OpenCode did not accept this key.')
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  await screen.findByText('OpenCode Go connected.')
  expect(log).toEqual(['set opencode-go {"apiKeyEnv":"OPENCODE_API_KEY"}', 'store OPENCODE_API_KEY oc-key'])
  expect(await card.status(signal())).toEqual({ state: 'connected' })
  await card.disconnect()
  expect(log.slice(2)).toEqual(['unset opencode-go', `remove ${OPENCODE_REF}`])
})

it('rejects an OpenCode Go key that contains spaces before checking or writing anything', async () => {
  const { host, log } = fakeHost()
  const discover = vi.fn()
  mountPanel(openCodeGoCard(host, discover))
  fireEvent.change(await screen.findByLabelText('API key'), { target: { value: 'two words' } })
  fireEvent.click(screen.getByRole('button', { name: 'Check key' }))
  expect((await screen.findByRole('alert')).textContent).toContain('no spaces')
  expect(discover).not.toHaveBeenCalled()
  expect(log).toEqual([])
})

it('keeps the panel usable when the status read fails, and ignores a read that settles after it closed', async () => {
  const failing = fakeHost().host
  failing.route = async () => { throw new Error('settings down') }
  mountPanel(claudeCard(failing))
  expect(await screen.findByText('Checking…')).toBeTruthy()
  cleanup()
  const slow = fakeHost().host
  let release: (route: null) => void = () => {}
  slow.route = () => new Promise<null>((resolve) => { release = resolve })
  mountPanel(claudeCard(slow))
  cleanup()
  release(null)
  await Promise.resolve()
})
