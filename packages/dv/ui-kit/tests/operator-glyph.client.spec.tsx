// @vitest-environment jsdom
/** The operator mark draws the Claude Code logo for `claude-code` and a letter for any other operator. */
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { ClaudeCodeLogo, OperatorMark } from '../src/client/operator-glyph.tsx'

afterEach(cleanup)

it('draws the Claude Code logo at the requested size', () => {
  const { container } = render(<ClaudeCodeLogo size={12} />)
  expect(container.querySelector('svg')?.getAttribute('width')).toBe('12')
})

it('draws the logo for claude-code and the first letter of the name for another operator', () => {
  const logo = render(<OperatorMark id="claude-code" name="Claude Code" size={12} />)
  expect(logo.container.querySelector('svg')).not.toBeNull()
  cleanup()
  const letter = render(<OperatorMark id="codex" name="codex" size={12} />)
  expect(letter.container.textContent).toBe('C')
})
