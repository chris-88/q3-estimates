import { describe, expect, it } from 'vitest'
import {
  displayState,
  ESTIMATE_STATES,
  nextState,
  parseState,
  STATE_LABELS,
  type EstimateEvent,
  type EstimateState,
} from './index.ts'

describe('state machine', () => {
  it('follows the brief happy path', () => {
    const path: [EstimateState, EstimateEvent, EstimateState][] = [
      ['draft', 'validate', 'ready'],
      ['ready', 'publish', 'published'],
      ['published', 'reserve', 'reserved'],
      ['reserved', 'share', 'shared'],
      ['shared', 'view', 'evidenced'],
      ['evidenced', 'settle', 'settled'],
    ]
    for (const [from, event, to] of path) expect(nextState(from, event)).toBe(to)
  })

  it('expires or revokes an undelivered link', () => {
    for (const s of ['published', 'reserved', 'shared'] as const) {
      expect(nextState(s, 'expire')).toBe('expired')
      expect(nextState(s, 'revoke')).toBe('revoked')
    }
    expect(nextState('expired', 'revoke')).toBe('revoked')
  })

  it('keeps delivery evidence when a viewed link is withdrawn', () => {
    expect(nextState('evidenced', 'revoke')).toBe('evidenced')
    expect(nextState('settled', 'revoke')).toBe('settled')
    expect(nextState('evidenced', 'view')).toBe('evidenced')
  })

  it('refuses events that make no sense', () => {
    expect(nextState('draft', 'view')).toBeNull()
    expect(nextState('draft', 'settle')).toBeNull()
    expect(nextState('shared', 'settle')).toBeNull()
    expect(nextState('expired', 'view')).toBeNull()
    expect(nextState('revoked', 'view')).toBeNull()
    expect(nextState('ready', 'share')).toBeNull()
  })

  it('a revised version can be published from every state after the first', () => {
    for (const s of ESTIMATE_STATES) expect(nextState(s, 'publish')).toBe('published')
  })

  it('every state has a label', () => {
    for (const s of ESTIMATE_STATES) expect(STATE_LABELS[s]).toBeTruthy()
  })
})

describe('reading states', () => {
  it('a state from a newer release reads as unknown', () => {
    expect(parseState('disputed')).toBe('unknown')
    expect(parseState(7)).toBe('unknown')
    expect(parseState('shared')).toBe('shared')
    expect(displayState({ state: 'disputed' })).toBe('unknown')
    expect(STATE_LABELS.unknown).toBe('Updated')
  })

  it('a publishable draft shows as ready', () => {
    expect(displayState({ state: 'draft', publishable: true })).toBe('ready')
    expect(displayState({ state: 'draft', publishable: false })).toBe('draft')
  })

  it('a live link past its expiry shows as expired', () => {
    const now = new Date('2026-12-31T00:00:00Z')
    expect(displayState({ state: 'shared', linkExpiresAt: '2026-12-30T00:00:00Z', now })).toBe(
      'expired',
    )
    expect(displayState({ state: 'shared', linkExpiresAt: '2027-01-30T00:00:00Z', now })).toBe(
      'shared',
    )
    expect(displayState({ state: 'evidenced', linkExpiresAt: '2026-12-30T00:00:00Z', now })).toBe(
      'evidenced',
    )
  })
})
