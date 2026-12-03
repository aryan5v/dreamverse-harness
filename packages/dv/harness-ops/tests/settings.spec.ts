/** The redacted settings projection behind the config tools. */
import { describe, expect, it } from 'vitest'
import { configView, descriptorOf, type SettingsSeam } from '../src/settings.ts'

/** A minimal settings seam with two descriptors. */
function settings(): SettingsSeam {
  return {
    describe: () => [
      { ns: 'llm-pi-ai', value: { providers: {} }, schema: { type: 'object' }, revision: 4, autoGenerate: false, secrets: [{ path: ['providers', 'anthropic', 'apiKey'], set: true }] },
      { ns: 'dv-reactor', value: {}, schema: {}, revision: 0, autoGenerate: true },
    ],
    mutate: () => Promise.resolve(),
  }
}

describe('configView', () => {
  it('projects the descriptor and copies its secret addresses', () => {
    expect(configView(settings().describe()[0]!)).toEqual({
      plugin: 'llm-pi-ai',
      revision: 4,
      value: { providers: {} },
      schema: { type: 'object' },
      autoGenerate: false,
      secrets: [{ path: ['providers', 'anthropic', 'apiKey'], set: true }],
    })
  })

  it('reports no secrets when the descriptor declares none', () => {
    expect(configView(settings().describe()[1]!).secrets).toEqual([])
  })
})

describe('descriptorOf', () => {
  it('finds a descriptor by namespace', () => {
    expect(descriptorOf(settings(), 'dv-reactor')?.revision).toBe(0)
  })

  it('returns undefined for a namespace that is not configurable', () => {
    expect(descriptorOf(settings(), 'missing')).toBeUndefined()
  })
})
