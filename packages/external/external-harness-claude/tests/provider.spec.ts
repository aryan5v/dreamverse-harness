import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { query } from '@anthropic-ai/claude-agent-sdk'
import type { Options } from '@anthropic-ai/claude-agent-sdk'
import ExternalHarnessService from '@deepseek-ai/dsh-external-harness'
import type { ExternalHarnessSpec } from '@deepseek-ai/dsh-external-harness'
import { SessionId } from '@deepseek-ai/dsh-session'
import { mapPermissionMode, startClaudeCodeRun } from '../src/run.ts'
import * as ClaudePlugin from '../src/index.ts'

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query: vi.fn() }))

interface FakeQuery extends AsyncIterable<unknown> {
  interrupt: () => Promise<unknown>
  close: () => void
}

interface FakeSdk {
  readonly query: FakeQuery
  readonly interrupt: ReturnType<typeof vi.fn>
  readonly close: ReturnType<typeof vi.fn>
}

/** Build one fake SDK query over a fixed message list. */
function fakeQuery(messages: unknown[], options: {
  interruptError?: unknown
  closeError?: unknown
} = {}): FakeSdk {
  const interrupt = vi.fn(async () => {
    if (options.interruptError !== undefined) throw options.interruptError
  })
  const close = vi.fn(() => {
    if (options.closeError !== undefined) throw options.closeError
  })
  const query: FakeQuery = {
    async *[Symbol.asyncIterator]() { for (const message of messages) yield message },
    interrupt,
    close,
  }
  return { query, interrupt, close }
}

/** Point the mocked SDK at one fake query. */
function returnQuery(sdk: FakeSdk): void {
  vi.mocked(query).mockReturnValue(sdk.query as never)
}

/** Build one external-harness start spec. */
function spec(overrides: Partial<ExternalHarnessSpec> = {}): ExternalHarnessSpec {
  return {
    sessionId: SessionId('session-1'),
    cwd: '/tmp/project',
    prompt: 'hello',
    permissionMode: 'supervised',
    mcp: null,
    signal: new AbortController().signal,
    approve: async () => 'allow',
    ...overrides,
  }
}

/** Read the options object the mock SDK received on its most recent call. */
function lastOptions(): Options {
  const call = vi.mocked(query).mock.calls.at(-1)
  if (call === undefined || call[0].options === undefined) throw new Error('the SDK query was never called')
  return call[0].options
}

