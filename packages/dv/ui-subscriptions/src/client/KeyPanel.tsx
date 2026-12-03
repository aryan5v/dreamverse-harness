/** The connect and disconnect panel of a card that stores one pasted credential: a token or an API key. */
import { useEffect, useId, useState } from 'react'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives'
import type { SubscriptionCard, SubscriptionPanelProps, SubscriptionStatus } from '@dv/ui-kit/cloud-subscriptions.ts'
import { pickText, useText, type PickText } from '@dv/ui-kit/locale.ts'
import type { SubscriptionHost } from './host.ts'
import css from './panel.module.css'

/** What one key-based card says and checks. */
export interface KeySpec {
  /** The `llm-pi-ai` route the credential serves. */
  route: string
  /** The credential reference the route names. */
  ref: string
  name: string
  /** Where to get the credential: a command to run, or a page to open. */
  instructions(this: void, text: PickText): { lead: string; command?: string; link?: { href: string; label: string } }
  tokenLabel(this: void, text: PickText): string
  tokenPlaceholder: string
  /** Whether the card offers an account label field, kept as the route's display name. */
  accountLabel: boolean
  /**
   * Reject a pasted value before anything is written.
   * @param value - the trimmed field value.
   * @param text - picks the Chinese or English string of a pair.
   * @returns the problem sentence, or null when the value is acceptable.
   */
  validate(this: void, value: string, text: PickText): string | null
  /**
   * Ask the provider whether a value works, without saving it.
   * @param value - the trimmed field value.
   * @param text - picks the Chinese or English string of a pair.
   * @returns the result sentence and whether it is a problem.
   */
  check?(this: void, value: string, text: PickText): Promise<{ message: string; problem: boolean }>
}

/**
 * Describe where a card stands, reading the route and the credential.
 * @param host - the host operations.
 * @param spec - the card's route and reference.
 * @param signal - cancels the read.
 * @returns the status the card shows.
 */
export async function readKeyStatus(host: SubscriptionHost, spec: Pick<KeySpec, 'route' | 'ref'>, signal: AbortSignal): Promise<SubscriptionStatus> {
  const route = await host.route(spec.route, signal)
  if (route?.apiKeyEnv !== spec.ref) return { state: 'missing' }
  if (!await host.configured(spec.ref)) return { state: 'attention', message: pickText('已保存的凭据缺失。请重新连接。', 'The saved credential is missing. Connect again.') }
  return route.displayName === undefined ? { state: 'connected' } : { state: 'connected', account: route.displayName }
}

/**
 * Connect: write the route, then store the credential.
 * @param host - the host operations.
 * @param spec - the card's route and reference.
 * @param value - the trimmed credential.
 * @param label - the trimmed account label, possibly empty.
 */
export async function connectKey(host: SubscriptionHost, spec: Pick<KeySpec, 'route' | 'ref'>, value: string, label: string): Promise<void> {
  await host.setRoute(spec.route, { apiKeyEnv: spec.ref, ...label === '' ? {} : { displayName: label } })
  await host.store(spec.ref, value)
}

/**
 * Disconnect: remove the route when it uses this card's credential, then the credential. A route another credential
 * serves stays.
 * @param host - the host operations.
 * @param spec - the card's route and reference.
 */
export async function disconnectKey(host: SubscriptionHost, spec: Pick<KeySpec, 'route' | 'ref'>): Promise<void> {
  const route = await host.route(spec.route, new AbortController().signal)
  if (route?.apiKeyEnv === spec.ref) await host.unsetRoute(spec.route)
  await host.remove(spec.ref)
}

/**
 * Build a card for a provider that takes one pasted credential.
 * @param host - the host operations.
 * @param spec - what the card says and checks.
 * @param fields - the card's identity and copy.
 * @returns the card.
 */
export function createKeyCard(
  host: SubscriptionHost,
  spec: KeySpec,
  fields: Pick<SubscriptionCard, 'id' | 'logo' | 'description'>,
): SubscriptionCard {
  const card: SubscriptionCard = {
    ...fields,
    name: spec.name,
    provides: ['llm'],
    routes: [spec.route],
    status: signal => readKeyStatus(host, spec, signal),
    disconnect: () => disconnectKey(host, spec),
    Panel: props => <KeyPanel host={host} spec={spec} card={card} {...props} />,
  }
  return card
}

type Outcome = { kind: 'error' | 'ok'; message: string }

