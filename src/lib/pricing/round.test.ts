import { describe, expect, it } from 'vitest'
import { calculatePrice, formatEuroRange, roundRangeCents } from './index.ts'

const r = (lower: number, upper: number, central = Math.round((lower + upper) / 2)) =>
  roundRangeCents(lower, upper, central)

const priced = (centralCents: number, rangePct: number) => {
  const q = calculatePrice({ mode: 'single', single: { centralCents }, rangePct })
  if (!q.ok) throw new Error('expected a quote')
  return q.quote
}

describe('rounding the customer range', () => {
  it('rounds to €10 under €2,000 and to €50 from €2,000 up', () => {
    expect(r(123_456, 234_567)).toEqual({ lowerCents: 123_000, upperCents: 235_000 })
    // Just under €2,000 rounds on the €10 step (and here lands on €2,000); at €2,000 the €50 step.
    expect(r(199_999, 200_000)).toEqual({ lowerCents: 200_000, upperCents: 200_000 })
    expect(r(199_499, 200_001)).toEqual({ lowerCents: 199_000, upperCents: 200_000 })
    expect(r(200_000, 202_499)).toEqual({ lowerCents: 200_000, upperCents: 200_000 })
  })

  it('halves round up', () => {
    expect(r(150_500, 150_500)).toEqual({ lowerCents: 151_000, upperCents: 151_000 })
    expect(r(150_499, 150_499)).toEqual({ lowerCents: 150_000, upperCents: 150_000 })
    expect(r(302_500, 302_500)).toEqual({ lowerCents: 305_000, upperCents: 305_000 })
    expect(r(302_499, 302_499)).toEqual({ lowerCents: 300_000, upperCents: 300_000 })
  })

  it('never shows a €0 low end unless the price is 0', () => {
    expect(r(400, 600, 500)).toEqual({ lowerCents: 1_000, upperCents: 1_000 })
    expect(r(0, 2_000, 1_000)).toEqual({ lowerCents: 1_000, upperCents: 2_000 })
    expect(r(0, 0, 0)).toEqual({ lowerCents: 0, upperCents: 0 })
  })

  it('both ends may meet, and then one figure is shown', () => {
    expect([priced(123_400, 0.2).lowerCents, priced(123_400, 0.2).upperCents]).toEqual([
      123_000, 124_000,
    ])
    const tight = priced(123_000, 0.1)
    expect([tight.lowerCents, tight.upperCents]).toEqual([123_000, 123_000])
    expect(formatEuroRange(123_000, 123_000)).toBe('€1,230')
  })

  it('a 0% range is the rounded price, once', () => {
    expect(priced(371_250, 0)).toMatchObject({
      lowerCents: 370_000,
      upperCents: 370_000,
      exactLowerCents: 371_250,
      exactUpperCents: 371_250,
    })
  })

  it('reads without cents', () => {
    const q = priced(340_000, 10)
    expect(formatEuroRange(q.lowerCents, q.upperCents)).toBe('€3,050 – €3,750')
  })

  it('a €60 job reads €50 to €70 at 10%', () => {
    const q = priced(6_000, 10)
    expect([q.lowerCents, q.upperCents]).toEqual([5_000, 7_000])
  })
})
