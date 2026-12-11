import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { LocalCli, cliSearchPath, parseVersion, stripAnsi, subprocessCliHost } from '../src/index.ts'
import type { LocalCliHost, LocalCliRunResult, LocalCliSpec } from '../src/index.ts'
import { collectedHandle } from './fake-cli.ts'

const SPEC: LocalCliSpec = {
  displayName: 'Tool',
  command: 'tool',
  searchDirectories: ['~/.local/bin', '/opt/tool/bin'],
  probeTimeoutMs: 1000,
  updateTimeoutMs: 5000,
  authArgs: ['auth', 'status'],
  parseAuth: result => result.output.includes('Logged in')
    ? { signedIn: true, plan: 'Pro' }
    : { signedIn: false },
  updateArgs: ['update'],
  loginArgs: ['auth', 'login'],
}

/** The search path of a CLI built without an ambient `PATH`. */
const SEARCH_PATH = cliSearchPath(undefined, SPEC.searchDirectories)

function ran(output: string, exitCode: number | null = 0, timedOut = false): LocalCliRunResult {
  return { exitCode, timedOut, output }
}

/** A host whose lookup and runs answer from tables, recording every call. */
function fakeHost(options: {
  path?: string
  runs?: Record<string, LocalCliRunResult>
}): LocalCliHost & { resolve: ReturnType<typeof vi.fn>; run: ReturnType<typeof vi.fn> } {
  return {
    resolve: vi.fn(async (_command: string, _searchPath: string) => options.path),
    run: vi.fn(async (argv: readonly string[]) => options.runs?.[argv.slice(1).join(' ')] ?? ran('')),
  }
}

describe('cli helpers', () => {
  it('strips terminal escape sequences', () => {
    expect(stripAnsi('\u001B[1m●\u001B[22m  OpenCode Go \u001B[90mapi\u001B[39m')).toBe('●  OpenCode Go api')
  })

  it('reads the first dotted version', () => {
    expect(parseVersion('2.1.337 (Claude Code)')).toBe('2.1.337')
    expect(parseVersion('codex-cli 0.162.1')).toBe('0.162.1')
    expect(parseVersion('1.2.3-beta.1\n')).toBe('1.2.3-beta.1')
    expect(parseVersion('unknown')).toBeUndefined()
  })

  it('appends expanded well-known directories to PATH without duplicates', () => {
    const path = cliSearchPath(['/usr/bin', '/opt/tool/bin', ''].join(delimiter), SPEC.searchDirectories)
    expect(path.split(delimiter)).toEqual(['/usr/bin', '/opt/tool/bin', join(homedir(), '.local/bin')])
    expect(cliSearchPath(undefined, ['/a'])).toBe('/a')
  })
})

