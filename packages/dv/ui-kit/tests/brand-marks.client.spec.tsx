// @vitest-environment jsdom
/** The brand marks draw on one 24-unit square, hidden from assistive technology, and map routes and operators to marks. */
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { AnthropicLogo, ClaudeLogo, llmRouteLogo, OpenAiLogo, OpenCodeLogo, operatorLogo } from '../src/client/brand-marks.tsx'

afterEach(cleanup)

it.each([
  ['openai', OpenAiLogo, 'currentColor'],
  ['anthropic', AnthropicLogo, 'currentColor'],
  ['claude', ClaudeLogo, '#D97757'],
  ['opencode', OpenCodeLogo, 'currentColor'],
] as const)('draws the %s mark at the requested size in a 24-unit square', (brand, Logo, fill) => {
  const { container } = render(<Logo size={14} />)
  const svg = container.querySelector('svg')
  expect(svg?.getAttribute('data-brand')).toBe(brand)
  expect(svg?.getAttribute('width')).toBe('14')
  expect(svg?.getAttribute('height')).toBe('14')
  expect(svg?.getAttribute('viewBox')).toBe('0 0 24 24')
  expect(svg?.getAttribute('aria-hidden')).toBe('true')
  expect(svg?.getAttribute('fill')).toBe(fill)
})

it('maps the LLM routes of each brand to its mark', () => {
  expect(llmRouteLogo('anthropic')).toBe(AnthropicLogo)
  expect(llmRouteLogo('openai')).toBe(OpenAiLogo)
  expect(llmRouteLogo('openai-codex')).toBe(OpenAiLogo)
  expect(llmRouteLogo('azure-openai-responses')).toBe(OpenAiLogo)
  expect(llmRouteLogo('opencode')).toBe(OpenCodeLogo)
  expect(llmRouteLogo('opencode-go')).toBe(OpenCodeLogo)
  expect(llmRouteLogo('deepseek')).toBeUndefined()
  expect(llmRouteLogo('opencode-go-chat')).toBe(OpenCodeLogo)
  expect(llmRouteLogo('anthropic-team')).toBe(AnthropicLogo)
  expect(llmRouteLogo('openai-codex-work')).toBe(OpenAiLogo)
  expect(llmRouteLogo('opencodex')).toBeUndefined()
})

it('maps the operators of each brand to its mark, and leaves DreamVerse without one', () => {
  expect(operatorLogo('claude-code')).toBe(ClaudeLogo)
  expect(operatorLogo('codex')).toBe(OpenAiLogo)
  expect(operatorLogo('opencode')).toBe(OpenCodeLogo)
  expect(operatorLogo('dreamverse')).toBeUndefined()
})
