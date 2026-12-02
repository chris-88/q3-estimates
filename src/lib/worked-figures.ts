import { calculatePrice } from '@/lib/pricing'

/*
 * The worked figures beside the pricing defaults: what a daily pay, running costs % and profit %
 * add up to over a month and a year. Every figure comes from `calculatePrice`, the same formula an
 * estimate uses, on labour alone (no materials), so the two can never disagree. A guide, before
 * tax; 20 days a month and 12 months a year are fixed in this version.
 */

export const DAYS_A_MONTH = 20
export const MONTHS_A_YEAR = 12
export const DAYS_A_YEAR = DAYS_A_MONTH * MONTHS_A_YEAR

export type YearFigures = {
  monthPayCents: number
  yearPayCents: number
  /** Null until a running costs % is given. */
  runningCostsCents: number | null
  /** Null until a profit % is given. */
  profitCents: number | null
  /** What the year's labour is charged at: pay + running costs + profit. */
  chargedCents: number | null
}

function labourOnly(
  days: number,
  dailyRateCents: number,
  companyCostPct: number,
  profitPct: number,
) {
  const result = calculatePrice({
    mode: 'detailed',
    detailed: {
      materialsCents: 0,
      labour: { kind: 'days', days, dailyRateCents },
      otherCostsCents: [],
      companyCostPct,
      profitPct,
    },
    rangePct: 0,
  })
  return result.ok && result.quote.breakdown
    ? { ...result.quote.breakdown, central: result.quote.centralCents }
    : null
}

export function yearFigures(input: {
  dailyRateCents: number | null
  companyCostPct: number | null
  profitPct: number | null
}): YearFigures | null {
  if (input.dailyRateCents === null || input.dailyRateCents <= 0) return null
  const month = labourOnly(DAYS_A_MONTH, input.dailyRateCents, 0, 0)
  const year = labourOnly(
    DAYS_A_YEAR,
    input.dailyRateCents,
    input.companyCostPct ?? 0,
    input.profitPct ?? 0,
  )
  if (!month || !year) return null
  return {
    monthPayCents: month.labourCents,
    yearPayCents: year.labourCents,
    runningCostsCents: input.companyCostPct === null ? null : year.companyCostCents,
    profitCents: input.profitPct === null ? null : year.profitCents,
    chargedCents: input.companyCostPct === null || input.profitPct === null ? null : year.central,
  }
}

export const EXAMPLE_JOB_CENTS = 400_000

/** The range a €4,000 job reads at this percentage, from the same formula. */
export function exampleRange(rangePct: number): { lowerCents: number; upperCents: number } | null {
  const result = calculatePrice({
    mode: 'single',
    single: { centralCents: EXAMPLE_JOB_CENTS },
    rangePct,
  })
  return result.ok
    ? { lowerCents: result.quote.lowerCents, upperCents: result.quote.upperCents }
    : null
}
