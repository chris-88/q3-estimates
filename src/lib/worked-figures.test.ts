import { calculatePrice } from '@/lib/pricing'
import { clampPlan, exampleRange, yearFigures, yearPayCents } from './worked-figures'

describe('the year worked out', () => {
  it('matches the brief at €600 a day, 20 days, no time off, 30% and 20%', () => {
    expect(yearFigures({ dailyRateCents: 60_000, companyCostPct: 30, profitPct: 20 })).toEqual({
      plan: { daysPerMonth: 20, weeksOff: 0 },
      yearPayCents: 14_400_000,
      timeOffCents: 0,
      runningCostsCents: 4_320_000,
      profitCents: 4_680_000,
      chargedCents: 23_400_000,
    })
  })

  it('works the days in whole cents: daily × days × 12 × (52 − weeks off) / 52, half-up', () => {
    // 600 × 18 × 12 × 48 / 52 = 119,630.769… → €119,630.77
    expect(yearPayCents(60_000, { daysPerMonth: 18, weeksOff: 4 })).toBe(11_963_077)
    expect(yearPayCents(60_000, { daysPerMonth: 18, weeksOff: 0 })).toBe(12_960_000)
    // A whole year off but one week: €1 × 1 day × 12 × 1 / 52 = 23.0769… cents → 23
    expect(yearPayCents(100, { daysPerMonth: 1, weeksOff: 51 })).toBe(23)
  })

  it('takes running costs and profit from that pay, by the same formula as an estimate', () => {
    const figures = yearFigures({
      dailyRateCents: 60_000,
      companyCostPct: 30,
      profitPct: 20,
      plan: { daysPerMonth: 18, weeksOff: 4 },
    })
    expect(figures).toMatchObject({
      yearPayCents: 11_963_077,
      timeOffCents: 12_960_000 - 11_963_077,
      runningCostsCents: 3_588_923, // 30% of 11,963,077 = 3,588,923.1 → half-up
    })
    // Charged = (pay + running costs) / 0.8; profit = charged − cost.
    expect(figures?.chargedCents).toBe(19_440_000)
    expect(figures?.profitCents).toBe(19_440_000 - 11_963_077 - 3_588_923)
  })

  it('keeps the plan within its bounds and shows nothing without a daily pay', () => {
    expect(clampPlan({ daysPerMonth: 40, weeksOff: -2 })).toEqual({ daysPerMonth: 31, weeksOff: 0 })
    expect(clampPlan({ daysPerMonth: 0, weeksOff: 60 })).toEqual({ daysPerMonth: 1, weeksOff: 51 })
    expect(clampPlan({ daysPerMonth: Number.NaN, weeksOff: 2.6 })).toEqual({
      daysPerMonth: 20,
      weeksOff: 3,
    })
    expect(yearFigures({ dailyRateCents: null, companyCostPct: 30, profitPct: 20 })).toBeNull()
  })

  it('gives the example range on a €4,000 job', () => {
    expect(exampleRange(10)).toEqual({ lowerCents: 360_000, upperCents: 440_000, vatAdded: false })
    expect(exampleRange(25)).toEqual({ lowerCents: 300_000, upperCents: 500_000, vatAdded: false })
    // "Plus VAT" and "No VAT" add nothing.
    expect(exampleRange(10, { mode: 'plus', ratePct: 23 })).toMatchObject({ vatAdded: false })
    expect(exampleRange(10, { mode: 'none', ratePct: null })).toMatchObject({ vatAdded: false })
  })

  it('adds VAT to the example for "VAT included", at the default or the typed rate', () => {
    // €4,000 before VAT plus 13.5% is €4,540, read through the same range as any price.
    const at = (centralCents: number) => {
      const r = calculatePrice({ mode: 'single', single: { centralCents }, rangePct: 10 })
      if (!r.ok) throw new Error('price')
      return { lowerCents: r.quote.lowerCents, upperCents: r.quote.upperCents, vatAdded: true }
    }
    expect(exampleRange(10, { mode: 'included', ratePct: null })).toEqual(at(454_000))
    expect(exampleRange(10, { mode: 'included', ratePct: 23 })).toEqual(at(492_000))
  })
})
