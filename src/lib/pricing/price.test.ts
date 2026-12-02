import { describe, expect, it } from 'vitest'
import {
  calculatePrice,
  FORMULA_VERSION,
  MAX_CENTS,
  RANGE_PRESETS,
  type DetailedInput,
  type PriceInput,
  type PriceQuote,
} from './index.ts'

// The brief's worked example: M €1,200; 5 days x €300; overhead 10%; margin 20%; range 10%.
const example: DetailedInput = {
  materialsCents: 120_000,
  labour: { kind: 'days', days: 5, dailyRateCents: 30_000 },
  companyCostPct: 10,
  profitPct: 20,
}

function quote(input: PriceInput): PriceQuote {
  const result = calculatePrice(input)
  if (!result.ok) throw new Error(`expected a quote, got ${JSON.stringify(result.errors)}`)
  return result.quote
}

function errorsOf(input: PriceInput) {
  const result = calculatePrice(input)
  if (result.ok) throw new Error('expected errors')
  return result.errors
}

describe('the brief example table', () => {
  const q = quote({ mode: 'detailed', detailed: example, rangePct: 10 })

  it('direct cost is €2,700', () => {
    expect(q.breakdown?.directCents).toBe(270_000)
  })

  it('overhead is €270, C is €2,970 and S is €3,712.50', () => {
    expect(q.breakdown?.companyCostCents).toBe(27_000)
    expect(q.breakdown?.costCents).toBe(297_000)
    expect(q.centralCents).toBe(371_250)
    expect(q.breakdown?.profitCents).toBe(74_250)
  })

  it('±10% pre-tax is €3,341.25 to €4,083.75, shown to the customer as €3,350 to €4,100', () => {
    expect(q.exactLowerCents).toBe(334_125)
    expect(q.exactUpperCents).toBe(408_375)
    expect([q.lowerCents, q.upperCents]).toEqual([335_000, 410_000])
    expect(q.roundingVersion).toBe('nearest-10-under-2000-else-50-v1')
  })

  it('single €4,000 at ±15% is €3,400 to €4,600 with no extra margin', () => {
    const s = quote({ mode: 'single', single: { centralCents: 400_000 }, rangePct: 15 })
    expect(s.centralCents).toBe(400_000)
    expect(s.lowerCents).toBe(340_000)
    expect(s.upperCents).toBe(460_000)
    expect(s.breakdown).toBeNull()
  })

  it('returns the formula version and an input snapshot', () => {
    expect(q.formulaVersion).toBe(FORMULA_VERSION)
    expect(q.formulaVersion).toBe('margin-v1')
    expect(q.mode).toBe('detailed')
    expect(q.input).toEqual({
      mode: 'detailed',
      detailed: { ...example, otherCostsCents: [] },
      rangePct: 10,
    })
  })

  it('the snapshot is a copy, not the caller object', () => {
    const others = [500]
    const q2 = quote({
      mode: 'detailed',
      detailed: { ...example, otherCostsCents: others },
      rangePct: 10,
    })
    others.push(1)
    expect(q2.input.mode === 'detailed' && q2.input.detailed.otherCostsCents).toEqual([500])
  })
})

describe('detailed mode', () => {
  it('accepts labour as a total instead of days x rate', () => {
    const q = quote({
      mode: 'detailed',
      detailed: { ...example, labour: { kind: 'total', totalCents: 150_000 } },
      rangePct: 10,
    })
    expect(q.centralCents).toBe(371_250)
    expect(q.input.mode === 'detailed' && q.input.detailed.labour).toEqual({
      kind: 'total',
      totalCents: 150_000,
    })
  })

  it('adds separately confirmed cost items to the direct cost', () => {
    const q = quote({
      mode: 'detailed',
      detailed: { ...example, otherCostsCents: [10_000, 5_050] },
      rangePct: 0,
    })
    expect(q.breakdown?.otherCents).toBe(15_050)
    expect(q.breakdown?.directCents).toBe(285_050)
  })

  it('allows fractional days and percentages to two places', () => {
    const q = quote({
      mode: 'detailed',
      detailed: {
        materialsCents: 0,
        labour: { kind: 'days', days: 2.5, dailyRateCents: 25_000 },
        companyCostPct: 12.5,
        profitPct: 0,
      },
      rangePct: 0,
    })
    expect(q.breakdown?.labourCents).toBe(62_500)
    expect(q.centralCents).toBe(70_313) // 70,312.5 rounds half-up
    expect(q.exactLowerCents).toBe(70_313)
  })

  it('zero profit and zero overhead give the direct cost', () => {
    const q = quote({
      mode: 'detailed',
      detailed: { ...example, companyCostPct: 0, profitPct: 0 },
      rangePct: 0,
    })
    expect(q.centralCents).toBe(270_000)
  })
})

