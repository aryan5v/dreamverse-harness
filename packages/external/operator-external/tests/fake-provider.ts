import type {
  ExternalHarnessCapabilities,
  ExternalHarnessEvent,
  ExternalHarnessProvider,
  ExternalHarnessRun,
  ExternalHarnessSpec,
} from '@deepseek-ai/dsh-external-harness'

/** One scripted run whose events the test emits by hand. */
export class ManualRun implements ExternalHarnessRun {
  private readonly queue: ExternalHarnessEvent[] = []
  private wake: (() => void) | undefined
  private finished = false
  private native: string | undefined

  /** Number of interrupt requests the operator delivered. */
  interruptCalls = 0
  /** Number of dispose calls the operator delivered. */
  disposeCalls = 0

  /** The native thread id the run reported, once one arrived. */
  nativeId(): string | undefined { return this.native }

  /** The single consumption stream over queued events. */
  readonly events: AsyncIterable<ExternalHarnessEvent> = this.iterate()

  private async *iterate(): AsyncGenerator<ExternalHarnessEvent> {
    while (true) {
      while (this.queue.length > 0) {
        // The loop condition above guarantees an element.
        const event = this.queue.shift() as ExternalHarnessEvent
        if (event.type === 'turn-started' && event.nativeId !== undefined) this.native = event.nativeId
        yield event
      }
      if (this.finished) return
      await new Promise<void>((resolve) => { this.wake = resolve })
    }
  }

  /** Queue one normalized event for the operator's stream. */
  emit(event: ExternalHarnessEvent): void {
    this.queue.push(event)
    this.wake?.()
    this.wake = undefined
  }

  /** End the stream after every queued event. */
  finish(): void {
    this.finished = true
    this.wake?.()
    this.wake = undefined
  }

  /** Record the interrupt and end the stream, like a harness that stops and settles. */
  async interrupt(): Promise<void> {
    this.interruptCalls += 1
    this.finish()
  }

  /** Record the dispose request. */
  async dispose(): Promise<void> {
    this.disposeCalls += 1
  }
}

/** A provider whose turns the test drives one event at a time. */
export class ManualProvider implements ExternalHarnessProvider {
  readonly name: string
  readonly displayName = 'Manual Harness'
  readonly capabilities: ExternalHarnessCapabilities

  /** Every start spec the operator resolved, in order. */
  readonly specs: ExternalHarnessSpec[] = []
  private readonly runs: ManualRun[] = []
  private readonly waiters: PromiseWithResolvers<ManualRun>[] = []
  private startGate: PromiseWithResolvers<boolean> | undefined

  /** When set, the next `start` rejects with this error after any gate releases. */
  failNextStart: Error | undefined

  constructor(name = 'claude-code', capabilities: ExternalHarnessCapabilities = {
    resume: true,
    steer: false,
    approvals: true,
  }) {
    this.name = name
    this.capabilities = capabilities
  }

  /** Hold the next `start` until `releaseStart()` is called. */
  gateStart(): void {
    this.startGate = Promise.withResolvers<boolean>()
  }

  /** Release a gated `start`. */
  releaseStart(): void {
    this.startGate?.resolve(true)
    this.startGate = undefined
  }

  async start(spec: ExternalHarnessSpec): Promise<ExternalHarnessRun> {
    if (this.startGate !== undefined) await this.startGate.promise
    if (this.failNextStart !== undefined) {
      const error = this.failNextStart
      this.failNextStart = undefined
      throw error
    }
    this.specs.push(spec)
    const run = new ManualRun()
    const waiter = this.waiters.shift()
    if (waiter === undefined) this.runs.push(run)
    else waiter.resolve(run)
    return run
  }

  /** Wait for the next run the operator starts. */
  async nextRun(): Promise<ManualRun> {
    const ready = this.runs.shift()
    if (ready !== undefined) return ready
    const waiter = Promise.withResolvers<ManualRun>()
    this.waiters.push(waiter)
    return await waiter.promise
  }
}
