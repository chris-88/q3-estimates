import { describe, expect, it } from 'vitest'
import {
  depositFor,
  OPTION_RULE_VERSION,
  optionPrices,
  PAYMENT_PLAN_VERSION,
  paymentPlan,
} from './index.ts'

const cents = (basic: number) => optionPrices(basic).map((o) => o.cents)

describe('three options from the basic', () => {
  it('the brief example: 4,213.69 -> 4,424.37 and 4,635.06; rounded 4,200 / 4,400 / 4,650', () => {
    const [basic, middle, top] = optionPrices(421_369)
    // 4,213.69 x 1.05 = 4,424.3745 -> 4,424.37; x 1.10 = 4,635.059 -> 4,635.06
    expect([basic!.exactCents, middle!.exactCents, top!.exactCents]).toEqual([
      421_369, 442_437, 463_506,
    ])
    // From €2,000 to the nearest €50: 4,200 / 4,400 (4,424.37 is nearer 4,400 than 4,450) / 4,650
    expect([basic!.cents, middle!.cents, top!.cents]).toEqual([420_000, 440_000, 465_000])
    expect(OPTION_RULE_VERSION).toBe('basic-plus5-plus10-euro-under-1000-rising-v2')
    // The real uplift: €200 on €4,200 is 4.8%; €450 is 10.7%
    expect(optionPrices(421_369).map((o) => [o.stepCents, o.actualPct])).toEqual([
      [0, 0],
      [20_000, 4.8],
      [45_000, 10.7],
    ])
  })

  it('a round €4,000: 4,000 / 4,200 / 4,400', () => {
    expect(cents(400_000)).toEqual([400_000, 420_000, 440_000])
  })

  it('under €2,000 rounds to €10: 1,234.00 -> 1,230 / 1,300 (1,295.70) / 1,360 (1,357.40)', () => {
    expect(optionPrices(123_400).map((o) => o.exactCents)).toEqual([123_400, 129_570, 135_740])
    expect(cents(123_400)).toEqual([123_000, 130_000, 136_000])
  })

  it('crossing €2,000: 1,950 -> 1,950 / 2,050 (2,047.50) / 2,150 (2,145)', () => {
    expect(cents(195_000)).toEqual([195_000, 205_000, 214_500 + 500])
  })

  it('under €1,000 every option rounds to the nearest €1, so +5% and +10% hold', () => {
    // €100: 100 / 105 / 110
    expect(cents(10_000)).toEqual([10_000, 10_500, 11_000])
    expect(optionPrices(10_000).map((o) => [o.stepCents, o.actualPct])).toEqual([
      [0, 0],
      [500, 5],
      [1_000, 10],
    ])
    // €150: 150 / 157.50 -> 158 (half up) / 165; the real uplift +5.3% and +10%
    expect(cents(15_000)).toEqual([15_000, 15_800, 16_500])
    expect(optionPrices(15_000).map((o) => o.actualPct)).toEqual([0, 5.3, 10])
    // €999: 999 / 1,048.95 -> 1,049 / 1,098.90 -> 1,099 (the band follows the basic)
    expect(cents(99_900)).toEqual([99_900, 104_900, 109_900])
    // €1,000: the €10 rule from here: 1,000 / 1,050 / 1,100
    expect(cents(100_000)).toEqual([100_000, 105_000, 110_000])
  })

  it('tiny prices still rise: €3 gives 3 / 4 / 5; 40c gives the €1 floor, then 2 and 3', () => {
    // 3.00 / 3.15 -> 3 -> raised to 4 / 3.30 -> 3 -> raised to 5
    expect(cents(300)).toEqual([300, 400, 500])
    expect(cents(40)).toEqual([100, 200, 300])
  })

  it('always strictly rising, across a sweep of prices', () => {
    for (let basic = 1; basic < 2_000_000; basic += 9_973) {
      const [a, b, c] = cents(basic)
      expect(a! < b! && b! < c!).toBe(true)
    }
  })

  it('refuses a price that is not whole cents', () => {
    expect(() => optionPrices(0)).toThrow()
    expect(() => optionPrices(10.5)).toThrow()
  })

  it('round 15c: the deposit is 10% of the rounded price, to the cent, half-up', () => {
    expect(depositFor(440_000)).toEqual({ pct: 10, cents: 44_000 })
    expect(depositFor(465_000)).toEqual({ pct: 10, cents: 46_500 })
    expect(depositFor(1_005)).toEqual({ pct: 10, cents: 101 })
    expect(depositFor(1_004)).toEqual({ pct: 10, cents: 100 })
    // A €105 option states €10.50
    expect(depositFor(10_500)).toEqual({ pct: 10, cents: 1_050 })
  })

  it('round 16: the deposit follows the rule: a percentage of the rounded price, or materials', () => {
    // €9,500 at 25%: €2,375.00
    expect(depositFor(950_000, { mode: 'percent', pct: 25 })).toEqual({ pct: 25, cents: 237_500 })
    // 0%: no deposit, stated as zero
    expect(depositFor(950_000, { mode: 'percent', pct: 0 })).toEqual({ pct: 0, cents: 0 })
    // 100%: the whole price
    expect(depositFor(10_500, { mode: 'percent', pct: 100 })).toEqual({ pct: 100, cents: 10_500 })
    // Materials €1,200 on any option, no percentage
    expect(depositFor(1_045_000, { mode: 'materials' }, 120_000)).toEqual({
      pct: null,
      cents: 120_000,
    })
    // Never more than the option's price
    expect(depositFor(10_500, { mode: 'materials' }, 120_000)).toEqual({ pct: null, cents: 10_500 })
    // Refused: steps of 5 only, 0 to 100, and materials need a figure above zero
    expect(() => depositFor(950_000, { mode: 'percent', pct: 12 })).toThrow()
    expect(() => depositFor(950_000, { mode: 'percent', pct: 105 })).toThrow()
    expect(() => depositFor(950_000, { mode: 'materials' }, null)).toThrow()
    expect(() => depositFor(950_000, { mode: 'materials' }, 0)).toThrow()
    // No rule: 10% (every version sent before)
    expect(depositFor(950_000)).toEqual({ pct: 10, cents: 95_000 })
  })

  it('round 17: the payment plan, hand-worked', () => {
    const lines = (price: number, deposit: number, weeks: number | null) =>
      paymentPlan(price, deposit, weeks).lines.map((l) => [l.key, l.cents])
    // €10,000 at 10% over 6 weeks: 1,000 / (10,000 - 1,000 - 500) / 2 = 4,250 / 4,750
    expect(lines(1_000_000, 100_000, 6)).toEqual([
      ['deposit', 100_000],
      ['halfway', 425_000],
      ['completion', 475_000],
    ])
    expect(paymentPlan(1_000_000, 100_000, 6).version).toBe(PAYMENT_PLAN_VERSION)
    // The same at 3 weeks, at exactly 4, and with no length: deposit and balance
    for (const weeks of [3, 4, null])
      expect(lines(1_000_000, 100_000, weeks)).toEqual([
        ['deposit', 100_000],
        ['balance', 900_000],
      ])
    // 4.5 weeks counts as over 4
    expect(lines(1_000_000, 100_000, 4.5).map((l) => l[0])).toEqual([
      'deposit',
      'halfway',
      'completion',
    ])
    // €4,650 with €1,200 materials at 6 weeks: (4,650 - 1,200 - 232.50) / 2 = 1,608.75; 1,841.25
    expect(lines(465_000, 120_000, 6)).toEqual([
      ['deposit', 120_000],
      ['halfway', 160_875],
      ['completion', 184_125],
    ])
    // 0% at 6 weeks: no deposit line; (10,000 - 500) / 2 = 4,750; 5,250
    expect(lines(1_000_000, 0, 6)).toEqual([
      ['halfway', 475_000],
      ['completion', 525_000],
    ])
    // Awkward cents: €4,650 with €1,234.57 materials: 3,182.93 / 2 = 1,591.465 -> 1,591.47; 1,823.96
    expect(lines(465_000, 123_457, 6)).toEqual([
      ['deposit', 123_457],
      ['halfway', 159_147],
      ['completion', 182_396],
    ])
    // A deposit of 95% or more leaves nothing for a halfway payment: deposit and balance
    expect(lines(1_000_000, 950_000, 6)).toEqual([
      ['deposit', 950_000],
      ['balance', 50_000],
    ])
    // 100% deposit: one line
    expect(lines(1_000_000, 1_000_000, 6)).toEqual([['deposit', 1_000_000]])
    // Always adds up
    for (const [p, d, w] of [
      [465_000, 123_457, 6],
      [10_500, 2_625, 9],
      [99_900, 0, 5],
    ] as const)
      expect(paymentPlan(p, d, w).lines.reduce((n, l) => n + l.cents, 0)).toBe(p)
  })
})
