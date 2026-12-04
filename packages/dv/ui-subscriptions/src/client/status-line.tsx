/** The status line at the top of a subscription panel. */
import type { SubscriptionStatus } from '@dv/ui-kit/cloud-subscriptions.ts'
import { useText } from '@dv/ui-kit/locale.ts'
import css from './panel.module.css'

/**
 * Draw where a card stands: Checking while the first read runs, then Connected with the account label, the attention
 * message, or Not connected.
 * @param props - the status last read, undefined while the first read runs.
 * @returns the status line.
 */
export function StatusLine({ status }: { status: SubscriptionStatus | undefined }) {
  const text = useText()
  const tone = status?.state === 'connected' ? 'positive' : status?.state === 'attention' ? 'warning' : 'muted'
  const label = status === undefined ? text('检查中…', 'Checking…')
    : status.state === 'connected' ? [text('已连接', 'Connected'), status.account].filter(Boolean).join(' · ')
      : status.state === 'attention' ? status.message : text('未连接', 'Not connected')
  return <div className={css['status']} data-tone={tone}>
    <span className={css['dot']} data-tone={tone} />
    <span className={css['statusText']} title={label}>{label}</span>
  </div>
}
