import { describe, expect, it } from 'vitest'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import type { AttachmentStore, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { toCallToolResult } from '../src/convert.ts'

const REF: ImageAttachmentRef = {
  attachmentId: AttachmentId('image-1'),
  mediaType: 'image/png',
  bytes: 3,
  width: 1,
  height: 1,
}

const TEXT_SUCCESS: ToolExecutionResult = {
  isError: false,
  value: null,
  content: [{ type: 'text', text: 'hello' }],
}

/** Build a partial attachment store exposing only the image read used by conversion. */
function attachmentsWith(
  readImage: (ref: ImageAttachmentRef, signal?: AbortSignal) => Promise<{ ref: ImageAttachmentRef; data: Uint8Array }>,
): AttachmentStore {
  return { readImage } as never
}

describe('tool result conversion', () => {
  it('keeps text content and a successful outcome', async () => {
    await expect(toCallToolResult(TEXT_SUCCESS, undefined, new AbortController().signal))
      .resolves.toEqual({ content: [{ type: 'text', text: 'hello' }] })
  })

  it('marks a failed outcome as an MCP error', async () => {
    const failure: ToolExecutionResult = {
      isError: true,
      error: { message: 'tool failed' },
      content: [{ type: 'text', text: 'tool failed' }],
    }
    await expect(toCallToolResult(failure, undefined, new AbortController().signal))
      .resolves.toEqual({ content: [{ type: 'text', text: 'tool failed' }], isError: true })
  })

  it('reads a durable image into a base64 MCP image block', async () => {
    const result: ToolExecutionResult = {
      isError: false,
      value: null,
      content: [{ type: 'image', attachment: REF }],
    }
    const attachments = attachmentsWith(async () => ({ ref: REF, data: new Uint8Array([1, 2, 3]) }))
    await expect(toCallToolResult(result, attachments, new AbortController().signal))
      .resolves.toEqual({ content: [{ type: 'image', data: 'AQID', mimeType: 'image/png' }] })
  })

  it('describes an image when no attachment store is mounted', async () => {
    const result: ToolExecutionResult = {
      isError: false,
      value: null,
      content: [{ type: 'image', attachment: REF }],
    }
    await expect(toCallToolResult(result, undefined, new AbortController().signal)).resolves.toEqual({
      content: [{ type: 'text', text: '[image unavailable: image/png; no attachment store is mounted]' }],
    })
  })

  it('describes an image whose bytes cannot be read', async () => {
    const result: ToolExecutionResult = {
      isError: false,
      value: null,
      content: [{ type: 'image', attachment: REF }],
    }
    const attachments = attachmentsWith(async () => { throw new Error('missing bytes') })
    await expect(toCallToolResult(result, attachments, new AbortController().signal)).resolves.toEqual({
      content: [{ type: 'text', text: '[image unavailable: image/png; missing bytes]' }],
    })
  })

  it('uses a stable fallback for a non-Error image read failure', async () => {
    const result: ToolExecutionResult = {
      isError: false,
      value: null,
      content: [{ type: 'image', attachment: REF }],
    }
    const attachments = attachmentsWith(async () => { throw 'refused' })
    await expect(toCallToolResult(result, attachments, new AbortController().signal)).resolves.toEqual({
      content: [{ type: 'text', text: '[image unavailable: image/png; the image could not be read]' }],
    })
  })

  it('propagates an image read failure that coincides with cancellation', async () => {
    const result: ToolExecutionResult = {
      isError: false,
      value: null,
      content: [{ type: 'image', attachment: REF }],
    }
    const controller = new AbortController()
    controller.abort()
    const attachments = attachmentsWith(async () => { throw new Error('stopped') })
    await expect(toCallToolResult(result, attachments, controller.signal)).rejects.toThrow('stopped')
  })

  it('describes a content block with no MCP equivalent', async () => {
    const result: ToolExecutionResult = {
      isError: false,
      value: null,
      content: [{ type: 'reasoning', text: 'thinking' }],
    }
    await expect(toCallToolResult(result, undefined, new AbortController().signal)).resolves.toEqual({
      content: [{ type: 'text', text: '[unsupported content block: reasoning]' }],
    })
  })
})
