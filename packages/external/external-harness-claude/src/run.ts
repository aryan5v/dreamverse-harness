/**
 * One live Claude Code turn driven through the official Agent SDK. The SDK
 * spawns the user's installed CLI, so native settings and login stay
 * authoritative; this module only translates the SDK message stream into the
 * normalized external-harness events.
 *
 * @module @deepseek-ai/dsh-external-harness-claude/run
 */

import { query as officialQuery } from '@anthropic-ai/claude-agent-sdk'
import type { CanUseTool, Options, PermissionMode, Query } from '@anthropic-ai/claude-agent-sdk'
import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess'
import type { ExternalHarnessEvent, ExternalHarnessRun, ExternalHarnessSpec } from '@deepseek-ai/dsh-external-harness'
import { mapSdkMessage } from './messages.ts'

/**
 * Map the operator's permission level onto Claude Code's native mode.
 * @param mode - the conversation's requested permission level.
 * @returns the native Claude Code permission mode, never an emulation.
 */
export function mapPermissionMode(mode: ExternalHarnessSpec['permissionMode']): PermissionMode {
  switch (mode) {
    case 'supervised': return 'default'
    case 'auto-edit': return 'acceptEdits'
    case 'full': return 'bypassPermissions'
  }
}

/** Fully resolved inputs for one provider run. */
export interface ClaudeCodeRunOptions {
  /** Explicit credentials merged over the scrubbed parent environment. */
  readonly credentialEnv: Record<string, string>
  /** Optional explicit path to the Claude Code executable. */
  readonly pathToClaudeCodeExecutable?: string
  /** Host diagnostic sink for best-effort teardown and interrupt failures. */
  readonly onError?: (error: unknown) => void
}

/** Bridge supervised Claude Code permission prompts onto the conversation's approval service. */
function approvalCallback(spec: ExternalHarnessSpec): CanUseTool {
  return async (toolName, input, options) => {
    const decision = await spec.approve({
      tool: toolName,
      input,
      ...options.decisionReason === undefined ? {} : { reason: options.decisionReason },
    })
    return decision === 'allow'
      ? { behavior: 'allow', updatedInput: input }
      : { behavior: 'deny', message: 'The conversation operator denied this tool call.' }
  }
}

/** One live SDK query: the native id cache, the event translation, and teardown. */
class ClaudeCodeRun implements ExternalHarnessRun {
  private native: string | undefined
  private disposed = false

  /**
   * @param q - the published SDK query.
   * @param detach - removes the caller-abort listener installed at start.
   * @param onError - host diagnostic sink for best-effort failures.
   * @param mcpServer - server name of the run's MCP grant, when the run has one.
   */
  constructor(
    private readonly q: Query,
    private readonly detach: () => void,
    private readonly onError: ((error: unknown) => void) | undefined,
    private readonly mcpServer: string | undefined,
  ) {}

  /** The native Claude Code session id, once the SDK reported it. */
  nativeId(): string | undefined {
    return this.native
  }

  /** The SDK message stream translated into normalized events. */
  get events(): AsyncIterable<ExternalHarnessEvent> {
    return this.translate()
  }

  private async *translate(): AsyncGenerator<ExternalHarnessEvent> {
    for await (const message of this.q) {
      for (const event of mapSdkMessage(message, this.mcpServer)) {
        if (event.type === 'turn-started' && event.nativeId !== undefined) this.native = event.nativeId
        yield event
      }
    }
  }

  /** Ask Claude Code to stop the running turn. */
  async interrupt(): Promise<void> {
    try {
      await this.q.interrupt()
    } catch (error: unknown) {
      // A turn that already settled has nothing to interrupt; the operator still
      // closes its durable turn boundary from the stream end.
      this.onError?.(error)
    }
  }

  /** Close the SDK query and release the caller's abort listener. Idempotent. */
  dispose(): Promise<void> {
    if (this.disposed) return Promise.resolve()
    this.disposed = true
    this.detach()
    try {
      this.q.close()
    } catch (error: unknown) {
      // Closing a query whose transport already ended has nothing left to release.
      this.onError?.(error)
    }
    return Promise.resolve()
  }
}

/**
 * Start one Claude Code turn.
 * @param spec - the resolved workspace, prompt, resume id, MCP grant, permission level, and abort signal.
 * @param options - resolved credentials, optional CLI path, and diagnostic sink.
 * @returns the live run after the SDK accepted the request.
 */
export function startClaudeCodeRun(
  spec: ExternalHarnessSpec,
  options: ClaudeCodeRunOptions,
): Promise<ExternalHarnessRun> {
  const controller = new AbortController()
  const onAbort = (): void => { controller.abort(new Error('external-harness-claude: run cancelled')) }
  if (spec.signal.aborted) onAbort()
  else spec.signal.addEventListener('abort', onAbort, { once: true })
  const detach = (): void => { spec.signal.removeEventListener('abort', onAbort) }
  const permissionMode = mapPermissionMode(spec.permissionMode)
  const queryOptions: Options = {
    abortController: controller,
    cwd: spec.cwd,
    env: { ...scrubbedParentEnv(), ...options.credentialEnv, ...spec.env },
    includePartialMessages: true,
    allowedTools: spec.mcp === null ? [] : [`mcp__${spec.mcp.name}__*`],
    permissionMode,
    ...permissionMode === 'bypassPermissions' ? { allowDangerouslySkipPermissions: true } : {},
    ...spec.resumeId === undefined ? {} : { resume: spec.resumeId },
    ...spec.mcp === null ? {} : {
      mcpServers: { [spec.mcp.name]: { type: 'http', url: spec.mcp.url, headers: spec.mcp.headers } },
    },
    ...spec.instructions === undefined ? {} : { appendSystemPrompt: spec.instructions },
    ...options.pathToClaudeCodeExecutable === undefined
      ? {}
      : { pathToClaudeCodeExecutable: options.pathToClaudeCodeExecutable },
    ...permissionMode === 'default' ? { canUseTool: approvalCallback(spec) } : {},
  }
  try {
    const q = officialQuery({ prompt: spec.prompt, options: queryOptions })
    return Promise.resolve(new ClaudeCodeRun(q, detach, options.onError, spec.mcp?.name))
  } catch (error: unknown) {
    detach()
    return Promise.reject(error instanceof Error ? error : new Error(String(error)))
  }
}
