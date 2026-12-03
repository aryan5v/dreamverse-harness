// @vitest-environment jsdom
/** The operator choice: listing, the saved default, and which operator a new conversation runs on. */
import { afterEach, expect, it, vi } from 'vitest'
import {
  DREAMVERSE_OPERATOR, loadOperators, operatorForNewConversation, operatorOfPreset, resolveNewOperator, savedOperator,
  type OperatorInfo, type OperatorRemote, type OperatorSettingsForm,
} from '../src/client/operators.ts'

afterEach(() => { vi.useRealTimers() })

const claude: OperatorInfo = { id: 'claude-code', displayName: 'Claude Code' }
const remoteOf = (operators: OperatorRemote['session']['operators']): OperatorRemote => ({ session: { operators } })

function formOf(snapshots: Array<{ status: string; value?: { operator?: string } }>) {
  let index = 0
  const listeners = new Set<() => void>()
  const form: OperatorSettingsForm = {
    getSnapshot: () => snapshots[Math.min(index, snapshots.length - 1)]!,
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
  return { form, advance: () => { index += 1; for (const listener of [...listeners]) listener() }, listeners }
}

it('reads the operator an agentPreset projection names', () => {
  expect(operatorOfPreset('operator:claude-code')).toBe('claude-code')
  for (const value of ['standard', 'operator:', null, undefined]) expect(operatorOfPreset(value)).toBeUndefined()
})

it('lists the operators the host offers, and none when it cannot', async () => {
  expect(await loadOperators(remoteOf(async () => ({ ok: true, value: [claude] })))).toEqual([claude])
  expect(await loadOperators(remoteOf(async () => ({ ok: false })))).toEqual([])
  expect(await loadOperators(remoteOf(async () => { throw new Error('no method') }))).toEqual([])
})

it('runs a new conversation on the saved operator only while the host offers it', () => {
  expect(operatorForNewConversation('claude-code', [claude])).toBe('claude-code')
  expect(operatorForNewConversation('gone', [claude])).toBeUndefined()
  expect(operatorForNewConversation(DREAMVERSE_OPERATOR, [claude])).toBeUndefined()
  expect(operatorForNewConversation(undefined, [claude])).toBeUndefined()
})

it('reads the saved operator at once from a settled form', async () => {
  expect(await savedOperator(formOf([{ status: 'ready', value: { operator: 'claude-code' } }]).form)).toBe('claude-code')
  expect(await savedOperator(formOf([{ status: 'unavailable' }]).form)).toBeUndefined()
})

it('waits for a form that is loading, and gives up when it never loads', async () => {
  vi.useFakeTimers()
  const loading = formOf([{ status: 'loading' }, { status: 'loading' }, { status: 'ready', value: { operator: 'claude-code' } }])
  const waiting = savedOperator(loading.form)
  loading.advance()
  expect(loading.listeners.size).toBe(1)
  loading.advance()
  await expect(waiting).resolves.toBe('claude-code')
  expect(loading.listeners.size).toBe(0)
  const stuck = formOf([{ status: 'loading' }])
  const gaveUp = savedOperator(stuck.form)
  await vi.advanceTimersByTimeAsync(2000)
  await expect(gaveUp).resolves.toBeUndefined()
  expect(stuck.listeners.size).toBe(0)
})

it('resolves the operator of a new conversation from the settings and the host list', async () => {
  const saved = formOf([{ status: 'ready', value: { operator: 'claude-code' } }]).form
  const remote = remoteOf(async () => ({ ok: true, value: [claude] }))
  const configForms = { get: () => saved }
  expect(await resolveNewOperator({ session: remote.session, configForms })).toBe('claude-code')
  expect(await resolveNewOperator({ session: remoteOf(async () => ({ ok: true, value: [] })).session, configForms })).toBeUndefined()
  expect(await resolveNewOperator({ configForms })).toBeUndefined()
  expect(await resolveNewOperator({ session: remote.session })).toBeUndefined()
  const dreamverse = formOf([{ status: 'ready', value: { operator: 'dreamverse' } }]).form
  const list = vi.fn(async () => ({ ok: true as const, value: [claude] }))
  expect(await resolveNewOperator({ session: remoteOf(list).session, configForms: { get: () => dreamverse } })).toBeUndefined()
  expect(list).not.toHaveBeenCalled()
  expect(await resolveNewOperator({ session: remoteOf(list).session, configForms: { get: () => formOf([{ status: 'ready', value: {} }]).form } })).toBeUndefined()
})
