import { describe, expect, it } from 'vitest'
import { deferredCatalog } from '../src/gateway.ts'

describe('deferred tool catalog', () => {
  it('groups names by their first two segments, then their first, then under other', () => {
    expect(deferredCatalog([
      'dv_timeline_clip_add', 'skill', 'dv_timeline_export', 'web_fetch', 'dv_proj_state', 'grep',
    ])).toBe([
      'dv_timeline_*: clip_add, export',
      'other: skill, grep',
      'web_*: fetch',
      'dv_proj_*: state',
    ].join('\n'))
  })
})