describe('LocalCli', () => {
  it('reports a missing CLI without running anything', async () => {
    const host = fakeHost({})
    const cli = new LocalCli(SPEC, host, '/usr/bin')
    await expect(cli.status(false)).resolves.toEqual({ installed: false, signedIn: false })
    expect(host.resolve).toHaveBeenCalledWith('tool', ['/usr/bin', join(homedir(), '.local/bin'), '/opt/tool/bin'].join(delimiter))
    expect(host.run).not.toHaveBeenCalled()
  })

  it('probes version and sign-in once and caches until refresh', async () => {
    const host = fakeHost({ path: '/opt/tool/bin/tool', runs: { '--version': ran('tool 1.4.0'), 'auth status': ran('Logged in') } })
    const cli = new LocalCli(SPEC, host, undefined)
    const status = { installed: true, path: '/opt/tool/bin/tool', version: '1.4.0', signedIn: true, plan: 'Pro' }
    await expect(cli.status(false)).resolves.toEqual(status)
    await expect(cli.status(false)).resolves.toEqual(status)
    expect(host.resolve).toHaveBeenCalledTimes(1)
    await cli.status(true)
    expect(host.resolve).toHaveBeenCalledTimes(2)
    expect(host.run).toHaveBeenCalledWith(['/opt/tool/bin/tool', 'auth', 'status'], { PATH: SEARCH_PATH }, 1000)
  })

  it('resolves a configured path instead of the bare name and passes explicit environment entries', async () => {
    const host = fakeHost({ path: '/custom/tool' })
    const cli = new LocalCli({ ...SPEC, configuredPath: '/custom/tool', env: { TOOL_HOME: '/h' } }, host, '/usr/bin')
    await expect(cli.status(false)).resolves.toEqual({ installed: true, path: '/custom/tool', signedIn: false })
    expect(host.resolve).toHaveBeenCalledWith('/custom/tool', expect.any(String))
    expect(host.run).toHaveBeenCalledWith(['/custom/tool', '--version'], { TOOL_HOME: '/h', PATH: cliSearchPath('/usr/bin', SPEC.searchDirectories) }, 1000)
  })

  it('reads a timed-out sign-in probe as signed out', async () => {
    const host = fakeHost({ path: '/t', runs: { 'auth status': ran('Logged in', null, true) } })
    const cli = new LocalCli(SPEC, host, undefined)
    await expect(cli.status(false)).resolves.toMatchObject({ installed: true, signedIn: false })
  })

  it('names the fixed login and update commands', () => {
    const cli = new LocalCli(SPEC, fakeHost({}), undefined)
    expect(cli.loginCommand).toEqual(['tool', 'auth', 'login'])
    expect(cli.updateCommand).toEqual(['tool', 'update'])
  })

  it('runs the update command and discards the cached status', async () => {
    const host = fakeHost({ path: '/t', runs: { update: ran(`  ${'x'.repeat(2500)}done\n`) } })
    const cli = new LocalCli(SPEC, host, undefined)
    const result = await cli.update()
    expect(result.ok).toBe(true)
    expect(result.output).toHaveLength(2000)
    expect(result.output.endsWith('done')).toBe(true)
    expect(host.run).toHaveBeenCalledWith(['/t', 'update'], { PATH: SEARCH_PATH }, 5000)
    await cli.status(false)
    expect(host.resolve).toHaveBeenCalledTimes(2)
  })

  it('reports a failed or overdue update', async () => {
    const failing = new LocalCli(SPEC, fakeHost({ path: '/t', runs: { update: ran('no network', 1) } }), undefined)
    await expect(failing.update()).resolves.toEqual({ ok: false, output: 'no network' })
    const overdue = new LocalCli(SPEC, fakeHost({ path: '/t', runs: { update: ran('', 0, true) } }), undefined)
    await expect(overdue.update()).resolves.toEqual({ ok: false, output: 'Stopped after 5000 ms.' })
  })

  it('refuses to update a missing CLI', async () => {
    const cli = new LocalCli(SPEC, fakeHost({}), undefined)
    await expect(cli.update()).resolves.toEqual({ ok: false, output: 'Tool is not installed.' })
  })

  it('returns the executable when ready and probes again after a negative status', async () => {
    let signedIn = false
    const host: LocalCliHost = {
      resolve: async () => '/t',
      run: async argv => ran(argv[1] === 'auth' && signedIn ? 'Logged in' : ''),
    }
    const cli = new LocalCli(SPEC, host, undefined)
    await expect(cli.ready(false)).resolves.toBe('/t')
    await expect(cli.ready(true)).rejects.toThrow('Tool is signed out: run `tool auth login` in a terminal, then try again.')
    signedIn = true
    await expect(cli.ready(true)).resolves.toBe('/t')
  })

  it('fails readiness with an install sentence when the CLI is missing', async () => {
    const cli = new LocalCli(SPEC, fakeHost({}), undefined)
    await expect(cli.ready(false)).rejects.toThrow('Tool is not installed on this computer: install it, then run `tool auth login` in a terminal.')
  })
})

describe('subprocessCliHost', () => {
  it('resolves through the subprocess service and reads a lookup failure as missing', async () => {
    const resolveExecutable = vi.fn(async (command: string) => {
      if (command === 'tool') return '/bin/tool'
      throw new Error('not found')
    })
    const host = subprocessCliHost({ resolveExecutable, spawn: vi.fn() })
    await expect(host.resolve('tool', '/bin')).resolves.toBe('/bin/tool')
    expect(resolveExecutable).toHaveBeenCalledWith('tool', { PATH: '/bin' })
    await expect(host.resolve('other', '/bin')).resolves.toBeUndefined()
  })

  it('runs one bounded command and returns combined output without escapes', async () => {
    const spawn = vi.fn((_spec: SubprocessSpawnSpec) =>
      collectedHandle(Promise.resolve({ exitCode: 0, signal: null }), '\u001B[32mok\u001B[0m\n', 'warn\n'))
    const host = subprocessCliHost({ resolveExecutable: vi.fn(), spawn })
    await expect(host.run(['/bin/tool', '--version'], { PATH: '/bin' }, 1000)).resolves.toEqual({ exitCode: 0, timedOut: false, output: 'ok\nwarn\n' })
    const spawned = spawn.mock.calls[0]![0]
    expect(spawned).toMatchObject({ argv: ['/bin/tool', '--version'], cwd: homedir(), env: { PATH: '/bin', NO_COLOR: '1' } })
    expect(spawned.stdio.stdin).toBe('ignore')
  })

  it('reports a spawn the service refused as a failed run', async () => {
    const refuse = (message: unknown) => subprocessCliHost({ resolveExecutable: vi.fn(), spawn: () => { throw message } })
    await expect(refuse(new Error('invalid argv')).run(['/t'], {}, 1000)).resolves.toEqual({ exitCode: null, timedOut: false, output: 'invalid argv' })
    await expect(refuse('plain').run(['/t'], {}, 1000)).resolves.toEqual({ exitCode: null, timedOut: false, output: 'plain' })
  })

  it('reports a command that failed to start with no exit code', async () => {
    const spawn = vi.fn(() => collectedHandle(Promise.reject(new Error('ENOENT')), '', 'boom'))
    const host = subprocessCliHost({ resolveExecutable: vi.fn(), spawn })
    await expect(host.run(['/missing'], { PATH: '/bin' }, 1000)).resolves.toEqual({ exitCode: null, timedOut: false, output: 'boom' })
  })
})