describe('rounding', () => {
  it('rounds the final figure half-up, not intermediates', () => {
    // B = 1 cent; H = 0.5c; C = 1.5c; S = 1.5 / 0.7 = 2.142857c -> 2c.
    // Rounding C first (to 2c) would give S = 2.857c -> 3c.
    const q = quote({
      mode: 'detailed',
      detailed: {
        materialsCents: 1,
        labour: { kind: 'total', totalCents: 0 },
        companyCostPct: 50,
        profitPct: 30,
      },
      rangePct: 0,
    })
    expect(q.breakdown?.costCents).toBe(2) // 1.5 -> 2 for display
    expect(q.centralCents).toBe(2)
  })

  it('computes the range from the exact central price', () => {
    const q = quote({
      mode: 'detailed',
      detailed: {
        materialsCents: 1_000,
        labour: { kind: 'total', totalCents: 0 },
        companyCostPct: 0,
        profitPct: 3,
      },
      rangePct: 15,
    })
    // S = 1000 / 0.97 = 1030.9278c -> 1031; upper exact 1185.567 -> 1186; lower 876.289 -> 876.
    expect(q.centralCents).toBe(1031)
    expect(q.exactUpperCents).toBe(1186)
    expect(q.exactLowerCents).toBe(876)
  })

  it('a range from the rounded central price would differ by a cent', () => {
    // B = 1c, H = 0.5c, C = S = 1.5c. At 10% the exact lower is 1.35 -> 1; from the rounded
    // S (2c) it would be 1.8 -> 2.
    const q = quote({
      mode: 'detailed',
      detailed: {
        materialsCents: 1,
        labour: { kind: 'total', totalCents: 0 },
        companyCostPct: 50,
        profitPct: 0,
      },
      rangePct: 10,
    })
    expect(q.centralCents).toBe(2)
    expect(q.exactLowerCents).toBe(1)
    expect(q.exactUpperCents).toBe(2)
  })

  it('a half cent at the boundary goes up', () => {
    const q = quote({ mode: 'single', single: { centralCents: 5 }, rangePct: 10 })
    expect(q.exactLowerCents).toBe(5) // 4.5 -> 5
    expect(q.exactUpperCents).toBe(6) // 5.5 -> 6
  })

  it('has no binary float drift', () => {
    // 0.1 + 0.2 style inputs: 0.1 + 0.2 = 0.30000000000000004 is accepted as 0.3%.
    const q = quote({ mode: 'single', single: { centralCents: 1_000_000 }, rangePct: 0.1 + 0.2 })
    expect(q.exactLowerCents).toBe(997_000)
    expect(q.exactUpperCents).toBe(1_003_000)
  })

  it('range presets are 0, 5, 10 and 15', () => {
    expect(RANGE_PRESETS).toEqual([0, 5, 10, 15])
    for (const pct of RANGE_PRESETS) {
      const q = quote({ mode: 'single', single: { centralCents: 400_000 }, rangePct: pct })
      expect(q.exactLowerCents).toBe(400_000 - pct * 4_000)
    }
  })

  it('a custom range such as 7.5% works', () => {
    const q = quote({ mode: 'single', single: { centralCents: 400_000 }, rangePct: 7.5 })
    expect(q.exactLowerCents).toBe(370_000)
    expect(q.exactUpperCents).toBe(430_000)
  })
})

