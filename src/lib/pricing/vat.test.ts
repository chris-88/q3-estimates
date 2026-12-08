import { describe, expect, it } from 'vitest'
import {
  calculatePrice,
  DEFAULT_VAT_RATE_PCT,
  VAT_RULE_VERSION,
  vatOn,
  type PriceInput,
  type PriceQuote,
  type PriceTax,
} from './index.ts'

// Materials €2,000, labour €1,200, no running costs, 20% profit:
// C = 3,200.00; S = 3,200.00 / 0.8 = 4,000.00 before VAT.
const fourThousand = (tax?: PriceTax | null, rangePct = 10): PriceInput => ({
  mode: 'detailed',
  detailed: {
    materialsCents: 200_000,
    labour: { kind: 'total', totalCents: 120_000 },
    companyCostPct: 0,
    profitPct: 20,
  },
  rangePct,
  tax,
})

function quote(input: PriceInput): PriceQuote {
  const result = calculatePrice(input)
  if (!result.ok) throw new Error(JSON.stringify(result.errors))
  return result.quote
}

describe('VAT included adds VAT to a worked-out price', () => {
  it('4,000.00 before VAT is 4,540.00 with 13.5%, then ± 10% and rounded', () => {
    const q = quote(fourThousand({ mode: 'included', ratePct: null }))
    expect(DEFAULT_VAT_RATE_PCT).toBe(13.5)
    expect(q.beforeVatCents).toBe(400_000)
    // 4,000.00 x 13.5% = 540.00
    expect(q.vatCents).toBe(54_000)
    expect(q.vatRatePct).toBe(13.5)
    expect(q.centralCents).toBe(454_000)
    // 4,540.00 x 0.9 = 4,086.00; 4,540.00 x 1.1 = 4,994.00
    expect(q.exactLowerCents).toBe(408_600)
    expect(q.exactUpperCents).toBe(499_400)
    // Over €2,000, to the nearest €50: 4,100 and 5,000
    expect(q.lowerCents).toBe(410_000)
    expect(q.upperCents).toBe(500_000)
    expect(q.vatRuleVersion).toBe(VAT_RULE_VERSION)
  })

  it('the same job with No VAT reads €3,600 – €4,400, nothing added', () => {
    const q = quote(fourThousand({ mode: 'none', ratePct: null }))
    expect(q.beforeVatCents).toBe(400_000)
    expect(q.vatCents).toBe(0)
    expect(q.vatRatePct).toBeNull()
    expect(q.centralCents).toBe(400_000)
    expect([q.lowerCents, q.upperCents]).toEqual([360_000, 440_000])
  })

  it('plus VAT stays a label on the before-VAT price', () => {
    const q = quote(fourThousand({ mode: 'plus', ratePct: 23 }))
    expect(q.vatCents).toBe(0)
    expect(q.vatRatePct).toBeNull()
    expect([q.lowerCents, q.upperCents]).toEqual([360_000, 440_000])
  })

  it('no tax given (as for "Your year") prices before VAT', () => {
    const q = quote(fourThousand())
    expect(q.centralCents).toBe(400_000)
    expect(q.input).not.toHaveProperty('tax')
  })

  it("uses the trader's own rate when set", () => {
    // 4,000.00 x 23% = 920.00; 4,920.00 x 0.9 = 4,428.00 -> 4,450; x 1.1 = 5,412.00 -> 5,400
    const q = quote(fourThousand({ mode: 'included', ratePct: 23 }))
    expect([q.vatCents, q.centralCents]).toEqual([92_000, 492_000])
    expect([q.exactLowerCents, q.exactUpperCents]).toEqual([442_800, 541_200])
    expect([q.lowerCents, q.upperCents]).toEqual([445_000, 540_000])
  })

  it('a single price is taken as typed: nothing added', () => {
    const q = quote({
      mode: 'single',
      single: { centralCents: 400_000 },
      rangePct: 10,
      tax: { mode: 'included', ratePct: null },
    })
    expect(q.beforeVatCents).toBe(400_000)
    expect(q.vatCents).toBe(0)
    expect(q.vatRatePct).toBeNull()
    expect([q.lowerCents, q.upperCents]).toEqual([360_000, 440_000])
  })

  it('rounds VAT half-up once, on whole cents, and the figures add up', () => {
    // 3.33 x 13.5% = 0.44955 -> 0.45
    expect(vatOn(333, 13.5)).toBe(45)
    // 1.00 x 13.5% = 0.135 -> 0.14 (a half rounds up)
    expect(vatOn(100, 13.5)).toBe(14)
    // The brief's example: 3,712.50 x 13.5% = 501.1875 -> 501.19; total 4,213.69
    const q = quote({
      mode: 'detailed',
      detailed: {
        materialsCents: 120_000,
        labour: { kind: 'days', days: 5, dailyRateCents: 30_000 },
        companyCostPct: 10,
        profitPct: 20,
      },
      rangePct: 10,
      tax: { mode: 'included', ratePct: null },
    })
    expect([q.beforeVatCents, q.vatCents, q.centralCents]).toEqual([371_250, 50_119, 421_369])
    expect(q.beforeVatCents + q.vatCents).toBe(q.centralCents)
    // 4,213.69 x 0.9 = 3,792.321 -> 3,792.32 -> €3,800; x 1.1 = 4,635.059 -> 4,635.06 -> €4,650
    expect([q.exactLowerCents, q.exactUpperCents]).toEqual([379_232, 463_506])
    expect([q.lowerCents, q.upperCents]).toEqual([380_000, 465_000])
  })

  it('a 0% range rounds both ends to the same step, past the total', () => {
    const q = quote(fourThousand({ mode: 'included', ratePct: null }, 0))
    expect(q.centralCents).toBe(454_000)
    expect([q.lowerCents, q.upperCents]).toEqual([455_000, 455_000])
  })

  it('refuses a rate the engine cannot use', () => {
    for (const ratePct of [0, -5, 101, 13.555, Number.NaN]) {
      const result = calculatePrice(fourThousand({ mode: 'included', ratePct }))
      expect(result.ok).toBe(false)
      if (!result.ok)
        expect(result.errors).toContainEqual({ field: 'tax.ratePct', code: 'out_of_range' })
    }
  })

  it('keeps the tax in the input snapshot of record', () => {
    const q = quote(fourThousand({ mode: 'included', ratePct: null }))
    expect(q.input.tax).toEqual({ mode: 'included', ratePct: null })
  })

  it('checks the size limit on the total with VAT', () => {
    const result = calculatePrice({
      mode: 'detailed',
      detailed: {
        materialsCents: 900_000_000,
        labour: { kind: 'total', totalCents: 0 },
        companyCostPct: 0,
        profitPct: 0,
      },
      rangePct: 0,
      tax: { mode: 'included', ratePct: null },
    })
    expect(result.ok).toBe(false)
  })
})
