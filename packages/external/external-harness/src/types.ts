/**
 * Wire vocabulary for the external-harness capability seam: the normalized
 * provider contract, one start request, one live run, and the events a run
 * yields. Providers are trusted same-process implementations; callers treat
 * descriptors and returned values as borrowed immutable data.
 *
 * @module @deepseek-ai/dsh-external-harness/types
 */

import type { SessionId } from '@deepseek-ai/dsh-session'

/**
 * The start-time features one external harness supports. A consumer reads
 * these declared flags instead of matching a provider name, so a new harness
 * joins the seam by declaring what it can do rather than by adding a case.
 */
export interface ExternalHarnessCapabilities {
  /** The harness can continue a prior native thread when the run receives a `resumeId`. */
  readonly resume: boolean
  /** The harness accepts steering input while a turn is running. */
  readonly steer: boolean
  /** The harness can surface tool approvals through {@link ExternalHarnessSpec.approve}. */
  readonly approvals: boolean
}

/**
 * One fully resolved request to start a conversation turn on an external
 * harness. The operator plugin owns resolution: it derives the workspace from
 * the Session header, mints the MCP grant, reads the stored native id, and
 * installs the approval bridge before calling {@link ExternalHarnessProvider.start}.
 */
export interface ExternalHarnessSpec {
  /** Session identity the run belongs to; used for correlation and diagnostics only. */
  readonly sessionId: SessionId
  /** Absolute working directory the harness must run in (the Session header's `cwd`). */
  readonly cwd: string
  /** The user turn's prompt text, exactly as admitted to the model. */
  readonly prompt: string
  /** Native thread id to continue; present only when a prior run recorded one and the provider advertises `resume`. */
  readonly resumeId?: string
  /**
   * The conversation's permission level, mapped by each provider onto its own
   * native mode. `supervised` asks through {@link approve}; `auto-edit` accepts
   * file edits without asking; `full` bypasses native permission checks.
   */
  readonly permissionMode: 'supervised' | 'auto-edit' | 'full'
  /**
   * The MCP grant that exposes this deployment's own tools to the harness, or
   * `null` when the deployment hosts no MCP endpoint. A provider registers the
   * endpoint under {@link name} and permits its whole tool namespace.
   */
  readonly mcp: {
    /** Server name the harness registers the endpoint under. */
    readonly name: string
    /** Streamable-HTTP endpoint URL the harness connects to. */
    readonly url: string
    /** Request headers the harness sends with every MCP call (the bearer grant). */
    readonly headers: Record<string, string>
  } | null
  /** Extra system-prompt text appended after the harness's own instructions. */
  readonly instructions?: string
  /** Explicit environment variables layered over the provider's own credential-scrubbed environment. */
  readonly env?: Record<string, string>
  /**
   * Aborts the run when the conversation's turn is cancelled. A provider must
   * treat an aborted signal as a request to stop promptly and settle its run.
   */
  readonly signal: AbortSignal
  /**
   * Ask the conversation's approval service for a decision on one tool call.
   * Providers call this only in `supervised` mode and only when they advertise
   * `capabilities.approvals`.
   * @param request - the harness tool identity and the harness's reason for asking.
   * @returns `'allow'` for one granted call, `'deny'` for a refusal.
   */
  approve(request: { readonly tool: string; readonly reason?: string; readonly input?: unknown }): Promise<'allow' | 'deny'>
}

/**
 * One live external-harness run: the native thread id once known, the ordered
 * event stream for the turn, and the two teardown operations. A run is single
 * consumption and single ownership; the operator plugin disposes exactly one
 * run per turn on every terminal path.
 */
export interface ExternalHarnessRun {
  /**
   * The harness's native thread/session id, once the run has reported it.
   * @returns the native id, or `undefined` before the harness announces one.
   */
  nativeId(): string | undefined
  /** The turn's normalized events, in harness order. Iterated exactly once by the owning operator. */
  readonly events: AsyncIterable<ExternalHarnessEvent>
  /**
   * Ask the harness to stop the running turn. Resolves once the request is
   * delivered; the event stream still settles the run, so callers await both.
   * @returns fulfillment after the interrupt request is delivered.
   */
  interrupt(): Promise<void>
  /**
   * Release the run's process, connection, or other native resources. Idempotent;
   * safe to call after the event stream has already ended.
   * @returns fulfillment after the run is quiescent.
   */
  dispose(): Promise<void>
}

/**
 * One normalized observation from an external harness. Providers translate
 * their own protocol into this union, so the operator plugin and every
 * downstream renderer stay harness-agnostic. A provider emits either
 * `text-delta`/`reasoning-delta` increments or a whole `message` for the same
 * content, never both.
 */
export type ExternalHarnessEvent =
  | {
    /** The harness opened a turn and, when available, reported its native thread id. */
    readonly type: 'turn-started'
    /** Native thread/session id; absent when the harness assigns none. */
    readonly nativeId?: string
  }
  | {
    /** An increment of visible assistant text. */
    readonly type: 'text-delta'
    /** The increment text, exactly as the harness produced it. */
    readonly text: string
  }
  | {
    /** An increment of assistant reasoning text, kept separate from visible text. */
    readonly type: 'reasoning-delta'
    /** The reasoning increment text. */
    readonly text: string
  }
  | {
    /** A complete assistant text message for a harness that does not stream increments. */
    readonly type: 'message'
    /** The message text. */
    readonly text: string
  }
  | {
    /** The harness invoked one of its own tools. */
    readonly type: 'tool-call'
    /** Harness-issued call id, paired with the matching {@link ExternalHarnessEvent} `tool-result`. */
    readonly callId: string
    /** Harness tool name, shown verbatim in the conversation. */
    readonly name: string
    /** Raw harness tool input; serialized to JSON when recorded in the Session log. */
    readonly input: unknown
    /**
     * The tool's own name on the {@link ExternalHarnessSpec.mcp} endpoint when
     * the call targets that endpoint, without the harness's server-name
     * prefix; absent for native harness tools and other MCP servers.
     */
    readonly mcpTool?: string
  }
  | {
    /** The harness completed one of its own tool calls. */
    readonly type: 'tool-result'
    /** The call id this result answers. */
    readonly callId: string
    /** Model-facing output text. */
    readonly output: string
    /** Whether the harness tool failed. */
    readonly isError: boolean
  }
  | {
    /** The harness completed the turn. */
    readonly type: 'turn-completed'
    /** Token accounting the harness reported, when it reported any. */
    readonly usage?: {
      /** Input tokens consumed by the turn. */
      readonly inputTokens: number
      /** Output tokens produced by the turn. */
      readonly outputTokens: number
    }
  }
  | {
    /** The harness reported a terminal failure for the turn. */
    readonly type: 'error'
    /** Human-readable failure text. */
    readonly message: string
  }

/**
 * One registered external harness. A provider is a trusted same-process
 * implementation registered under a unique {@link name}; the operator plugin
 * registers one conversation operator per provider.
 */
export interface ExternalHarnessProvider {
  /** Unique registry name and operator id (for example `claude-code`). */
  readonly name: string
  /** Human-readable provider name for settings and diagnostics. */
  readonly displayName: string
  /** Declared start-time features; consumers read these instead of the provider name. */
  readonly capabilities: ExternalHarnessCapabilities
  /**
   * Start one turn on the harness.
   * @param spec - the resolved workspace, prompt, resume id, MCP grant, environment, and approval bridge.
   * @returns the live run after the harness accepted the request.
   */
  start(spec: ExternalHarnessSpec): Promise<ExternalHarnessRun>
}
