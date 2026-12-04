// @vitest-environment jsdom
/** The mark tile draws a logo, else the first letter of the name, else a given icon, and goes compact at small sizes. */
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { OpenAiLogo } from '@dv/ui-kit/brand-marks.tsx'
import { MarkTile, MenuMark, TileText } from '../src/client/mark-tile.tsx'

afterEach(cleanup)

it('draws the logo at a share of the tile and hides the tile from assistive technology', () => {
  const { container } = render(<MarkTile logo={OpenAiLogo} name="OpenAI" size={32} />)
  const tile = container.firstElementChild as HTMLElement
  expect(tile.getAttribute('aria-hidden')).toBe('true')
  expect(tile.style.width).toBe('32px')
  expect(tile.hasAttribute('data-compact')).toBe(false)
  expect(tile.querySelector('svg')?.getAttribute('width')).toBe('18')
})

it('draws the capitalized first letter without a logo, compact at picker size', () => {
  const { container } = render(<MarkTile name="deepseek" size={20} />)
  const tile = container.firstElementChild as HTMLElement
  expect(tile.textContent).toBe('D')
  expect(tile.hasAttribute('data-compact')).toBe(true)
})

it('draws a given icon in place of the logo and the letter', () => {
  const { container } = render(<MarkTile logo={OpenAiLogo} name="Custom" icon={<i data-testid="icon" />} size={32} />)
  expect(container.querySelector('[data-testid="icon"]')).not.toBeNull()
  expect(container.querySelector('svg')).toBeNull()
})

it('draws the bare menu mark at the menu icon size, else a letter', () => {
  const logo = render(<MenuMark logo={OpenAiLogo} name="Codex" />)
  expect(logo.container.querySelector('svg')?.getAttribute('width')).toBe('14')
  cleanup()
  const letter = render(<MenuMark name="dreamverse" />)
  expect(letter.container.textContent).toBe('D')
})

it('keeps the fallback letter legible on a compact tile', () => {
  const { container } = render(<MarkTile name="deepseek" size={18} />)
  expect((container.querySelector('span span') as HTMLElement).style.fontSize).toBe('10px')
})

it('writes the tile text with Connected beside the name only for a connected provider', () => {
  document.documentElement.lang = 'en'
  const connected = render(<TileText name="Reactor" detail="reactor.inc" connected />)
  expect(connected.container.textContent).toBe('ReactorConnectedreactor.inc')
  expect(connected.container.querySelector('strong')?.getAttribute('title')).toBe('Reactor')
  cleanup()
  const missing = render(<TileText name="Reactor" detail="reactor.inc" connected={false} />)
  expect(missing.container.textContent).toBe('Reactorreactor.inc')
})
