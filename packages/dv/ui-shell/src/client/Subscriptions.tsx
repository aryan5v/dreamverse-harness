/** Subscription cards on the Models page: the status hook, the connection rows, the add-drawer tiles, and the connect panel. */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { IconChevronLeftOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { SubscriptionCard, SubscriptionStatus } from '@dv/ui-kit/cloud-subscriptions.ts'
import { useText } from '@dv/ui-kit/locale.ts'
import type { Registry } from '@dv/ui-kit/registries.ts'
import css from './CloudModelsSettings.module.css'

/** One registered card with the status last read for it; `undefined` while the first read runs. */
export interface SubscriptionEntry {
  card: SubscriptionCard
  status: SubscriptionStatus | undefined
}

const NO_CARDS: readonly SubscriptionCard[] = []
const noSubscribe = (): (() => void) => () => {}

/**
 * The registered subscription cards, sorted by name, with their statuses. The statuses are read again after
 * `refresh` and whenever the card list changes.
 * @param registry - the card registry, absent when no plugin provides one.
 * @returns the entries and the refresh function.
 */
export function useSubscriptions(registry: Registry<SubscriptionCard> | undefined): {
  entries: readonly SubscriptionEntry[]
  refresh: () => void
} {
  const registered = useSyncExternalStore(
    listener => registry?.subscribe(listener) ?? noSubscribe(),
    () => registry?.getSnapshot() ?? NO_CARDS,
  )
  const cards = useMemo(() => [...registered].sort((a, b) => a.name.localeCompare(b.name)), [registered])
  const [statuses, setStatuses] = useState<ReadonlyMap<string, SubscriptionStatus>>(new Map())
  const [generation, setGeneration] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    for (const card of cards) {
      card.status(controller.signal).then(
        (status) => { if (!controller.signal.aborted) setStatuses(previous => new Map(previous).set(card.id, status)) },
        // A failed read leaves the previous status; the next refresh reads again.
        () => {},
      )
    }
    return () => { controller.abort() }
  }, [cards, generation])
  const refresh = useCallback(() => { setGeneration(value => value + 1) }, [])
  return { entries: cards.map(card => ({ card, status: statuses.get(card.id) })), refresh }
}

/**
 * Whether a card owns an LLM route, so the route's own directory row is hidden while the card shows it.
 * @param entries - the registered cards with statuses.
 * @param provider - the LLM route id.
 * @param whenMissing - whether a card that is not connected still claims its route.
 * @returns true when a card claims the route.
 */
export function claimsRoute(entries: readonly SubscriptionEntry[], provider: string, whenMissing: boolean): boolean {
  return entries.some(({ card, status }) => card.routes.includes(provider)
    && (whenMissing || (status !== undefined && status.state !== 'missing')))
}

/** A card's logo on the neutral tile the provider rows use. */
function Mark({ card, size = 32 }: { card: SubscriptionCard; size?: number }) {
  const Logo = card.logo
  return <span className={css.mark} style={{ width: size, height: size }}><Logo size={Math.round(size * 0.55)} /></span>
}

/** A status a row shows: a subscription that is not connected has no row. */
type ShownStatus = Exclude<SubscriptionStatus, { state: 'missing' }>

/**
 * One subscription under "Your connections", with its status and a Disconnect action.
 * @param props - the card, its status, and the callbacks that open its panel and refresh statuses.
 * @returns the list row.
 */
