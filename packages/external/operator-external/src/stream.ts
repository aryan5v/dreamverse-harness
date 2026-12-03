/**
 * Process-local assistant framing for one external-harness turn: folds
 * normalized text and reasoning increments into the compact durable stream and
 * the live `agent/assistant-stream` frames, using the same accumulator and
 * block assembler every model adapter uses.
 *
 * @module @deepseek-ai/dsh-operator-external/stream
 */

import {
  AssistantStreamAccumulator,
  BlockAssembler,
  LlmAttemptId,
} from '@deepseek-ai/dsh-llm'
import type { AssistantStreamRecord, ContentBlock, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { AssistantStreamFrame } from '@deepseek-ai/dsh-agent'
import type { SessionEventMap, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'

/* jscpd:ignore-start -- the loop's attempt framer is private to agent-loop; the
 * operator reuses the public accumulator and assembler with the same framing
 * rules so its durable settlement and live frames reconstruct identically. */
/**
 * One external-harness turn's assistant stream: a single text block and an
 * optional reasoning block, compacted for the durable `assistant/message` and
 * published as ordered live frames.
 */
export class OperatorStreamAttempt {
  private readonly accumulator = new AssistantStreamAccumulator()
  private readonly assembler = new BlockAssembler()
  private frameIndex = 0
  private blockIndex = 0
  private revision = 0
  private textBlock: number | undefined
  private reasoningBlock: number | undefined

  /** Attempt identity unique within this Agent lifecycle. */
  readonly attemptId: LlmAttemptId

  /**
   * @param sessionId - identity embedded only in the Agent-lifecycle-local attempt id.
   * @param attempt - attached-Session-local attempt counter.
   * @param turn - durable turn owning the run.
   * @param step - durable step owning the run.
   * @param emit - agent-scoped notification publisher.
   */
  constructor(
    sessionId: SessionId,
    attempt: number,
    readonly turn: number,
    readonly step: number,
    private readonly emit: (frame: AssistantStreamFrame) => void,
  ) {
    this.attemptId = LlmAttemptId(`${sessionId}:${attempt}`)
  }

  /** Publish the opening marker before the first delivered chunk. */
  start(): void {
    this.emit({
      type: 'start',
      attemptId: this.attemptId,
      revision: ++this.revision,
      turn: this.turn,
      step: this.step,
    })
  }

  /**
   * Append visible assistant text, opening the text block on first use.
   * @param text - the increment text.
   */
  pushText(text: string): void {
    this.textBlock ??= this.blockIndex++
    this.push({ type: 'text-delta', index: this.textBlock, text })
  }

  /**
   * Append assistant reasoning text, opening the reasoning block on first use.
   * @param text - the reasoning increment text.
   */
  pushReasoning(text: string): void {
    this.reasoningBlock ??= this.blockIndex++
    this.push({ type: 'reasoning-delta', index: this.reasoningBlock, text })
  }

  /**
   * Publish terminal settlement after the matching durable event commits.
   * @param eventType - durable settlement type.
   * @param append - synchronous durable append returning its committed seq.
   */
  settle(eventType: 'assistant/message' | 'assistant/attempt', append: () => SessionSeq): void {
    let seq: SessionSeq
    try {
      seq = append()
    } catch (error: unknown) {
      this.abandon()
      throw error
    }
    this.emit({
      type: 'end',
      attemptId: this.attemptId,
      revision: ++this.revision,
      index: this.frameIndex,
      outcome: { kind: 'committed', eventType, seq },
    })
  }

  /** Publish abandonment when no durable attempt event can be committed. */
  abandon(): void {
    this.emit({
      type: 'end',
      attemptId: this.attemptId,
      revision: ++this.revision,
      index: this.frameIndex,
      outcome: { kind: 'abandoned' },
    })
  }

  /** Exact compact stream for the final durable event. */
  get stream(): SessionEventMap['assistant/attempt']['stream'] {
    return [...this.accumulator.snapshot()] as AssistantStreamRecord[]
  }

  /** Canonical completed-message blocks from the same chunks. */
  blocks(): ContentBlock[] {
    return this.assembler.blocks()
  }

  /** Safe visible prefix when cancellation interrupts the run. */
  interruptedBlocks(): ContentBlock[] {
    return this.assembler.interruptedBlocks()
  }

  private push(chunk: StreamChunk): void {
    const timed = this.accumulator.push({ time: Date.now(), chunk })
    this.assembler.push(timed.chunk)
    this.emit({
      type: 'chunk',
      attemptId: this.attemptId,
      revision: ++this.revision,
      index: this.frameIndex++,
      time: timed.time,
      chunk: timed.chunk,
    })
  }
}
/* jscpd:ignore-end */
