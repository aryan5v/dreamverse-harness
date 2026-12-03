/**
 * Project a harness tool result into the MCP `CallToolResult` vocabulary:
 * text blocks stay text, durable image references become base64 MCP image
 * blocks, and every other block becomes an explanatory text block. This is
 * the inverse of the `mcp-client` bridge's MCP-to-harness projection.
 *
 * @module
 */

import type { AttachmentStore, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import type { CallToolResult, ContentBlock as McpContentBlock } from '@modelcontextprotocol/server'

/**
 * Convert one settled harness tool result into an MCP tool-call result.
 *
 * Cancellation is preserved: when reading an image rejects because `signal`
 * aborted, the abort propagates instead of degrading to a text placeholder.
 *
 * @param result - the registry's settled success or failure outcome.
 * @param attachments - optional durable attachment store used to read image bytes.
 * @param signal - the MCP request's cancellation signal.
 * @returns an MCP result carrying the converted content and the failure flag.
 */
export async function toCallToolResult(
  result: ToolExecutionResult,
  attachments: AttachmentStore | undefined,
  signal: AbortSignal,
): Promise<CallToolResult> {
  const content: McpContentBlock[] = []
  for (const block of result.content) {
    content.push(await toMcpBlock(block, attachments, signal))
  }
  return result.isError ? { content, isError: true } : { content }
}

/**
 * Convert one harness content block.
 * @param block - a model-facing harness content block.
 * @param attachments - optional durable attachment store.
 * @param signal - the MCP request's cancellation signal.
 * @returns the MCP content block.
 */
async function toMcpBlock(
  block: ContentBlock,
  attachments: AttachmentStore | undefined,
  signal: AbortSignal,
): Promise<McpContentBlock> {
  switch (block.type) {
    case 'text':
      return { type: 'text', text: block.text }
    case 'image':
      return await toImageBlock(block.attachment, attachments, signal)
    default:
      return describeUnsupported(block)
  }
}

/**
 * Read one durable image reference into an MCP base64 image block.
 * @param ref - durable normalized image reference from the result.
 * @param attachments - optional durable attachment store.
 * @param signal - the MCP request's cancellation signal.
 * @returns an MCP image block, or a text explanation when the bytes are unavailable.
 */
async function toImageBlock(
  ref: ImageAttachmentRef,
  attachments: AttachmentStore | undefined,
  signal: AbortSignal,
): Promise<McpContentBlock> {
  if (attachments === undefined) return unavailableImage(ref, 'no attachment store is mounted')
  try {
    const stored = await attachments.readImage(ref, signal)
    return { type: 'image', data: Buffer.from(stored.data).toString('base64'), mimeType: ref.mediaType }
  } catch (error: unknown) {
    if (signal.aborted) throw error
    return unavailableImage(ref, error instanceof Error ? error.message : 'the image could not be read')
  }
}

/**
 * Describe a content block the MCP vocabulary cannot carry.
 * @param block - harness block with no MCP equivalent.
 * @returns a text block naming the unsupported block type.
 */
function describeUnsupported(block: ContentBlock): McpContentBlock {
  return { type: 'text', text: `[unsupported content block: ${block.type}]` }
}

/**
 * Describe an image block whose bytes could not be projected.
 * @param ref - the image reference that was not read.
 * @param reason - why the bytes are unavailable.
 * @returns a text block naming the media type and reason.
 */
function unavailableImage(ref: ImageAttachmentRef, reason: string): McpContentBlock {
  return { type: 'text', text: `[image unavailable: ${ref.mediaType}; ${reason}]` }
}