describe('validation', () => {
  it('rejects negative values', () => {
    expect(
      errorsOf({ mode: 'detailed', detailed: { ...example, materialsCents: -1 }, rangePct: 10 }),
    ).toEqual([{ field: 'materialsCents', code: 'negative' }])
    expect(errorsOf({ mode: 'single', single: { centralCents: -100 }, rangePct: 10 })).toEqual([
      { field: 'single.centralCents', code: 'negative' },
    ])
  })

  it('rejects non-finite values', () => {
    for (const bad of [NaN, Infinity, -Infinity]) {
      expect(errorsOf({ mode: 'single', single: { centralCents: bad }, rangePct: 10 })).toEqual([
        { field: 'single.centralCents', code: 'not_a_number' },
      ])
    }
    expect(errorsOf({ mode: 'single', single: { centralCents: 100 }, rangePct: NaN })).toEqual([
      { field: 'rangePct', code: 'not_a_number' },
    ])
  })

  it('rejects a non-number from untyped JSON', () => {
    const input = { mode: 'single', single: { centralCents: '100' }, rangePct: 10 } as unknown
    expect(errorsOf(input as PriceInput)).toEqual([
      { field: 'single.centralCents', code: 'not_a_number' },
    ])
  })

  it('rejects profit of 100% or more in margin mode', () => {
    for (const p of [100, 150]) {
      expect(
        errorsOf({ mode: 'detailed', detailed: { ...example, profitPct: p }, rangePct: 10 }),
      ).toEqual([{ field: 'profitPct', code: 'profit_too_high' }])
    }
    // 99.99% is a valid margin; here it prices €2,970 at €29.7m, over the cap.
    expect(
      errorsOf({ mode: 'detailed', detailed: { ...example, profitPct: 99.99 }, rangePct: 0 }),
    ).toEqual([{ field: 'centralCents', code: 'too_large' }])
    expect(
      quote({
        mode: 'detailed',
        detailed: { ...example, materialsCents: 0, labour: { kind: 'total', totalCents: 100 } },
        rangePct: 0,
      }).centralCents,
    ).toBe(138) // 110 / 0.8 = 137.5 -> 138
  })

  it('rejects a range outside 0 to 100', () => {
    for (const v of [-1, 100.01, 150]) {
      const errors = errorsOf({ mode: 'single', single: { centralCents: 100 }, rangePct: v })
      expect(errors[0]?.field).toBe('rangePct')
    }
    expect(quote({ mode: 'single', single: { centralCents: 100 }, rangePct: 100 })).toMatchObject({
      exactLowerCents: 0,
      exactUpperCents: 200,
    })
  })

  it('rejects fractions of a cent and over-precise percentages', () => {
    expect(errorsOf({ mode: 'single', single: { centralCents: 10.5 }, rangePct: 10 })).toEqual([
      { field: 'single.centralCents', code: 'not_whole_cents' },
    ])
    expect(errorsOf({ mode: 'single', single: { centralCents: 100 }, rangePct: 10.005 })).toEqual([
      { field: 'rangePct', code: 'too_precise' },
    ])
    expect(
      errorsOf({
        mode: 'detailed',
        detailed: { ...example, labour: { kind: 'days', days: 1.001, dailyRateCents: 1 } },
        rangePct: 10,
      }),
    ).toEqual([{ field: 'labour.days', code: 'too_precise' }])
  })

  it('reports every missing figure at once', () => {
    expect(
      errorsOf({
        mode: 'detailed',
        detailed: {
          materialsCents: null,
          labour: { kind: 'days', days: null, dailyRateCents: null },
          companyCostPct: null,
          profitPct: null,
        },
        rangePct: null,
      }).map((e) => `${e.field}:${e.code}`),
    ).toEqual([
      'rangePct:required',
      'materialsCents:required',
      'labour.days:required',
      'labour.dailyRateCents:required',
      'companyCostPct:required',
      'profitPct:required',
    ])
  })

  it('rejects amounts over the cap and too many cost items', () => {
    expect(
      errorsOf({ mode: 'single', single: { centralCents: MAX_CENTS + 1 }, rangePct: 0 }),
    ).toEqual([{ field: 'single.centralCents', code: 'too_large' }])
    expect(
      errorsOf({
        mode: 'detailed',
        detailed: { ...example, otherCostsCents: Array.from({ length: 51 }, () => 1) },
        rangePct: 0,
      }),
    ).toEqual([{ field: 'otherCostsCents', code: 'too_large' }])
    expect(
      errorsOf({
        mode: 'detailed',
        detailed: { ...example, otherCostsCents: [1, -1] },
        rangePct: 0,
      }),
    ).toEqual([{ field: 'otherCostsCents.1', code: 'negative' }])
    expect(
      errorsOf({
        mode: 'detailed',
        detailed: { ...example, labour: { kind: 'days', days: 1001, dailyRateCents: 1 } },
        rangePct: 0,
      }),
    ).toEqual([{ field: 'labour.days', code: 'too_large' }])
    expect(
      errorsOf({ mode: 'detailed', detailed: { ...example, companyCostPct: 1000 }, rangePct: 0 }),
    ).toEqual([{ field: 'companyCostPct', code: 'too_large' }])
  })

  it('rejects a result over the cap even when each input is within it', () => {
    expect(errorsOf({ mode: 'single', single: { centralCents: MAX_CENTS }, rangePct: 10 })).toEqual(
      [{ field: 'centralCents', code: 'too_large' }],
    )
    expect(
      errorsOf({
        mode: 'detailed',
        detailed: { ...example, materialsCents: MAX_CENTS, profitPct: 50 },
        rangePct: 0,
      }),
    ).toEqual([{ field: 'centralCents', code: 'too_large' }])
  })

  it('rejects an unknown mode or missing labour without throwing', () => {
    expect(errorsOf({ mode: 'markup' } as unknown as PriceInput)).toEqual([
      { field: 'mode', code: 'unknown_mode' },
    ])
    expect(
      errorsOf({
        mode: 'detailed',
        detailed: { ...example, labour: { kind: 'hours' } as unknown as DetailedInput['labour'] },
        rangePct: 0,
      }),
    ).toEqual([{ field: 'labour', code: 'required' }])
    expect(errorsOf({ mode: 'detailed', rangePct: 0 } as unknown as PriceInput)).toContainEqual({
      field: 'materialsCents',
      code: 'required',
    })
    expect(
      errorsOf({
        mode: 'detailed',
        detailed: { ...example, otherCostsCents: 'x' },
        rangePct: 0,
      } as unknown as PriceInput),
    ).toEqual([{ field: 'otherCostsCents', code: 'too_large' }])
  })
})

