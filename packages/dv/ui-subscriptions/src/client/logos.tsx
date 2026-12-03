/** Simple provider monograms, drawn in the current text color. */

/**
 * Draw the Claude mark.
 * @param props - the square size in pixels.
 * @returns the logo SVG.
 */
export function ClaudeLogo({ size }: { size: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
    <path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6 5.6 18.4" />
  </svg>
}

/**
 * Draw the ChatGPT mark.
 * @param props - the square size in pixels.
 * @returns the logo SVG.
 */
export function ChatGptLogo({ size }: { size: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3.2 19.6 7.6v8.8L12 20.8l-7.6-4.4V7.6Z" />
    <path d="M12 3.2v17.6M4.4 7.6l15.2 8.8M19.6 7.6 4.4 16.4" />
  </svg>
}

/**
 * Draw the OpenCode mark.
 * @param props - the square size in pixels.
 * @returns the logo SVG.
 */
export function OpenCodeLogo({ size }: { size: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m8 7-5 5 5 5M16 7l5 5-5 5" />
  </svg>
}
