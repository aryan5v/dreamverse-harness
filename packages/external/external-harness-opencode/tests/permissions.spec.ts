import { describe, expect, it } from 'vitest'
import { permissionRuleset } from '../src/permissions.ts'

describe('permissionRuleset', () => {
  it('asks for everything except read-only categories in supervised mode', () => {
    const rules = permissionRuleset('supervised')
    expect(rules[0]).toEqual({ permission: '*', pattern: '*', action: 'ask' })
    expect(rules).toContainEqual({ permission: 'read', pattern: '*', action: 'allow' })
    expect(rules).toContainEqual({ permission: 'lsp', pattern: '*', action: 'allow' })
    expect(rules.some(rule => rule.action === 'allow' && rule.permission === 'edit')).toBe(false)
  })

  it('allows edits but still asks for everything else in auto-edit mode', () => {
    const rules = permissionRuleset('auto-edit')
    expect(rules[0]).toEqual({ permission: '*', pattern: '*', action: 'ask' })
    const editIndex = rules.findIndex(rule => rule.permission === 'edit' && rule.action === 'allow')
    const broadIndex = rules.findIndex(rule => rule.permission === '*' && rule.action === 'ask')
    expect(editIndex).toBeGreaterThan(broadIndex)
  })

  it('allows everything in auto and full mode', () => {
    expect(permissionRuleset('auto')).toEqual([{ permission: '*', pattern: '*', action: 'allow' }])
    expect(permissionRuleset('full')).toEqual([{ permission: '*', pattern: '*', action: 'allow' }])
  })
})
