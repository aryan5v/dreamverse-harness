/**
 * The square tile that shows a provider, subscription, or operator on the Models page (its logo, else a letter), and the
 * text of an add-drawer tile.
 */
import type { ReactNode } from 'react'
import type { BrandLogo } from '@dv/ui-kit/brand-marks.tsx'
import { useText } from '@dv/ui-kit/locale.ts'
import css from './CloudModelsSettings.module.css'

/** The share of the tile's side that the logo takes. */
const LOGO_SCALE = 0.55
/** The share of the tile's side that the fallback letter takes. */
const LETTER_SCALE = 0.42
/** The smallest fallback letter, in pixels, so the letter stays legible on a compact tile. */
const LETTER_MIN_PX = 10
/** The largest side that draws the compact tile: smaller corner radius, no border. */
const COMPACT_MAX = 20

/**
 * Draw a mark tile. The tile is hidden from assistive technology; the name beside it carries the label.
 * @param props - the logo when the provider has one, the name whose first letter stands in otherwise, an icon that
 *   replaces both, and the tile's side in pixels.
 * @returns the tile.
 */
export function MarkTile({ logo: Logo, name, icon, size }: {
  logo?: BrandLogo | undefined
  name: string
  icon?: ReactNode
  size: number
}) {
  const letterSize = Math.max(LETTER_MIN_PX, Math.round(size * LETTER_SCALE))
  const content = icon ?? (Logo === undefined
    ? <span className={css.markLetter} style={{ fontSize: letterSize }}>{name.slice(0, 1).toUpperCase()}</span>
    : <Logo size={Math.round(size * LOGO_SCALE)} />)
  return <span className={css.mark} data-compact={size <= COMPACT_MAX ? '' : undefined} style={{ width: size, height: size }}
    aria-hidden="true">{content}</span>
}

/**
 * Draw the bare mark a menu row shows: the logo at the menu's icon size, else the first letter of the name.
 * @param props - the logo when there is one, and the name whose first letter stands in otherwise.
 * @returns the mark.
 */
export function MenuMark({ logo: Logo, name }: { logo?: BrandLogo | undefined; name: string }) {
  return Logo === undefined ? <span className={css.menuLetter} aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>
    : <Logo size={14} />
}

/**
 * Draw the text of an add-drawer tile: the name, with Connected beside it when the provider is connected, over the detail
 * line.
 * @param props - the name, the detail line, and whether the provider is connected.
 * @returns the tile text.
 */
export function TileText({ name, detail, connected }: { name: string; detail: string; connected: boolean }) {
  const text = useText()
  return <span className={css.tileText}>
    <span className={css.tileTitle}>
      <strong title={name}>{name}</strong>
      {connected ? <span className={css.tileNote}><span className={css.dot} data-tone="positive" />{text('已连接', 'Connected')}</span> : null}
    </span>
    <span>{detail}</span>
  </span>
}
