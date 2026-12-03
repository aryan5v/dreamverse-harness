/** The ChatGPT card: "Sign in with ChatGPT" through the host's authorization flow, then the `openai-codex` route. */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives'
import type { SubscriptionCard, SubscriptionPanelProps, SubscriptionStatus } from '@dv/ui-kit/cloud-subscriptions.ts'
import { pickText, useText } from '@dv/ui-kit/locale.ts'
import type { SubscriptionHost } from './host.ts'
import { ChatGptLogo } from './logos.tsx'
import css from './panel.module.css'
import type { ChatGptSignIn, SignInPrompt } from './sign-in.ts'

/** The pi-ai route the ChatGPT subscription serves. */
export const CHATGPT_ROUTE = 'openai-codex'

/**
 * Build the ChatGPT card.
 * @param host - the host operations.
 * @param signIn - the sign-in store.
 * @param available - whether the host mounts the authorization namespace.
 * @returns the card.
 */
export function chatGptCard(host: SubscriptionHost, signIn: ChatGptSignIn, available: boolean): SubscriptionCard {
  const card: SubscriptionCard = {
    id: 'chatgpt',
    name: 'ChatGPT',
    logo: ChatGptLogo,
    description: text => text('使用 ChatGPT 账户登录，在 DreamVerse 中使用 GPT 模型。', 'Sign in with ChatGPT to run DreamVerse on GPT models.'),
    provides: ['llm'],
    routes: [CHATGPT_ROUTE],
    async status(signal): Promise<SubscriptionStatus> {
      await signIn.load()
      const route = await host.route(CHATGPT_ROUTE, signal)
      const { signedIn } = signIn.getSnapshot()
      if (route !== null && signedIn) return { state: 'connected' }
      if (route !== null) return { state: 'attention', message: pickText('未登录 ChatGPT。', 'Not signed in to ChatGPT.') }
      return signedIn ? { state: 'attention', message: pickText('已登录，尚未启用。', 'Signed in, not turned on yet.') } : { state: 'missing' }
    },
    async disconnect() {
      await signIn.signOut()
      if (await host.route(CHATGPT_ROUTE, new AbortController().signal) !== null) await host.unsetRoute(CHATGPT_ROUTE)
    },
    Panel: props => <ChatGptPanel host={host} signIn={signIn} available={available} card={card} {...props} />,
  }
  return card
}

/** Write the route once, leaving a route the user already has. */
export async function enableChatGptRoute(host: SubscriptionHost): Promise<void> {
  if (await host.route(CHATGPT_ROUTE, new AbortController().signal) === null) await host.setRoute(CHATGPT_ROUTE, {})
}

function PromptForm({ prompt, signIn }: { prompt: SignInPrompt; signIn: ChatGptSignIn }) {
  const text = useText()
  const [value, setValue] = useState('')
  if (prompt.kind === 'select') {
    const { preferred } = prompt
    const options = [...prompt.options].sort((a, b) => Number(b.id === preferred) - Number(a.id === preferred))
    return <div className={css['field']} role="group" aria-label={prompt.message}>
      <span>{prompt.message}</span>
      <div className={css['actions']}>
        {options.map(option => <Button key={option.id} variant={option.id === preferred ? 'primary' : 'outline'} title={option.description}
          onClick={() => { void signIn.answer(option.id) }}>{option.label}</Button>)}
      </div>
    </div>
  }
  return <form className={css['field']} onSubmit={(event) => { event.preventDefault(); void signIn.answer(value) }}>
    <label>{prompt.message}
      <Input type={prompt.kind === 'secret' ? 'password' : 'text'} autoComplete="off" value={value}
        {...prompt.placeholder === undefined ? {} : { placeholder: prompt.placeholder }}
        onChange={(event) => { setValue(event.target.value) }} />
    </label>
    <div className={css['actions']}>
      <Button type="submit" variant="primary" disabled={value === ''}>{text('提交', 'Submit')}</Button>
      <Button variant="outline" onClick={() => { void signIn.decline() }}>{text('拒绝', 'Decline')}</Button>
    </div>
  </form>
}