beforeEach(() => {
  vi.mocked(query).mockReset()
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('mapPermissionMode', () => {
  it('maps every operator permission level onto the native Claude Code mode', () => {
    expect(mapPermissionMode('supervised')).toBe('default')
    expect(mapPermissionMode('auto-edit')).toBe('acceptEdits')
    expect(mapPermissionMode('full')).toBe('bypassPermissions')
  })
})

describe('startClaudeCodeRun options', () => {
  it('passes the workspace, resume id, MCP grant, instructions, env, and CLI path', async () => {
    const sdk = fakeQuery([])
    returnQuery(sdk)
    const run = await startClaudeCodeRun(spec({
      resumeId: 'native-9',
      instructions: 'be careful',
      env: { EXTRA: '1' },
      mcp: { name: 'dv', url: 'http://127.0.0.1:9/mcp', headers: { Authorization: 'Bearer t' } },
    }), {
      credentialEnv: { CLAUDE_CODE_OAUTH_TOKEN: 'token' },
      pathToClaudeCodeExecutable: '/opt/claude',
    })
    const options = lastOptions()
    expect(options).toMatchObject({
      cwd: '/tmp/project',
      resume: 'native-9',
      includePartialMessages: true,
      allowedTools: ['mcp__dv__*'],
      permissionMode: 'default',
      appendSystemPrompt: 'be careful',
      pathToClaudeCodeExecutable: '/opt/claude',
      mcpServers: { dv: { type: 'http', url: 'http://127.0.0.1:9/mcp', headers: { Authorization: 'Bearer t' } } },
    })
    expect(options.env).toMatchObject({ CLAUDE_CODE_OAUTH_TOKEN: 'token', EXTRA: '1' })
    expect(typeof options.canUseTool).toBe('function')
    await run.dispose()
  })

  it('omits the MCP grant, resume, instructions, and CLI path when they are absent', async () => {
    const sdk = fakeQuery([])
    returnQuery(sdk)
    const run = await startClaudeCodeRun(spec(), { credentialEnv: {} })
    const options = lastOptions()
    expect(options).not.toHaveProperty('mcpServers')
    expect(options).not.toHaveProperty('resume')
    expect(options).not.toHaveProperty('appendSystemPrompt')
    expect(options).not.toHaveProperty('pathToClaudeCodeExecutable')
    expect(options.allowedTools).toEqual([])
    await run.dispose()
  })

  it('sets the dangerous bypass flag without an approval callback in full mode', async () => {
    const sdk = fakeQuery([])
    returnQuery(sdk)
    const run = await startClaudeCodeRun(spec({ permissionMode: 'full' }), { credentialEnv: {} })
    const options = lastOptions()
    expect(options).toMatchObject({ permissionMode: 'bypassPermissions', allowDangerouslySkipPermissions: true })
    expect(options).not.toHaveProperty('canUseTool')
    await run.dispose()
  })

  it('uses acceptEdits without an approval callback in auto-edit mode', async () => {
    const sdk = fakeQuery([])
    returnQuery(sdk)
    const run = await startClaudeCodeRun(spec({ permissionMode: 'auto-edit' }), { credentialEnv: {} })
    expect(lastOptions()).toMatchObject({ permissionMode: 'acceptEdits' })
    expect(lastOptions()).not.toHaveProperty('canUseTool')
    await run.dispose()
  })
})

describe('supervised approval bridging', () => {
  it('allows a tool call and forwards the decision reason', async () => {
    const approve = vi.fn(async () => 'allow' as const)
    const sdk = fakeQuery([])
    returnQuery(sdk)
    const run = await startClaudeCodeRun(spec({ approve }), { credentialEnv: {} })
    const canUseTool = lastOptions().canUseTool
    expect(canUseTool).toBeDefined()
    await expect(canUseTool?.('Bash', { command: 'ls' }, {
      signal: new AbortController().signal,
      decisionReason: 'needs to read',
      toolUseID: 'tool-1',
      requestId: 'req-1',
    })).resolves.toEqual({ behavior: 'allow', updatedInput: { command: 'ls' } })
    expect(approve).toHaveBeenCalledWith({ tool: 'Bash', input: { command: 'ls' }, reason: 'needs to read' })
    await run.dispose()
  })

  it('denies a tool call without a decision reason', async () => {
    const approve = vi.fn(async () => 'deny' as const)
    const sdk = fakeQuery([])
    returnQuery(sdk)
    const run = await startClaudeCodeRun(spec({ approve }), { credentialEnv: {} })
    const canUseTool = lastOptions().canUseTool
    await expect(canUseTool?.('Bash', { command: 'rm' }, {
      signal: new AbortController().signal,
      toolUseID: 'tool-2',
      requestId: 'req-2',
    }))
      .resolves.toMatchObject({ behavior: 'deny' })
    expect(approve).toHaveBeenCalledWith({ tool: 'Bash', input: { command: 'rm' } })
    await run.dispose()
  })
})

describe('ClaudeCodeRun', () => {
  it('translates the SDK stream and exposes the native session id', async () => {
    returnQuery(fakeQuery([
      { type: 'system', subtype: 'init', session_id: 'native-1' },
      { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'hi' } } },
      {
        type: 'assistant',
        message: { content: [{ type: 'tool_use', id: 'call-1', name: 'Bash', input: { command: 'ls' } }] },
      },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'call-1', content: 'ok' }] } },
      { type: 'result', subtype: 'success', usage: { input_tokens: 1, output_tokens: 2 } },
    ]))
    const run = await startClaudeCodeRun(spec(), { credentialEnv: {} })
    expect(run.nativeId()).toBeUndefined()
    const events = []
    for await (const event of run.events) events.push(event)
    expect(events).toEqual([
      { type: 'turn-started', nativeId: 'native-1' },
      { type: 'text-delta', text: 'hi' },
      { type: 'tool-call', callId: 'call-1', name: 'Bash', input: { command: 'ls' } },
      { type: 'tool-result', callId: 'call-1', output: 'ok', isError: false },
      { type: 'turn-completed', usage: { inputTokens: 1, outputTokens: 2 } },
    ])
    expect(run.nativeId()).toBe('native-1')
    await run.dispose()
  })

  it('interrupts and closes the SDK query exactly once', async () => {
    const sdk = fakeQuery([])
    returnQuery(sdk)
    const run = await startClaudeCodeRun(spec(), { credentialEnv: {} })
    await run.interrupt()
    expect(sdk.interrupt).toHaveBeenCalledTimes(1)
    await run.dispose()
    await run.dispose()
    expect(sdk.close).toHaveBeenCalledTimes(1)
  })

  it('reports best-effort interrupt and close failures to the diagnostic sink', async () => {
    const sdk = fakeQuery([], { interruptError: new Error('interrupt boom'), closeError: new Error('close boom') })
    returnQuery(sdk)
    const onError = vi.fn()
    const run = await startClaudeCodeRun(spec(), { credentialEnv: {}, onError })
    await run.interrupt()
    await run.dispose()
    expect(onError).toHaveBeenCalledTimes(2)
  })

  it('aborts the SDK controller when the run signal aborts', async () => {
    const controller = new AbortController()
    const sdk = fakeQuery([])
    returnQuery(sdk)
    const run = await startClaudeCodeRun(spec({ signal: controller.signal }), { credentialEnv: {} })
    const internal = lastOptions().abortController
    expect(internal?.signal.aborted).toBe(false)
    controller.abort()
    expect(internal?.signal.aborted).toBe(true)
    await run.dispose()
  })

  it('starts already aborted when the caller signal is aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const sdk = fakeQuery([])
    returnQuery(sdk)
    const run = await startClaudeCodeRun(spec({ signal: controller.signal }), { credentialEnv: {} })
    expect(lastOptions().abortController?.signal.aborted).toBe(true)
    await run.dispose()
  })

  it('rethrows a synchronous SDK startup failure after detaching the abort listener', async () => {
    const controller = new AbortController()
    vi.mocked(query).mockImplementation(() => { throw new Error('no executable') })
    await expect(startClaudeCodeRun(spec({ signal: controller.signal }), { credentialEnv: {} }))
      .rejects.toThrow('no executable')
    expect(() => { controller.abort() }).not.toThrow()
  })

  it('wraps a non-Error synchronous SDK startup failure', async () => {
    vi.mocked(query).mockImplementation(() => { throw 'plain startup failure' })
    await expect(startClaudeCodeRun(spec(), { credentialEnv: {} })).rejects.toThrow('plain startup failure')
  })
})

