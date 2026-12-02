import { exampleRange, yearFigures } from './worked-figures'

describe('the worked figures', () => {
  it('match the brief at €600 a day, 30% running costs and 20% profit', () => {
    expect(yearFigures({ dailyRateCents: 60_000, companyCostPct: 30, profitPct: 20 })).toEqual({
      monthPayCents: 1_200_000,
      yearPayCents: 14_400_000,
      runningCostsCents: 4_320_000,
      profitCents: 4_680_000,
      chargedCents: 23_400_000,
    })
  })

  it('show what is known so far, and nothing without a daily pay', () => {
    expect(yearFigures({ dailyRateCents: 60_000, companyCostPct: null, profitPct: null })).toEqual({
      monthPayCents: 1_200_000,
      yearPayCents: 14_400_000,
      runningCostsCents: null,
      profitCents: null,
      chargedCents: null,
    })
    expect(yearFigures({ dailyRateCents: null, companyCostPct: 30, profitPct: 20 })).toBeNull()
  })

  it('gives the example range on a €4,000 job', () => {
    expect(exampleRange(10)).toEqual({ lowerCents: 360_000, upperCents: 440_000 })
    expect(exampleRange(0)).toEqual({ lowerCents: 400_000, upperCents: 400_000 })
    expect(exampleRange(25)).toEqual({ lowerCents: 300_000, upperCents: 500_000 })
  })
})
