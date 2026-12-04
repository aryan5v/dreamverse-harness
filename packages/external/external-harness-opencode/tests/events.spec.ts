import { describe, expect, it } from 'vitest'
import { OpencodeEventMapper } from '../src/events.ts'

/** Build one accumulated text part event. */
function textPart(options: {
  id?: string
  messageID?: string
  text?: string
  synthetic?: boolean
  ignored?: boolean
  kind?: 'text' | 'reasoning'
} = {}): unknown {
  return {
    type: 'message.part.updated',
    properties: {
      sessionID: 'ses_1',
      part: {
        id: options.id ?? 'part_1',
        messageID: options.messageID ?? 'msg_1',
        type: options.kind ?? 'text',
        text: options.text ?? 'hello',
        ...options.synthetic === true ? { synthetic: true } : {},
        ...options.ignored === true ? { ignored: true } : {},
      },
    },
  }
}

/** Build one tool part event. */
function toolPart(status: string, state: Record<string, unknown> = {}, tool = 'bash'): unknown {
  return {
    type: 'message.part.updated',
    properties: {
      sessionID: 'ses_1',
      part: {
        id: 'tool_part',
        messageID: 'msg_1',
        type: 'tool',
        callID: 'call_1',
        tool,
        state: { status, ...state },
      },
    },
  }
}

/** Build one assistant message event with token usage. */
function assistantMessage(id: string, input: number, output: number): unknown {
  return { type: 'message.updated', properties: { sessionID: 'ses_1', info: { id, role: 'assistant', tokens: { input, output } } } }
}

describe('OpencodeEventMapper shape handling', () => {
  it('ignores non-objects and unknown event types', () => {
    const mapper = new OpencodeEventMapper()
    expect(mapper.map(null)).toEqual([])
    expect(mapper.map('nope')).toEqual([])
    expect(mapper.map({ type: 'server.connected', properties: {} })).toEqual([])
    expect(mapper.map({ type: 'message.part.updated' })).toEqual([])
    expect(mapper.map({ type: 'message.part.updated', properties: { part: 'not-a-record' } })).toEqual([])
  })

  it('ignores an unrecognized part type', () => {
    const mapper = new OpencodeEventMapper()
    expect(mapper.map({ type: 'message.part.updated', properties: { part: { type: 'step-start' } } })).toEqual([])
  })
})

describe('text and reasoning mapping', () => {
  it('emits only the increment each accumulated snapshot adds', () => {
    const mapper = new OpencodeEventMapper()
    expect(mapper.map(textPart({ text: 'Hello' }))).toEqual([{ type: 'text-delta', text: 'Hello' }])
    expect(mapper.map(textPart({ text: 'Hello world' }))).toEqual([{ type: 'text-delta', text: ' world' }])
    expect(mapper.map(textPart({ text: 'Hello world' }))).toEqual([])
  })

  it('tracks text and reasoning parts independently', () => {
    const mapper = new OpencodeEventMapper()
    expect(mapper.map(textPart({ id: 'r1', kind: 'reasoning', text: 'why' })))
      .toEqual([{ type: 'reasoning-delta', text: 'why' }])
    expect(mapper.map(textPart({ id: 't1', kind: 'text', text: 'answer' })))
      .toEqual([{ type: 'text-delta', text: 'answer' }])
  })

  it('skips synthetic and ignored user text', () => {
    const mapper = new OpencodeEventMapper()
    expect(mapper.map(textPart({ synthetic: true }))).toEqual([])
    expect(mapper.map(textPart({ ignored: true }))).toEqual([])
    expect(mapper.map({ type: 'message.updated', properties: { sessionID: 'ses_1', info: { id: 'msg_1', role: 'user' } } })).toEqual([])
    expect(mapper.map(textPart())).toEqual([])
  })

  it('skips malformed text parts', () => {
    const mapper = new OpencodeEventMapper()
    expect(mapper.map({ type: 'message.part.updated', properties: { part: { type: 'text', text: 'no id' } } })).toEqual([])
    expect(mapper.map({ type: 'message.part.updated', properties: { part: { id: 'p', type: 'text' } } })).toEqual([])
  })

  it('emits a delta increment and defaults an unknown part kind to visible text', () => {
    const mapper = new OpencodeEventMapper()
    expect(mapper.map({ type: 'message.part.delta', properties: { sessionID: 'ses_1', partID: 'p1', field: 'text', delta: 'Hi' } }))
      .toEqual([{ type: 'text-delta', text: 'Hi' }])
  })

  it('uses the tracked kind for a reasoning delta and ignores empty or malformed deltas', () => {
    const mapper = new OpencodeEventMapper()
    mapper.map(textPart({ id: 'r1', kind: 'reasoning', text: 'seed' }))
    expect(mapper.map({ type: 'message.part.delta', properties: { partID: 'r1', field: 'text', delta: 'more' } }))
      .toEqual([{ type: 'reasoning-delta', text: 'more' }])
    expect(mapper.map({ type: 'message.part.delta', properties: { partID: 'r1', field: 'text', delta: '' } })).toEqual([])
    expect(mapper.map({ type: 'message.part.delta', properties: { partID: 'r1', field: 'text' } })).toEqual([])
    expect(mapper.map({ type: 'message.part.delta', properties: { field: 'text', delta: 'x' } })).toEqual([])
    expect(mapper.map({ type: 'message.part.delta', properties: { partID: 'r1', field: 'other', delta: 'x' } })).toEqual([])
  })
})

