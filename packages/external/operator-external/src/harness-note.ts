/**
 * The first-turn context an operator conversation records before the user's
 * first message: where the hosting harness runs from and where its state and
 * logs live, so the external harness can inspect and repair them.
 *
 * @module @deepseek-ai/dsh-operator-external/harness-note
 */

import { existsSync } from 'node:fs'
import { dirname, join, sep } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-llm'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** The operator's first-turn note naming the harness install and its state directory. */
    'operator-external': { kind: 'operator-external'; form: 'instructions' }
  }
}

/** Marker file of a source checkout's workspace root. */
const WORKSPACE_MARKER = 'pnpm-workspace.yaml'

/**
 * Find the directory the harness runs from: the directory that holds the
 * first `node_modules` segment of an installed package, else the nearest
 * ancestor holding `pnpm-workspace.yaml` (a source checkout), else `start`.
 * @param start - absolute directory of this module.
 * @param exists - whether a path exists; defaults to the filesystem.
 * @returns the absolute install or repository root.
 */
export function findHarnessRoot(start: string, exists: (path: string) => boolean = existsSync): string {
  const installed = start.indexOf(`${sep}node_modules${sep}`)
  if (installed >= 0) return start.slice(0, installed)
  for (let directory = start; ; directory = dirname(directory)) {
    if (exists(join(directory, WORKSPACE_MARKER))) return directory
    if (dirname(directory) === directory) return start
  }
}

/**
 * Build the first-turn note.
 * @param root - the harness install or repository root.
 * @param home - the harness state directory (`DSH_HOME`).
 * @returns the user-role context message, attributed to this operator.
 */
export function harnessNoteMessage(root: string, home: string): UserMessage {
  return createUserMessage({
    content: [{
      type: 'text',
      text: `The app hosting this conversation runs from ${root}, and its state and logs are in ${home} (DSH_HOME). `
        + 'You may inspect and fix them, along with model servers and anything else on this machine, when the request needs it.',
    }],
    source: { kind: 'operator-external', form: 'instructions' },
  })
}
