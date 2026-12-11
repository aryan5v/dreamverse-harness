/**
 * The "Coding agents" list of the Models page: one row per coding agent CLI the host detected (Claude Code, Codex,
 * OpenCode) with its version and sign-in status, a Refresh that probes again, an Update that runs the CLI's own update
 * command and shows its output in place, and a Sign in that shows the CLI's own login command to copy.
 */
import { useId, useState, useSyncExternalStore } from 'react'
import { IconRefreshOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { operatorLogo } from '@dv/ui-kit/brand-marks.tsx'
import { agentReady, type CodingAgent, type CodingAgents, type CodingAgentUpdate } from '@dv/ui-kit/coding-agents.ts'
import { useText, type PickText } from '@dv/ui-kit/locale.ts'
import css from './CloudModelsSettings.module.css'
import own from './CodingAgents.module.css'
import { MarkTile } from './mark-tile.tsx'

/**
 * Read the coding agents store.
 * @param agents - the store.
 * @returns the store's snapshot, re-rendering on change.
 */
export function useCodingAgents(agents: CodingAgents) {
  return useSyncExternalStore(agents.subscribe, agents.getSnapshot)
}

/**
 * The status line of one agent: label, dot tone, and the detail after it.
 * @param agent - the agent.
 * @param text - the interface language's string picker.
 * @returns the line's parts.
 */
export function agentStatus(agent: CodingAgent, text: PickText): { label: string; tone: string; detail?: string } {
  if (!agent.installed) return { label: text('未安装', 'Not installed'), tone: 'muted' }
  if (!agent.signedIn) return { label: text('未登录', 'Signed out'), tone: 'warning' }
  return agent.plan === undefined
    ? { label: text('已登录', 'Signed in'), tone: 'positive' }
    : { label: text('已登录', 'Signed in'), tone: 'positive', detail: agent.plan }
}

/** The login command of a signed-out agent, with a copy action. */
function LoginCommand({ command }: { command: string }) {
  const text = useText()
  const [copied, setCopied] = useState<boolean | null>(null)
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(command)
      setCopied(true)
    } catch (_denied: unknown) {
      // The browser refused clipboard access; the command stays selectable in place.
      setCopied(false)
    }
  }
  return <div className={own.detail}>
    <p className={css.hint}>{text('在终端中运行此命令，然后点击重新检查：', 'Run this in a terminal, then choose Check again:')}</p>
    <div className={own.command}>
      <code>{command}</code>
      <button type="button" className={css.chip} onClick={() => { void copy() }}>
        {copied === true ? text('已复制', 'Copied') : text('复制', 'Copy')}
      </button>
    </div>
    {copied === false ? <p className={css.error} role="alert">{text('无法复制。请手动选择命令。', 'Could not copy. Select the command instead.')}</p> : null}
  </div>
}

/** One agent row with its actions and, below it, the open login command or the last update result. */
function AgentRow({ agent, agents }: { agent: CodingAgent; agents: CodingAgents }) {
  const text = useText()
  const status = agentStatus(agent, text)
  const [signingIn, setSigningIn] = useState(false)
  const [updating, setUpdating] = useState(false)
  const [result, setResult] = useState<CodingAgentUpdate | null>(null)
  const runUpdate = async (): Promise<void> => {
    setUpdating(true)
    setResult(null)
    try {
      setResult(await agents.update(agent.id))
    } finally { setUpdating(false) }
  }
  return <li>
    <div className={css.row} data-kind="coding-agent">
      <MarkTile logo={operatorLogo(agent.id)} name={agent.displayName} size={32} />
      <span className={css.rowText}>
        <strong title={agent.displayName}>
          {agent.displayName}
          {agent.version === undefined ? null : <code className={own.version}>{agent.version}</code>}
        </strong>
        <span className={css.statusLine}>
          <span className={css.dot} data-tone={status.tone} />{status.label}
          {status.detail === undefined ? null : <span className={css.statusDetail} title={status.detail}>· {status.detail}</span>}
        </span>
      </span>
      <span className={css.rowActions}>
        {agent.installed && !agent.signedIn ? <button type="button" className={css.chip} aria-expanded={signingIn}
          aria-label={text(`登录 ${agent.displayName}`, `Sign in to ${agent.displayName}`)}
          onClick={() => { setSigningIn(open => !open) }}>{text('登录', 'Sign in')}</button> : null}
        {agent.installed ? <button type="button" className={css.chip} disabled={updating}
          aria-label={text(`更新 ${agent.displayName}`, `Update ${agent.displayName}`)} title={agent.updateCommand}
          onClick={() => { void runUpdate() }}>{updating ? text('正在更新…', 'Updating…') : text('更新', 'Update')}</button> : null}
      </span>
    </div>
    {signingIn && !agent.signedIn ? <LoginCommand command={agent.loginCommand} /> : null}
    {result === null ? null : <div className={own.detail}>
      <p className={result.ok ? css.success : css.error} role={result.ok ? 'status' : 'alert'}>
        {result.ok ? text(`已运行 ${agent.updateCommand}。`, `Ran ${agent.updateCommand}.`)
          : text(`${agent.updateCommand} 失败。`, `${agent.updateCommand} failed.`)}
      </p>
      {result.output === '' ? null : <pre className={own.output}>{result.output}</pre>}
    </div>}
  </li>
}

/**
 * The coding agents section, or nothing when the host reports none.
 * @param props - the coding agents store.
 * @returns the section.
 */
export function CodingAgentsList({ agents }: { agents: CodingAgents }) {
  const text = useText()
  const snapshot = useCodingAgents(agents)
  const [refreshing, setRefreshing] = useState(false)
  const headingId = useId()
  if (snapshot.status === 'unavailable' || (snapshot.status === 'ready' && snapshot.agents.length === 0)) return null
  const refresh = async (): Promise<void> => {
    setRefreshing(true)
    try {
      await agents.refresh(true)
    } finally { setRefreshing(false) }
  }
  return <section className={css.group} aria-labelledby={headingId}>
    <header className={css.groupHeading}>
      <h3 id={headingId}>{text('编程智能体', 'Coding agents')}</h3>
      <p>{text('这台电脑上安装的命令行工具。对话使用它自己的登录，以自动模式运行，可以访问整台电脑。',
        'The command-line agents installed on this computer. A conversation uses the agent’s own sign-in and runs in its auto mode with access to the whole computer.')}</p>
    </header>
    <div className={css.card}>
      <div className={css.cardHead}>
        <span>{snapshot.status === 'loading' ? text('检查中…', 'Checking…')
          : text(`${snapshot.agents.filter(agentReady).length} 个可用`, `${snapshot.agents.filter(agentReady).length} ready`)}</span>
        <span className={css.headActions}>
          <button type="button" className={css.iconButton} aria-label={text('重新检查', 'Check again')}
            title={text('重新检查', 'Check again')} disabled={refreshing} onClick={() => { void refresh() }}>
            <IconRefreshOutlineRegular size={14} />
          </button>
        </span>
      </div>
      {snapshot.status === 'ready' ? <ul className={css.rows}>
        {snapshot.agents.map(agent => <AgentRow key={agent.id} agent={agent} agents={agents} />)}
      </ul> : null}
    </div>
  </section>
}
