import { describe, expect, it } from 'vitest'
import { creditRing, ringLabel } from '@/lib/credit-ring'

const base = { freeDraftLimit: 3, freeDraftsRemaining: 0, estimatesCovered: 0, lastTopUp: null }

describe('the credit ring (round 19)', () => {
  it('is full at the free estimates before any top-up', () => {
    expect(creditRing({ ...base, freeDraftsRemaining: 3 })).toEqual({
      left: 3,
      fraction: 1,
      tone: 'green',
    })
  })

  it('measures against the level straight after the last top-up', () => {
    const top = { at: '2026-12-01T10:00:00Z', estimatesCoveredAfter: 20 }
    expect(creditRing({ ...base, estimatesCovered: 11, lastTopUp: top })).toMatchObject({
      fraction: 0.55,
      tone: 'green',
    })
    expect(creditRing({ ...base, estimatesCovered: 10, lastTopUp: top })).toMatchObject({
      fraction: 0.5,
      tone: 'amber',
    })
    // Red wins over amber at 2 or fewer.
    expect(creditRing({ ...base, estimatesCovered: 2, lastTopUp: top })?.tone).toBe('red')
    expect(creditRing({ ...base, estimatesCovered: 0, lastTopUp: top })).toEqual({
      left: 0,
      fraction: 0,
      tone: 'red',
    })
    // Free ones count too: the same count as "enough for" plus the free left.
    expect(
      creditRing({ ...base, freeDraftsRemaining: 1, estimatesCovered: 9, lastTopUp: top })?.left,
    ).toBe(10)
  })

  it('is simply full above the last top-up level (a bonus, a second top-up)', () => {
    const top = { at: '2026-12-01T10:00:00Z', estimatesCoveredAfter: 20 }
    expect(creditRing({ ...base, estimatesCovered: 30, lastTopUp: top })?.fraction).toBe(1)
  })

  it('shows nothing without a count, and reads its name', () => {
    expect(creditRing({ ...base, estimatesCovered: null })).toBeNull()
    expect(creditRing({ freeDraftsRemaining: 3 })).toBeNull()
    expect(ringLabel(18)).toBe('18 estimates left. Credit')
    expect(ringLabel(1)).toBe('1 estimate left. Credit')
  })
})
