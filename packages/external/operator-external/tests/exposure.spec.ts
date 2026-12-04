import { describe, expect, it } from 'vitest'
import { loggedToolCall } from '../src/exposure.ts'

describe('logged harness tool call', () => {
  it('keeps the harness name and input for a call outside the grant', () => {
    expect(loggedToolCall({ name: 'Bash', input: { command: 'ls' } })).toEqual({ name: 'Bash', input: { command: 'ls' } })
  })

  it('records a call_tool input without a string name as the gateway call itself', () => {
    for (const input of [null, 'dv_x', { name: 3 }, { arguments: {} }]) {
      expect(loggedToolCall({ name: 'dv_call_tool', mcpTool: 'call_tool', input })).toEqual({ name: 'call_tool', input })
    }
  })

  it('records explicit undefined call_tool arguments as an empty object', () => {
    expect(loggedToolCall({ name: 'call_tool', mcpTool: 'call_tool', input: { name: 'dv_proj_state', arguments: undefined } }))
      .toEqual({ name: 'dv_proj_state', input: {} })
  })
})
