// @vitest-environment jsdom
/** The Coding agents list: one row per detected CLI with status, Refresh, Update with its output, and Sign in with a copyable command. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createCodingAgents } from '@dv/ui-kit/coding-agents.ts'
import { CodingAgentsList, agentStatus } from '../src/client/CodingAgents.tsx'
import { CLAUDE_AGENT, CODEX_AGENT, OPENCODE_AGENT, agentsStore } from './coding-agents-support.client.ts'

beforeEach(() => { document.documentElement.lang = 'en' })
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** The list item of one agent, found by its name. */
const rowOf = (name: string): HTMLElement => screen.getByText(name, { selector: 'strong' }).closest('li')!

it('lists each agent with its version and status, and counts the ready ones', async () => {
  const { store } = agentsStore([CLAUDE_AGENT, CODEX_AGENT, OPENCODE_AGENT])
  render(<CodingAgentsList agents={store} />)
  expect(screen.getByRole('heading', { name: 'Coding agents' })).toBeTruthy()
  expect(screen.getByText('Checking…')).toBeTruthy()
  expect(await screen.findByText('1 ready')).toBeTruthy()
  const claude = rowOf('Claude Code')
  expect(within(claude).getByText('2.1.337', { selector: 'code' })).toBeTruthy()
  expect(within(claude).getByText('Signed in')).toBeTruthy()
  expect(within(claude).getByText('· Max')).toBeTruthy()
  expect(within(claude).queryByRole('button', { name: 'Sign in to Claude Code' })).toBeNull()
  expect(within(rowOf('Codex')).getByText('Signed out')).toBeTruthy()
  const opencode = rowOf('OpenCode')
  expect(within(opencode).getByText('Not installed')).toBeTruthy()
  expect(within(opencode).queryByRole('button')).toBeNull()
})

it('probes again on Check again', async () => {
  const { store, request } = agentsStore([CLAUDE_AGENT])
  render(<CodingAgentsList agents={store} />)
  await screen.findByText('1 ready')
  fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
  await waitFor(() => { expect(request.mock.calls.at(-1)?.[0]).toBe('api/external-harness/clis?refresh=1') })
  await waitFor(() => { expect(screen.getByRole('button', { name: 'Check again' }).hasAttribute('disabled')).toBe(false) })
})

it('runs the fixed update in place and shows its output, or the failure', async () => {
  const { store, request } = agentsStore([CLAUDE_AGENT], { data: { ok: true, output: 'Updated to 2.1.338' } })
  render(<CodingAgentsList agents={store} />)
  await screen.findByText('1 ready')
  const update = screen.getByRole('button', { name: 'Update Claude Code' })
  expect(update.getAttribute('title')).toBe('claude update')
  fireEvent.click(update)
  expect(screen.getByRole('button', { name: 'Update Claude Code' }).textContent).toBe('Updating…')
  expect((await screen.findByRole('status')).textContent).toBe('Ran claude update.')
  expect(screen.getByText('Updated to 2.1.338')).toBeTruthy()
  expect(request).toHaveBeenLastCalledWith('api/external-harness/clis/update', expect.objectContaining({ body: '{"id":"claude-code"}' }))
  cleanup()

  const failing = agentsStore([CLAUDE_AGENT], { error: 'Could not update Claude Code. Check the harness log.' })
  render(<CodingAgentsList agents={failing.store} />)
  await screen.findByText('1 ready')
  fireEvent.click(screen.getByRole('button', { name: 'Update Claude Code' }))
  expect((await screen.findByRole('alert')).textContent).toBe('claude update failed.')
  expect(screen.getByText('Could not update Claude Code. Check the harness log.')).toBeTruthy()
  cleanup()

  const silent = agentsStore([CLAUDE_AGENT], { data: { ok: false, output: '' } })
  render(<CodingAgentsList agents={silent.store} />)
  await screen.findByText('1 ready')
  fireEvent.click(screen.getByRole('button', { name: 'Update Claude Code' }))
  await screen.findByRole('alert')
  expect(document.querySelector('pre')).toBeNull()
})

it('shows the login command of a signed-out agent and copies it', async () => {
  const writeText = vi.fn(async (_text: string) => {})
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  const { store } = agentsStore([CODEX_AGENT])
  render(<CodingAgentsList agents={store} />)
  await screen.findByText('0 ready')
  const signIn = screen.getByRole('button', { name: 'Sign in to Codex' })
  expect(signIn.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(signIn)
  expect(screen.getByText('Run this in a terminal, then choose Check again:')).toBeTruthy()
  expect(screen.getByText('codex login', { selector: 'code' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
  expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy()
  expect(writeText).toHaveBeenCalledWith('codex login')
  fireEvent.click(signIn)
  expect(screen.queryByText('codex login', { selector: 'code' })).toBeNull()
})

it('says so when the browser refuses the clipboard', async () => {
  vi.stubGlobal('navigator', { clipboard: { writeText: async () => { throw new Error('denied') } } })
  const { store } = agentsStore([CODEX_AGENT])
  render(<CodingAgentsList agents={store} />)
  await screen.findByText('0 ready')
  fireEvent.click(screen.getByRole('button', { name: 'Sign in to Codex' }))
  fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Could not copy. Select the command instead.')
})

it('draws nothing on a host that reports no agents', async () => {
  const unavailable = agentsStore('unavailable')
  const { container } = render(<CodingAgentsList agents={unavailable.store} />)
  await waitFor(() => { expect(unavailable.store.getSnapshot().status).toBe('unavailable') })
  expect(container.innerHTML).toBe('')
  cleanup()
  const empty = agentsStore([])
  const second = render(<CodingAgentsList agents={empty.store} />)
  await waitFor(() => { expect(empty.store.getSnapshot().status).toBe('ready') })
  expect(second.container.innerHTML).toBe('')
})

it('renders Chinese copy and describes every status', async () => {
  document.documentElement.lang = 'zh-CN'
  const store = createCodingAgents(async () => Response.json({ data: [CLAUDE_AGENT] }))
  render(<CodingAgentsList agents={store} />)
  expect(await screen.findByText('1 个可用')).toBeTruthy()
  expect(screen.getByRole('heading', { name: '编程智能体' })).toBeTruthy()
  await act(async () => { await store.refresh(false) })
  const pick = (zh: string, en: string) => `${zh}|${en}`
  expect(agentStatus({ ...CLAUDE_AGENT, plan: undefined } as never, pick)).toEqual({ label: '已登录|Signed in', tone: 'positive' })
})