function SubscriptionRow({ card, status, onManage, onChanged }: {
  card: SubscriptionCard
  status: ShownStatus
  onManage: () => void
  onChanged: () => void
}) {
  const text = useText()
  const line = status.state === 'connected'
    ? { label: text('已连接', 'Connected'), tone: 'positive', detail: status.account ?? '' }
    : { label: text('需要处理', 'Needs attention'), tone: 'warning', detail: status.message }
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const disconnect = async (): Promise<void> => {
    setPending(true)
    setFailed(false)
    try {
      await card.disconnect()
      onChanged()
    } catch (_refused) {
      // The host refused the write; the row reports it in place and stays listed.
      setFailed(true)
    } finally { setPending(false) }
  }
  return <li>
    <div className={css.row} data-kind="subscription">
      <Mark card={card} />
      <span className={css.rowText}>
        <strong>{card.name}</strong>
        <span className={css.statusLine}>
          <span className={css.dot} data-tone={line.tone} />{line.label}
          {line.detail === '' ? null : <span className={css.statusDetail}>· {line.detail}</span>}
        </span>
      </span>
      <span className={css.rowMeta}>
        <span className={css.metaLabel}>{text('类型', 'Serves')}</span>
        <span>{text('订阅 · 语言模型', 'Subscription · LLM')}</span>
      </span>
      <span className={css.rowActions}>
        {status.state === 'attention' ? <button type="button" className={css.chip}
          aria-label={text(`管理 ${card.name}`, `Manage ${card.name}`)} onClick={onManage}>{text('管理', 'Manage')}</button> : null}
        <button type="button" className={css.chip} disabled={pending}
          aria-label={text(`断开 ${card.name}`, `Disconnect ${card.name}`)} onClick={() => { void disconnect() }}>
          {pending ? text('正在断开…', 'Disconnecting…') : text('断开', 'Disconnect')}
        </button>
      </span>
    </div>
    {failed ? <p className={css.rowError} role="alert">{text('无法断开。请重试。', 'Could not disconnect. Try again.')}</p> : null}
  </li>
}

/**
 * The connected subscriptions as list rows.
 * @param props - the entries and the callbacks.
 * @returns the rows, or nothing while no subscription is connected.
 */
export function SubscriptionRows({ entries, onManage, onChanged }: {
  entries: readonly SubscriptionEntry[]
  onManage: (id: string) => void
  onChanged: () => void
}) {
  return <>{entries.map(({ card, status }) => status === undefined || status.state === 'missing' ? null
    : <SubscriptionRow key={card.id} card={card} status={status}
      onManage={() => { onManage(card.id) }} onChanged={onChanged} />)}</>
}

/** @returns how many subscriptions are connected. */
export const countConnected = (entries: readonly SubscriptionEntry[]): number =>
  entries.filter(({ status }) => status?.state === 'connected').length

/**
 * The "Subscriptions" group of the add drawer.
 * @param props - the cards that match the drawer's filters and the tile handler.
 * @returns the group, or nothing while no card matches.
 */
export function SubscriptionTiles({ entries, onPick }: { entries: readonly SubscriptionEntry[]; onPick: (id: string) => void }) {
  const text = useText()
  if (entries.length === 0) return null
  return <>
    <h4 className={css.groupLabel}>{text('订阅', 'Subscriptions')}</h4>
    <div className={css.addGrid}>
      {entries.map(({ card, status }) => <button key={card.id} type="button" className={css.addTile}
        onClick={() => { onPick(card.id) }}>
        <Mark card={card} />
        <span className={css.tileText}><strong>{card.name}</strong><span>{card.description(text)}</span></span>
        {status?.state === 'connected' ? <span className={css.tileNote}>{text('已连接', 'Connected')}</span> : null}
      </button>)}
    </div>
    <h4 className={css.groupLabel}>{text('API 提供商', 'API providers')}</h4>
  </>
}

/**
 * The connect panel of one subscription inside the add drawer.
 * @param props - the card, the back action, and the callbacks.
 * @returns the panel with its header.
 */
export function SubscriptionDrawer({ card, onBack, onChanged, onClose }: {
  card: SubscriptionCard
  onBack: () => void
  onChanged: () => void
  onClose: () => void
}) {
  const text = useText()
  const Panel = card.Panel
  return <>
    <button type="button" className={css.back} onClick={onBack}>
      <IconChevronLeftOutlineRegular size={14} />{text('所有连接', 'All connections')}
    </button>
    <header className={css.embeddedHead}><Mark card={card} size={24} /><span>{card.name}</span></header>
    <p className={css.hint}>{card.description(text)}</p>
    <Panel onChanged={onChanged} onClose={onClose} />
  </>
}
