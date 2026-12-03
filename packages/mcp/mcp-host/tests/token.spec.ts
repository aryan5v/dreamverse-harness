import { describe, expect, it } from 'vitest'
import { hashToken, mintToken, parseBearerAuthorization } from '../src/token.ts'

describe('bearer tokens', () => {
  it('mints distinct opaque tokens with full entropy', () => {
    const first = mintToken()
    const second = mintToken()
    expect(first).not.toBe(second)
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })

  it('hashes a token to a stable lowercase hex digest', () => {
    const digest = hashToken('token')
    expect(digest).toMatch(/^[0-9a-f]{64}$/)
    expect(hashToken('token')).toBe(digest)
    expect(hashToken('other')).not.toBe(digest)
  })

  it('parses only a non-empty Bearer credential', () => {
    expect(parseBearerAuthorization('Bearer abc123')).toBe('abc123')
    expect(parseBearerAuthorization('bearer abc123')).toBe('abc123')
    expect(parseBearerAuthorization('Bearer\tabc123')).toBe('abc123')
    expect(parseBearerAuthorization('Basic abc123')).toBeUndefined()
    expect(parseBearerAuthorization('Bearer')).toBeUndefined()
    expect(parseBearerAuthorization('Bearer ')).toBeUndefined()
    expect(parseBearerAuthorization('abc123')).toBeUndefined()
    expect(parseBearerAuthorization(undefined)).toBeUndefined()
    expect(parseBearerAuthorization(null)).toBeUndefined()
  })
})
