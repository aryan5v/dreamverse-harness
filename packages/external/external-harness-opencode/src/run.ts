/**
 * One live OpenCode turn: spawn or connect to the owned server, admit the
 * prompt to a native session, and translate the server's event stream into the
 * normalized external-harness events. The run owns its server process group
 * and its event subscription; disposal stops both on every terminal path.
 *
 * @module @deepseek-ai/dsh-external-harness-opencode/run
 */

import type { ExternalHarnessEvent, ExternalHarnessRun, ExternalHarnessSpec } from '@deepseek-ai/dsh-external-harness'
import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess'
import {
  abortSession,
  addMcpServer,
  createSession,
  promptAsync,
  replyPermission,
  subscribeEvents,
} from './client.ts'
import type { OpencodeConnection, OpencodeEventStream } from './client.ts'
import { OpencodeEventMapper } from './events.ts'
import { OpencodeServerLedger } from './ledger.ts'
import { asRecord, asString } from './narrow.ts'
import { permissionRuleset } from './permissions.ts'
import { startOwnedOpencodeServer } from './server.ts'

/** Fully resolved inputs for one OpenCode run. */
export interface OpencodeRunOptions {
  /** Validated executable path or PATH name for `opencode`. */
  readonly opencodePath: string
  /** Credentials to export into the server's environment. */
  readonly credentialEnv: Record<string, string>
  /** Optional `provider/model` override passed to session creation and prompting. */
  readonly model?: string
  /** How long to wait for the owned server's health endpoint. */
  readonly serverStartTimeoutMs: number
  /** Ledger recording the owned server process group. */
  readonly ledger: OpencodeServerLedger
  /** Host diagnostic sink for best-effort teardown and interrupt failures. */
  readonly onError?: (error: unknown) => void
}

/** One pending approval the server raised. */
interface PermissionAsk {
  /** Server-issued request id answered through `permission.reply`. */
  readonly requestID: string
  /** Permission category shown to the conversation as the tool name. */
  readonly tool: string
  /** Free-form request input for the approval card. */
  readonly input: unknown
  /** Prompt reason, when the server supplied one. */
  readonly reason: string | undefined
}

/** Human-readable message for an unknown thrown value. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Split a `provider/model` setting into the shape the OpenCode API accepts.
 * @param value - the configured model, or undefined when unset.
 * @returns the provider and model ids, or undefined for an unusable setting.
 */
export function parseModel(value: string | undefined): { providerID: string; modelID: string } | undefined {
  if (value === undefined) return undefined
  const separator = value.indexOf('/')
  if (separator <= 0 || separator === value.length - 1) return undefined
  return { providerID: value.slice(0, separator), modelID: value.slice(separator + 1) }
}

/** The session a frame belongs to, for classic session and part frames. */
function eventSessionID(raw: unknown): string | undefined {
  const event = asRecord(raw)
  const properties = asRecord(event?.['properties'])
  return asString(properties?.['sessionID'])
    ?? asString(asRecord(properties?.['part'])?.['sessionID'])
}

/** Narrow a `permission.asked` frame into the request the run must answer. */
function permissionRequest(raw: unknown): PermissionAsk | undefined {
  const event = asRecord(raw)
  if (asString(event?.['type']) !== 'permission.asked') return undefined
  const properties = asRecord(event?.['properties'])
  const requestID = asString(properties?.['id'])
  if (requestID === undefined) return undefined
  const metadata = asRecord(properties?.['metadata'])
  return {
    requestID,
    tool: asString(properties?.['permission']) ?? 'unknown',
    input: properties?.['metadata'] ?? properties?.['patterns'],
    reason: asString(metadata?.['reason']),
  }
}

/** One live OpenCode turn: the native session id, the event translation, and teardown. */
class OpencodeRun implements ExternalHarnessRun {
  private readonly mapper: OpencodeEventMapper
  private readonly control = new AbortController()
  private disposed = false

  /**
   * @param server - the owned server's connection details and stop operation.
   * @param stream - the open event subscription for this turn.
   * @param sessionID - the native session the prompt was admitted to.
   * @param spec - the resolved request, including the approval bridge.
   * @param onError - host diagnostic sink for best-effort failures.
   */
  constructor(
    private readonly server: { readonly connection: OpencodeConnection; readonly stop: () => Promise<void> },
    private readonly stream: OpencodeEventStream,
    private readonly sessionID: string,
    private readonly spec: ExternalHarnessSpec,
    private readonly onError: ((error: unknown) => void) | undefined,
  ) {
    this.mapper = new OpencodeEventMapper(spec.mcp?.name)
  }