describe('tool mapping', () => {
  it('opens a call when input exists and settles it once', () => {
    const mapper = new OpencodeEventMapper()
    expect(mapper.map(toolPart('running', { input: { command: 'ls' } })))
      .toEqual([{ type: 'tool-call', callId: 'call_1', name: 'bash', input: { command: 'ls' } }])
    expect(mapper.map(toolPart('running', { input: { command: 'ls' } }))).toEqual([])
    expect(mapper.map(toolPart('completed', { output: 'ok' })))
      .toEqual([{ type: 'tool-result', callId: 'call_1', output: 'ok', isError: false }])
    expect(mapper.map(toolPart('completed', { output: 'ok' }))).toEqual([])
  })

  it('emits both events for a call that completes without a running state', () => {
    const mapper = new OpencodeEventMapper()
    expect(mapper.map(toolPart('completed', { output: 'done' }))).toEqual([
      { type: 'tool-call', callId: 'call_1', name: 'bash', input: {} },
      { type: 'tool-result', callId: 'call_1', output: 'done', isError: false },
    ])
  })

  it('reports a failed call with its error text and tolerates missing text', () => {
    const mapper = new OpencodeEventMapper()
    expect(mapper.map(toolPart('error', { error: 'boom' }))).toEqual([
      { type: 'tool-call', callId: 'call_1', name: 'bash', input: {} },
      { type: 'tool-result', callId: 'call_1', output: 'boom', isError: true },
    ])
    const empty = new OpencodeEventMapper()
    expect(empty.map(toolPart('completed'))).toEqual([
      { type: 'tool-call', callId: 'call_1', name: 'bash', input: {} },
      { type: 'tool-result', callId: 'call_1', output: '', isError: false },
    ])
    const noText = new OpencodeEventMapper()
    expect(noText.map(toolPart('error'))).toEqual([
      { type: 'tool-call', callId: 'call_1', name: 'bash', input: {} },
      { type: 'tool-result', callId: 'call_1', output: '', isError: true },
    ])
  })

  it('does not open a pending call and ignores malformed tool parts', () => {
    const mapper = new OpencodeEventMapper()
    expect(mapper.map(toolPart('pending', { input: {} }))).toEqual([])
    expect(mapper.map({ type: 'message.part.updated', properties: { part: { type: 'tool', tool: 'bash', state: { status: 'running' } } } })).toEqual([])
    expect(mapper.map({ type: 'message.part.updated', properties: { part: { type: 'tool', callID: 'c', state: { status: 'running' } } } })).toEqual([])
    expect(mapper.map({ type: 'message.part.updated', properties: { part: { type: 'tool', callID: 'c', tool: 'bash' } } })).toEqual([])
  })
})

describe('usage and terminal mapping', () => {
  it('completes without usage when no assistant message reported tokens', () => {
    const mapper = new OpencodeEventMapper()
    expect(mapper.map({ type: 'session.idle', properties: { sessionID: 'ses_1' } })).toEqual([{ type: 'turn-completed' }])
  })

  it('sums the latest tokens of every assistant message', () => {
    const mapper = new OpencodeEventMapper()
    mapper.map(assistantMessage('a1', 10, 20))
    mapper.map(assistantMessage('a1', 12, 25))
    mapper.map(assistantMessage('a2', 3, 4))
    expect(mapper.map({ type: 'session.idle', properties: { sessionID: 'ses_1' } }))
      .toEqual([{ type: 'turn-completed', usage: { inputTokens: 15, outputTokens: 29 } }])
  })

  it('ignores messages without an id, role, or complete tokens', () => {
    const mapper = new OpencodeEventMapper()
    expect(mapper.map({ type: 'message.updated', properties: {} })).toEqual([])
    expect(mapper.map({ type: 'message.updated', properties: { info: {} } })).toEqual([])
    expect(mapper.map({ type: 'message.updated', properties: { info: { id: 'a1', role: 'assistant' } } })).toEqual([])
    expect(mapper.map({ type: 'message.updated', properties: { info: { id: 'a1', role: 'assistant', tokens: { input: 1 } } } })).toEqual([])
    expect(mapper.map({ type: 'session.idle', properties: {} })).toEqual([{ type: 'turn-completed' }])
  })

  it('renders an error name with its detail, or the bare name', () => {
    const mapper = new OpencodeEventMapper()
    expect(mapper.map({ type: 'session.error', properties: { error: { name: 'ProviderAuthError', data: { message: 'bad key' } } } }))
      .toEqual([{ type: 'error', message: 'ProviderAuthError: bad key' }])
    expect(mapper.map({ type: 'session.error', properties: { error: { name: 'Aborted', message: 'stopped' } } }))
      .toEqual([{ type: 'error', message: 'Aborted: stopped' }])
    expect(mapper.map({ type: 'session.error', properties: { error: { data: { message: 'anonymous' } } } }))
      .toEqual([{ type: 'error', message: 'OpenCodeError: anonymous' }])
    expect(mapper.map({ type: 'session.error', properties: {} }))
      .toEqual([{ type: 'error', message: 'OpenCodeError' }])
  })
})

describe('OpencodeEventMapper MCP grant tools', () => {
  it('carries the bare tool name of a call under the sanitized grant server prefix', () => {
    const mapper = new OpencodeEventMapper('dream.verse')
    expect(mapper.map(toolPart('running', { input: { name: 'dv_proj_state' } }, 'dream_verse_call_tool'))).toEqual([{
      type: 'tool-call', callId: 'call_1', name: 'dream_verse_call_tool', input: { name: 'dv_proj_state' }, mcpTool: 'call_tool',
    }])
    expect(new OpencodeEventMapper('dream.verse').map(toolPart('running', {}, 'bash')))
      .toEqual([{ type: 'tool-call', callId: 'call_1', name: 'bash', input: {} }])
  })
})