/** The panel body: status, instructions, the credential fields, and Connect or Disconnect. */
function KeyPanel({ host, spec, card, onChanged, onClose }: SubscriptionPanelProps & {
  host: SubscriptionHost
  spec: KeySpec
  card: SubscriptionCard
}) {
  const text = useText()
  const [status, setStatus] = useState<SubscriptionStatus | undefined>(undefined)
  const [generation, setGeneration] = useState(0)
  const [token, setToken] = useState('')
  const [label, setLabel] = useState('')
  const [pending, setPending] = useState(false)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [replacing, setReplacing] = useState(false)
  const [copied, setCopied] = useState(false)
  const tokenId = useId()
  const labelId = useId()
  useEffect(() => {
    const controller = new AbortController()
    card.status(controller.signal).then(
      (next) => { if (!controller.signal.aborted) setStatus(next) },
      // The read was cancelled or the settings are unavailable; the panel keeps its last status.
      () => {},
    )
    return () => { controller.abort() }
  }, [card, generation])
  const instructions = spec.instructions(text)
  const { command } = instructions
  const { check } = spec
  const connected = status?.state === 'connected' || status?.state === 'attention'
  const run = async (action: () => Promise<Outcome | null>): Promise<void> => {
    setPending(true)
    setOutcome(null)
    try {
      setOutcome(await action())
    } catch (failure) {
      setOutcome({ kind: 'error', message: failure instanceof Error ? failure.message : text('操作失败。请重试。', 'That did not work. Try again.') })
    } finally { setPending(false) }
  }
  const connect = async (confirmed: boolean): Promise<Outcome | null> => {
    const value = token.trim()
    const problem = spec.validate(value, text)
    if (problem !== null) return { kind: 'error', message: problem }
    if (!confirmed) {
      const existing = await host.route(spec.route, new AbortController().signal)
      if (existing !== null && existing.apiKeyEnv !== spec.ref) {
        setReplacing(true)
        return null
      }
    }
    setReplacing(false)
    await connectKey(host, spec, value, label.trim())
    setToken('')
    setLabel('')
    setGeneration(value => value + 1)
    onChanged()
    return { kind: 'ok', message: text(`${spec.name} 已连接。`, `${spec.name} connected.`) }
  }
  const copy = async (command: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(command)
      setCopied(true)
    } catch (_denied) {
      // The browser refused clipboard access; the command stays on screen to copy by hand.
      setCopied(false)
    }
  }
  return <form className={css['panel']} onSubmit={(event) => { event.preventDefault(); void run(() => connect(false)) }}>
    <div className={css['status']}>
      <span className={css['dot']} data-tone={status?.state === 'connected' ? 'positive' : status?.state === 'attention' ? 'warning' : 'muted'} />
      <span>{status === undefined ? text('检查中…', 'Checking…')
        : status.state === 'connected' ? [text('已连接', 'Connected'), status.account].filter(Boolean).join(' · ')
          : status.state === 'attention' ? status.message : text('未连接', 'Not connected')}</span>
    </div>
    <p className={css['hint']}>{instructions.lead}</p>
    {command === undefined ? null : <div className={css['command']}>
      <code>{command}</code>
      <Button size="sm" variant="outline" onClick={() => { void copy(command) }}>
        {copied ? text('已复制', 'Copied') : text('复制', 'Copy')}
      </Button>
    </div>}
    {instructions.link === undefined ? null
      : <a className={css['hint']} href={instructions.link.href} target="_blank" rel="noreferrer">{instructions.link.label}</a>}
    <label className={css['field']} htmlFor={tokenId}>{spec.tokenLabel(text)}</label>
    <Input id={tokenId} type="password" autoComplete="new-password" value={token} disabled={pending}
      placeholder={connected ? text('已保存 · 粘贴新的以替换', 'Saved · paste a new one to replace it') : spec.tokenPlaceholder} onChange={(event) => { setToken(event.target.value) }} />
    {spec.accountLabel ? <>
      <label className={css['field']} htmlFor={labelId}>{text('账户标签（可选）', 'Account label (optional)')}</label>
      <Input id={labelId} type="text" value={label} disabled={pending} maxLength={60}
        placeholder={text('例如：工作账户', 'For example: Work account')} onChange={(event) => { setLabel(event.target.value) }} />
    </> : null}
    <p className={css['hint']}>{text('凭据保存在 Harness 凭据存储中，不会写入配置文件，也不会再次显示。',
      'The credential goes to the harness credential store, never to a config file, and is not shown again.')}</p>
    {replacing ? <>
      <p className={css['error']} role="alert">{text('此提供商已有其他凭据设置。继续将替换它。',
        'This provider already has another credential set up. Continuing replaces it.')}</p>
      <div className={css['actions']}>
        <Button variant="outline" disabled={pending} onClick={() => { setReplacing(false) }}>{text('取消', 'Cancel')}</Button>
        <Button variant="primary" disabled={pending} onClick={() => { void run(() => connect(true)) }}>{text('替换并连接', 'Replace and connect')}</Button>
      </div>
    </> : <div className={css['actions']}>
      <Button type="submit" variant="primary" disabled={pending || token.trim() === ''}>
        {pending ? text('请稍候…', 'Working…') : connected ? text('替换', 'Replace') : text('连接', 'Connect')}
      </Button>
      {check === undefined ? null : <Button variant="outline" disabled={pending || token.trim() === ''}
        onClick={() => { void run(async () => {
          const value = token.trim()
          const problem = spec.validate(value, text)
          if (problem !== null) return { kind: 'error', message: problem }
          const result = await check(value, text)
          return { kind: result.problem ? 'error' : 'ok', message: result.message }
        }) }}>{text('检查', 'Check key')}</Button>}
      {connected ? <Button variant="outline" disabled={pending} onClick={() => { void run(async () => {
        await card.disconnect()
        setGeneration(value => value + 1)
        onChanged()
        onClose()
        return null
      }) }}>{text('断开', 'Disconnect')}</Button> : null}
    </div>}
    {outcome === null ? null : <p className={css[outcome.kind === 'error' ? 'error' : 'success']} role={outcome.kind === 'error' ? 'alert' : 'status'}>{outcome.message}</p>}
  </form>
}
