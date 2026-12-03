/**
 * The mark of an operator: the Claude Code logo for `claude-code`, and the first letter of the name for any other
 * operator.
 *
 * @module @dv/ui-kit/operator-glyph
 */

/**
 * Draw the Claude Code mark: a prompt chevron over a cursor line, in the current text color.
 * @param props - the square size in pixels.
 * @returns the logo SVG.
 */
export function ClaudeCodeLogo({ size }: { size: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m5 7 6 5-6 5M13 18h6" />
  </svg>
}

/**
 * Draw the mark of an operator.
 * @param props - the operator id, its display name for the fallback letter, and the square size in pixels.
 * @returns the mark.
 */
export function OperatorMark({ id, name, size }: { id: string; name: string; size: number }) {
  if (id === 'claude-code') return <ClaudeCodeLogo size={size} />
  return <span aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>
}
