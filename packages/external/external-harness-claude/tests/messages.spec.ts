import { describe, expect, it } from 'vitest'
import { mapSdkMessage } from '../src/messages.ts'
import type { SdkMessage } from '../src/messages.ts'

/** Build one recorded-shape SDK message fixture. */
function message(fields: Partial<SdkMessage> & { type: string }): SdkMessage {
  return fields
}

describe('mapSdkMessage system and stream messages', () => {
  it('maps an init system message to a turn-started event with the session id', () => {
    expect(mapSdkMessage(message({ type: 'system', subtype: 'init', session_id: 'sess-1' })))
      .toEqual([{ type: 'turn-started', nativeId: 'sess-1' }])
  })

  it('ignores a non-init system message and an init without a session id', () => {
    expect(mapSdkMessage(message({ type: 'system', subtype: 'status' }))).toEqual([])
    expect(mapSdkMessage(message({ type: 'system', subtype: 'init' }))).toEqual([])
  })

  it('maps text and thinking deltas from stream events', () => {
    expect(mapSdkMessage(message({
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'hi' } },
    }))).toEqual([{ type: 'text-delta', text: 'hi' }])
    expect(mapSdkMessage(message({
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'why' } },
    }))).toEqual([{ type: 'reasoning-delta', text: 'why' }])
  })

  it('ignores unknown, absent, and malformed stream deltas', () => {
    expect(mapSdkMessage(message({ type: 'stream_event', event: { type: 'message_start' } }))).toEqual([])
    expect(mapSdkMessage(message({
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{}' } },
    }))).toEqual([])
    expect(mapSdkMessage(message({ type: 'stream_event' }))).toEqual([])
    expect(mapSdkMessage(message({ type: 'stream_event', event: 'not-an-object' }))).toEqual([])
    expect(mapSdkMessage(message({ type: 'stream_event', event: { type: 'content_block_delta' } }))).toEqual([])
    expect(mapSdkMessage(message({
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'text_delta' } },
    }))).toEqual([])
    expect(mapSdkMessage(message({
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'thinking_delta' } },
    }))).toEqual([])
  })
})