function ChatGptPanel({ host, signIn, available, card, onChanged, onClose }: SubscriptionPanelProps & {
  host: SubscriptionHost
  signIn: ChatGptSignIn
  available: boolean
  card: SubscriptionCard
}) {
  const text = useText()
  const state = useSyncExternalStore(signIn.subscribe, signIn.getSnapshot)
  const [loaded, setLoaded] = useState(false)
  const [status, setStatus] = useState<SubscriptionStatus | undefined>(undefined)
  const [generation, setGeneration] = useState(0)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const seenSignedIn = useRef<boolean | undefined>(undefined)
  useEffect(() => { void signIn.load().then(() => { setLoaded(true) }) }, [signIn])
  useEffect(() => {
    const controller = new AbortController()
    card.status(controller.signal).then(
      (next) => { if (!controller.signal.aborted) setStatus(next) },
      // The settings read was cancelled or unavailable; the panel keeps its last status.
      () => {},
    )
    return () => { controller.abort() }
  }, [card, generation, state.signedIn])
  useEffect(() => {
    if (seenSignedIn.current !== undefined && seenSignedIn.current !== state.signedIn) onChanged()
    seenSignedIn.current = state.signedIn
  }, [state.signedIn, onChanged])
  if (!available || (loaded && !state.offered)) {
    return <div className={css['panel']}>
      <p className={css['hint']}>{text('此主机不支持使用 ChatGPT 登录。', 'Sign in with ChatGPT is not available on this host.')}</p>
    </div>
  }
  const attempt = state.attempt
  const run = async (action: () => Promise<void>): Promise<void> => {
    setPending(true)
    setFailure(null)
    try {
      await action()
      setGeneration(value => value + 1)
      onChanged()
    } catch (error) {
      setFailure(error instanceof Error ? error.message : text('操作失败。请重试。', 'That did not work. Try again.'))
    } finally { setPending(false) }
  }
  return <div className={css['panel']}>
    <div className={css['status']}>
      <span className={css['dot']} data-tone={status?.state === 'connected' ? 'positive' : status?.state === 'attention' ? 'warning' : 'muted'} />
      <span>{status === undefined ? text('检查中…', 'Checking…') : status.state === 'connected' ? text('已连接', 'Connected')
        : status.state === 'attention' ? status.message : text('未连接', 'Not connected')}</span>
    </div>
    {attempt?.status === 'running' ? <>
      {attempt.notices.length === 0 && attempt.prompt === undefined ? <p className={css['hint']}>{text('正在开始登录…', 'Starting sign-in…')}</p> : null}
      {attempt.notices.map((notice, index) => <div key={index} className={css['notice']}>
        <p className={css['hint']}>{notice.message}</p>
        {notice.url === undefined ? null : <a href={notice.url} target="_blank" rel="noopener noreferrer">{notice.url}</a>}
        {notice.code === undefined ? null : <code className={css['code']}>{notice.code}</code>}
      </div>)}
      {attempt.prompt === undefined ? null : <PromptForm key={attempt.prompt.id} prompt={attempt.prompt} signIn={signIn} />}
      <div className={css['actions']}><Button variant="outline" onClick={() => { void signIn.cancel() }}>{text('取消', 'Cancel')}</Button></div>
    </> : state.inFlight ? <>
      <p className={css['hint']}>{text('另一个浏览器正在登录。', 'Another browser is signing in.')}</p>
      <div className={css['actions']}><Button variant="outline" onClick={() => { void signIn.cancel() }}>{text('取消', 'Cancel')}</Button></div>
    </> : <div className={css['actions']}>
      {state.signedIn ? <>
        {status?.state === 'attention' ? <Button variant="primary" disabled={pending}
          onClick={() => { void run(() => enableChatGptRoute(host)) }}>{text('完成连接', 'Finish connecting')}</Button> : null}
        <Button variant="outline" disabled={pending} onClick={() => { void run(async () => { await card.disconnect(); onClose() }) }}>
          {text('退出登录', 'Sign out')}
        </Button>
      </> : <Button variant="primary" onClick={() => { signIn.start() }}>
        {attempt?.status === 'failed' ? text('重试', 'Try again') : text('使用 ChatGPT 登录', 'Sign in with ChatGPT')}
      </Button>}
    </div>}
    {attempt?.status === 'failed' ? <p className={css['error']} role="alert">{text('登录失败：', 'Sign-in failed: ') + attempt.message}</p> : null}
    {state.error === null ? null : <p className={css['error']} role="alert">{state.error}</p>}
    {failure === null ? null : <p className={css['error']} role="alert">{failure}</p>}
  </div>
}