describe('claude provider plugin', () => {
  it('registers the claude-code provider with its declared capabilities', async () => {
    const ctx = new Context()
    await ctx.plugin(ExternalHarnessService)
    await ctx.plugin(ClaudePlugin, { credentialRef: 'ANTHROPIC_OAUTH_TOKEN' })
    expect(ctx.externalHarness.get('claude-code')).toMatchObject({
      name: 'claude-code',
      displayName: 'Claude Code',
      capabilities: { resume: true, steer: false, approvals: true },
    })
  })

  it('resolves the configured credential into the CLI environment', async () => {
    const ctx = new Context()
    await ctx.plugin(ExternalHarnessService)
    const resolve = vi.fn(async () => ({ value: 'secret-token', source: 'env' }))
    ctx.provide('credentials', { resolve } as never)
    await ctx.plugin(ClaudePlugin, {
      credentialRef: 'MY_REF',
      pathToClaudeCodeExecutable: '/opt/claude',
    })
    const sdk = fakeQuery([{ type: 'result', subtype: 'success' }])
    returnQuery(sdk)
    const run = await ctx.externalHarness.get('claude-code')?.start(spec())
    expect(resolve).toHaveBeenCalledWith('MY_REF')
    expect(lastOptions()).toMatchObject({ pathToClaudeCodeExecutable: '/opt/claude' })
    expect(lastOptions().env).toMatchObject({ CLAUDE_CODE_OAUTH_TOKEN: 'secret-token' })
    await run?.dispose()
  })

  it('starts without a credential service and when the reference resolves to nothing', async () => {
    const bare = new Context()
    await bare.plugin(ExternalHarnessService)
    await bare.plugin(ClaudePlugin, { credentialRef: 'ANTHROPIC_OAUTH_TOKEN' })
    const sdk = fakeQuery([])
    returnQuery(sdk)
    const bareRun = await bare.externalHarness.get('claude-code')?.start(spec())
    expect(lastOptions().env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN')
    await bareRun?.dispose()

    const empty = new Context()
    await empty.plugin(ExternalHarnessService)
    empty.provide('credentials', { resolve: async () => undefined } as never)
    await empty.plugin(ClaudePlugin, { credentialRef: 'ANTHROPIC_OAUTH_TOKEN' })
    returnQuery(fakeQuery([]))
    const emptyRun = await empty.externalHarness.get('claude-code')?.start(spec())
    expect(lastOptions().env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN')
    await emptyRun?.dispose()
  })

  it('logs named and unnamed teardown failures through the diagnostic sink', async () => {
    const ctx = new Context()
    await ctx.plugin(ExternalHarnessService)
    await ctx.plugin(ClaudePlugin, { credentialRef: 'ANTHROPIC_OAUTH_TOKEN' })
    const warnings: string[] = []
    ctx.logger.warn = ((message: unknown) => { warnings.push(String(message)) }) as typeof ctx.logger.warn

    const sdk = fakeQuery([], { closeError: new Error('named close failure') })
    returnQuery(sdk)
    const run = await ctx.externalHarness.get('claude-code')?.start(spec())
    await run?.dispose()

    const plain = fakeQuery([], { closeError: 'plain close failure' })
    returnQuery(plain)
    const plainRun = await ctx.externalHarness.get('claude-code')?.start(spec())
    await plainRun?.dispose()

    expect(warnings.some(message => message.includes('named close failure'))).toBe(true)
    expect(warnings.some(message => message.includes('plain close failure'))).toBe(true)
  })
})