describe('mapSdkMessage assistant and user messages', () => {
  it('maps assistant tool_use blocks to tool calls and skips text blocks', () => {
    expect(mapSdkMessage(message({
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: 'streamed already' },
          { type: 'tool_use', id: 'call-1', name: 'Bash', input: { command: 'ls' } },
        ],
      },
    }))).toEqual([{ type: 'tool-call', callId: 'call-1', name: 'Bash', input: { command: 'ls' } }])
  })

  it('carries the bare MCP tool name for a tool of the run\'s MCP server', () => {
    const assistant = message({
      type: 'assistant',
      message: {
        content: [
          { type: 'tool_use', id: 'call-1', name: 'mcp__claude-code__call_tool', input: { name: 'dv_proj_state' } },
          { type: 'tool_use', id: 'call-2', name: 'mcp__other__dv_proj_state', input: {} },
          { type: 'tool_use', id: 'call-3', name: 'Bash', input: {} },
        ],
      },
    })
    expect(mapSdkMessage(assistant, 'claude-code')).toEqual([
      { type: 'tool-call', callId: 'call-1', name: 'mcp__claude-code__call_tool', input: { name: 'dv_proj_state' }, mcpTool: 'call_tool' },
      { type: 'tool-call', callId: 'call-2', name: 'mcp__other__dv_proj_state', input: {} },
      { type: 'tool-call', callId: 'call-3', name: 'Bash', input: {} },
    ])
  })

  it('maps an assistant error classification to a terminal error', () => {
    expect(mapSdkMessage(message({
      type: 'assistant',
      error: 'rate_limit',
      message: { content: [{ type: 'text', text: 'ignored' }] },
    }))).toEqual([{ type: 'error', message: 'rate_limit' }])
  })

  it('ignores assistant messages without usable content and malformed blocks', () => {
    expect(mapSdkMessage(message({ type: 'assistant' }))).toEqual([])
    expect(mapSdkMessage(message({ type: 'assistant', message: 'body' }))).toEqual([])
    expect(mapSdkMessage(message({ type: 'assistant', message: { content: 'text' } }))).toEqual([])
    expect(mapSdkMessage(message({
      type: 'assistant',
      message: { content: [null, 'text', { text: 'no type' }, { type: 'tool_use' }, { type: 'tool_use', id: 'x' }] },
    }))).toEqual([])
  })

  it('maps user tool_result blocks with string, array, and structured content', () => {
    expect(mapSdkMessage(message({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'call-1', content: 'ok' }] },
    }))).toEqual([{ type: 'tool-result', callId: 'call-1', output: 'ok', isError: false }])
    expect(mapSdkMessage(message({
      type: 'user',
      message: {
        content: [{
          type: 'tool_result',
          tool_use_id: 'call-2',
          is_error: true,
          content: [{ type: 'text', text: 'first' }, { type: 'image', source: {} }],
        }],
      },
    }))).toEqual([{ type: 'tool-result', callId: 'call-2', output: 'first\n{"type":"image","source":{}}', isError: true }])
    expect(mapSdkMessage(message({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'call-3', content: { structured: true } }] },
    }))).toEqual([{ type: 'tool-result', callId: 'call-3', output: '{"structured":true}', isError: false }])
    expect(mapSdkMessage(message({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'call-4' }] },
    }))).toEqual([{ type: 'tool-result', callId: 'call-4', output: '', isError: false }])
  })

  it('renders non-serializable tool result content as empty text', () => {
    expect(mapSdkMessage(message({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'call-5', content: [undefined] }] },
    }))).toEqual([{ type: 'tool-result', callId: 'call-5', output: '', isError: false }])
    expect(mapSdkMessage(message({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'call-6', content: () => undefined }] },
    }))).toEqual([{ type: 'tool-result', callId: 'call-6', output: '', isError: false }])
  })

  it('ignores user messages without result blocks', () => {
    expect(mapSdkMessage(message({ type: 'user' }))).toEqual([])
    expect(mapSdkMessage(message({ type: 'user', message: 'plain text' }))).toEqual([])
    expect(mapSdkMessage(message({
      type: 'user',
      message: { content: [{ type: 'tool_result' }, { type: 'text', text: 'hi' }] },
    }))).toEqual([])
  })
})

describe('mapSdkMessage result messages', () => {
  it('maps a successful result to turn-completed with and without usage', () => {
    expect(mapSdkMessage(message({
      type: 'result',
      subtype: 'success',
      usage: { input_tokens: 10, output_tokens: 4 },
    }))).toEqual([{ type: 'turn-completed', usage: { inputTokens: 10, outputTokens: 4 } }])
    expect(mapSdkMessage(message({ type: 'result', subtype: 'success' }))).toEqual([{ type: 'turn-completed' }])
    expect(mapSdkMessage(message({
      type: 'result',
      subtype: 'success',
      usage: { input_tokens: 1 },
    }))).toEqual([{ type: 'turn-completed' }])
  })

  it('maps a successful result flagged as an error to a terminal error', () => {
    expect(mapSdkMessage(message({
      type: 'result',
      subtype: 'success',
      is_error: true,
      result: 'API exploded',
    }))).toEqual([{ type: 'error', message: 'API exploded' }])
    expect(mapSdkMessage(message({ type: 'result', subtype: 'success', is_error: true })))
      .toEqual([{ type: 'error', message: 'Claude Code reported an API error' }])
  })

  it('maps an error result with details and without them', () => {
    expect(mapSdkMessage(message({
      type: 'result',
      subtype: 'error_during_execution',
      errors: ['one', 'two'],
    }))).toEqual([{ type: 'error', message: 'one; two' }])
    expect(mapSdkMessage(message({ type: 'result', subtype: 'error_max_turns', errors: [] })))
      .toEqual([{ type: 'error', message: 'Claude Code ended the turn with error_max_turns' }])
    expect(mapSdkMessage(message({ type: 'result' })))
      .toEqual([{ type: 'error', message: 'Claude Code ended the turn with an error' }])
  })

  it('ignores message types outside the mapped set', () => {
    expect(mapSdkMessage(message({ type: 'status', subtype: 'compacting' }))).toEqual([])
  })
})
