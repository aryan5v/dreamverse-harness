import { join, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { findHarnessRoot, harnessNoteMessage } from '../src/harness-note.ts'

describe('findHarnessRoot', () => {
  it('names the directory above the first node_modules segment of an installed package', () => {
    const start = join(sep, 'opt', 'dv', 'node_modules', '@deepseek-ai', 'dsh-operator-external', 'lib')
    expect(findHarnessRoot(start, () => false)).toBe(join(sep, 'opt', 'dv'))
  })

  it('names the nearest workspace root of a source checkout', () => {
    const repo = join(sep, 'src', 'dv-harness')
    const start = join(repo, 'packages', 'external', 'operator-external', 'src')
    expect(findHarnessRoot(start, path => path === join(repo, 'pnpm-workspace.yaml'))).toBe(repo)
  })

  it('falls back to the starting directory when no marker is found', () => {
    const start = join(sep, 'loose', 'lib')
    expect(findHarnessRoot(start, () => false)).toBe(start)
  })
})

describe('harnessNoteMessage', () => {
  it('names the root and state directory in one attributed instructions message', () => {
    const message = harnessNoteMessage('/srv/dv', '/home/u/.dsh')
    expect(message.role).toBe('user')
    expect(message.source).toEqual({ kind: 'operator-external', form: 'instructions' })
    expect(message.content).toEqual([{
      type: 'text',
      text: 'The app hosting this conversation runs from /srv/dv, and its state and logs are in /home/u/.dsh (DSH_HOME). '
        + 'You may inspect and fix them, along with model servers and anything else on this machine, when the request needs it.',
    }])
  })
})