// A small seeded generator, so the property check is repeatable without another dependency.
function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

describe('properties', () => {
  it('lower <= central <= upper, all whole cents, over 2,000 random inputs', () => {
    const r = rng(20261130)
    const int = (max: number) => Math.floor(r() * max)
    const pct = (max: number) => int(max * 100) / 100
    for (let i = 0; i < 2000; i += 1) {
      const rangePct = pct(100)
      const input: PriceInput =
        r() < 0.5
          ? { mode: 'single', single: { centralCents: int(10_000_000) }, rangePct }
          : {
              mode: 'detailed',
              detailed: {
                materialsCents: int(5_000_000),
                labour:
                  r() < 0.5
                    ? { kind: 'days', days: pct(60), dailyRateCents: int(100_000) }
                    : { kind: 'total', totalCents: int(5_000_000) },
                otherCostsCents: Array.from({ length: int(4) }, () => int(100_000)),
                companyCostPct: pct(50),
                profitPct: pct(60),
              },
              rangePct,
            }
      const q = quote(input)
      expect(q.exactLowerCents).toBeLessThanOrEqual(q.centralCents)
      expect(q.centralCents).toBeLessThanOrEqual(q.exactUpperCents)
      // The customer's range: rounded to its step, never inverted, never a €0 low end.
      expect(q.lowerCents).toBeLessThanOrEqual(q.upperCents)
      for (const v of [q.lowerCents, q.upperCents])
        expect(v % (v < 200_000 ? 1_000 : 5_000)).toBe(0)
      if (q.centralCents > 0) expect(q.lowerCents).toBeGreaterThanOrEqual(1_000)
      expect(Math.abs(q.lowerCents - q.exactLowerCents)).toBeLessThanOrEqual(2_500)
      for (const v of [q.exactLowerCents, q.centralCents, q.exactUpperCents]) {
        expect(Number.isSafeInteger(v)).toBe(true)
        expect(v).toBeGreaterThanOrEqual(0)
      }
      if (q.breakdown) {
        expect(q.breakdown.directCents).toBeLessThanOrEqual(q.breakdown.costCents)
        expect(q.breakdown.costCents).toBeLessThanOrEqual(q.centralCents + 1)
      }
    }
  })
})
