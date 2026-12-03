import { describe, expect, it } from 'vitest'
import { asNumber, asRecord, asString } from '../src/narrow.ts'

describe('asRecord', () => {
  it('keeps a plain object and rejects arrays, null, and primitives', () => {
    expect(asRecord({ a: 1 })).toEqual({ a: 1 })
    expect(asRecord([1, 2])).toBeUndefined()
    expect(asRecord(null)).toBeUndefined()
    expect(asRecord('text')).toBeUndefined()
    expect(asRecord(3)).toBeUndefined()
  })
})

describe('asString', () => {
  it('keeps strings and rejects every other type', () => {
    expect(asString('value')).toBe('value')
    expect(asString(3)).toBeUndefined()
    expect(asString(undefined)).toBeUndefined()
  })
})

describe('asNumber', () => {
  it('keeps numbers and rejects every other type', () => {
    expect(asNumber(3)).toBe(3)
    expect(asNumber('3')).toBeUndefined()
    expect(asNumber(null)).toBeUndefined()
  })
})