  /** The native OpenCode session id, known as soon as the run starts. */
  nativeId(): string | undefined {
    return this.sessionID
  }

  /** The server event stream translated into normalized events. */
  get events(): AsyncIterable<ExternalHarnessEvent> {
    return this.translate()
  }

  private async *translate(): AsyncGenerator<ExternalHarnessEvent> {
    yield { type: 'turn-started', nativeId: this.sessionID }
    try {
      for await (const raw of this.stream.events) {
        const owner = eventSessionID(raw)
        if (owner !== undefined && owner !== this.sessionID) continue
        const permission = permissionRequest(raw)
        if (permission !== undefined) {
          await this.answer(permission)
          continue
        }
        for (const event of this.mapper.map(raw)) {
          yield event
          if (event.type === 'turn-completed' || event.type === 'error') return
        }
      }
    } catch (error: unknown) {
      if (this.disposed) return
      yield { type: 'error', message: messageOf(error) }
      return
    }
    yield { type: 'error', message: 'OpenCode closed the event stream before the turn completed' }
  }

  /** Ask the conversation for a decision and answer the server's request. */
  private async answer(permission: PermissionAsk): Promise<void> {
    const decision = await this.spec.approve({
      tool: permission.tool,
      input: permission.input,
      ...permission.reason === undefined ? {} : { reason: permission.reason },
    })
    await replyPermission(
      this.server.connection,
      permission.requestID,
      decision === 'allow' ? 'once' : 'reject',
      this.control.signal,
    )
  }

  /** Ask the server to stop the running turn. */
  async interrupt(): Promise<void> {
    try {
      await abortSession(this.server.connection, this.sessionID, this.spec.cwd, this.control.signal)
    } catch (error: unknown) {
      // A turn the server already settled has nothing to abort; the stream end
      // still closes the operator's durable turn boundary.
      this.onError?.(error)
    }
  }

  /** Close the event subscription and stop the owned server. Idempotent. */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.control.abort()
    try {
      this.stream.close()
    } catch (error: unknown) {
      this.onError?.(error)
    }
    try {
      await this.server.stop()
    } catch (error: unknown) {
      this.onError?.(error)
    }
  }
}

/**
 * Drive one turn against an already-started owned server.
 * @param server - the running server's connection and stop operation.
 * @param spec - the resolved workspace, prompt, resume id, MCP grant, and approval bridge.
 * @param options - credential environment, model, timeout, ledger, and diagnostic sink.
 * @returns the live run after the prompt was admitted.
 */
export async function createOpencodeRun(
  server: { readonly connection: OpencodeConnection; readonly stop: () => Promise<void> },
  spec: ExternalHarnessSpec,
  options: OpencodeRunOptions,
): Promise<ExternalHarnessRun> {
  const model = parseModel(options.model)
  const session = spec.resumeId === undefined
    ? await createSession(server.connection, {
      directory: spec.cwd,
      permission: permissionRuleset(spec.permissionMode),
      ...model === undefined ? {} : { model },
    }, spec.signal)
    : { id: spec.resumeId }
  if (spec.mcp !== null) {
    await addMcpServer(server.connection, spec.mcp, spec.signal)
  }
  const stream = await subscribeEvents(server.connection, spec.cwd, spec.signal)
  try {
    await promptAsync(server.connection, {
      sessionID: session.id,
      directory: spec.cwd,
      text: spec.prompt,
      ...spec.instructions === undefined ? {} : { system: spec.instructions },
      ...model === undefined ? {} : { model },
    }, spec.signal)
  } catch (error: unknown) {
    stream.close()
    throw error
  }
  return new OpencodeRun(server, stream, session.id, spec, options.onError)
}

/**
 * Start one OpenCode turn, spawning the owned server first.
 * @param spec - the resolved workspace, prompt, resume id, MCP grant, and approval bridge.
 * @param options - executable path, credentials, model, timeout, ledger, and diagnostic sink.
 * @returns the live run after the server started and the prompt was admitted.
 */
export async function startOpencodeRun(
  spec: ExternalHarnessSpec,
  options: OpencodeRunOptions,
): Promise<ExternalHarnessRun> {
  const server = await startOwnedOpencodeServer({
    command: options.opencodePath,
    cwd: spec.cwd,
    env: { ...scrubbedParentEnv(), ...options.credentialEnv, ...spec.env },
    timeoutMs: options.serverStartTimeoutMs,
    ledger: options.ledger,
  })
  try {
    return await createOpencodeRun(server, spec, options)
  } catch (error: unknown) {
    await server.stop()
    throw error
  }
}
