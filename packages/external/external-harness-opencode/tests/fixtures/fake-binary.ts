/**
 * Helpers that materialize executable stand-ins for the `opencode` binary so
 * spawn-path specs never need the real CLI. Each shim is a POSIX script with a
 * Node shebang; specs skip on Windows where the provider's direct spawn of a
 * shebang script is not portable.
 */

import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const fakeServerUrl = new URL('./fake-opencode.mjs', import.meta.url).href

/** Create a temporary directory the spec owns. */
export function makeTempRoot(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

/** Write one executable Node shim under `root`. */
export function writeShim(root: string, name: string, body: string): string {
  const path = join(root, name)
  writeFileSync(path, `#!/usr/bin/env node\n${body}\n`)
  chmodSync(path, 0o755)
  return path
}

/** Write the shim that launches the fake `opencode serve` fixture. */
export function fakeOpencodeCommand(root: string): string {
  return writeShim(root, 'opencode', `import ${JSON.stringify(fakeServerUrl)}`)
}
