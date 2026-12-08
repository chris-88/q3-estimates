import { calculatePrice, type PriceTax } from '@/lib/pricing'

/*
 * The worked figures on the pricing screen: what a daily pay, the days he plans to work and the
 * weeks off add up to over a year, and what running costs % and profit % make of that. The pay
 * figure is worked out in whole cents here (one rule, below), then given to `calculatePrice` as
 * the labour total, so running costs, profit and the total come from the same formula an estimate
 * uses. Labour alone, before tax, a guide. These planning numbers never change an estimate.
 */

export const DEFAULT_DAYS_A_MONTH = 20
export const MIN_DAYS_A_MONTH = 1
export const MAX_DAYS_A_MONTH = 31
export const DEFAULT_WEEKS_OFF = 0
export const MIN_WEEKS_OFF = 0
export const MAX_WEEKS_OFF = 51
export const MONTHS_A_YEAR = 12
export const WEEKS_A_YEAR = 52

export type Plan = { daysPerMonth: number; weeksOff: number }

export const DEFAULT_PLAN: Plan = {
  daysPerMonth: DEFAULT_DAYS_A_MONTH,
  weeksOff: DEFAULT_WEEKS_OFF,
}

/** Keep a plan inside its bounds, whole numbers only. */
export function clampPlan(plan: { daysPerMonth: number; weeksOff: number }): Plan {
  const whole = (n: number, min: number, max: number, fallback: number) =>
    Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback
  return {
    daysPerMonth: whole(
      plan.daysPerMonth,
      MIN_DAYS_A_MONTH,
      MAX_DAYS_A_MONTH,
      DEFAULT_DAYS_A_MONTH,
    ),
    weeksOff: whole(plan.weeksOff, MIN_WEEKS_OFF, MAX_WEEKS_OFF, DEFAULT_WEEKS_OFF),
  }
}

/**
 * A year's pay in whole cents: daily pay × days a month × 12 × (52 − weeks off) / 52, done in
 * integers and rounded half-up once at the end.
 */
export function yearPayCents(dailyRateCents: number, plan: Plan): number {
  const { daysPerMonth, weeksOff } = clampPlan(plan)
  const numerator =
    BigInt(Math.round(dailyRateCents)) *
    BigInt(daysPerMonth) *
    BigInt(MONTHS_A_YEAR) *
    BigInt(WEEKS_A_YEAR - weeksOff)
  const denominator = BigInt(WEEKS_A_YEAR)
  return Number((2n * numerator + denominator) / (2n * denominator))
}

export type YearFigures = {
  plan: Plan
  yearPayCents: number
  /** What the weeks off cost in pay, against working the whole year. */
  timeOffCents: number
  /** Null until a running costs % is given. */
  runningCostsCents: number | null
  /** Null until a profit % is given. */
  profitCents: number | null
  /** What the year's work brings in: pay + running costs + profit. */
  chargedCents: number | null
}

export function yearFigures(input: {
  dailyRateCents: number | null
  companyCostPct: number | null
  profitPct: number | null
  plan?: Plan
}): YearFigures | null {
  if (input.dailyRateCents === null || input.dailyRateCents <= 0) return null
  const plan = clampPlan(input.plan ?? DEFAULT_PLAN)
  const pay = yearPayCents(input.dailyRateCents, plan)
  const result = calculatePrice({
    mode: 'detailed',
    detailed: {
      materialsCents: 0,
      labour: { kind: 'total', totalCents: pay },
      otherCostsCents: [],
      companyCostPct: input.companyCostPct ?? 0,
      profitPct: input.profitPct ?? 0,
    },
    rangePct: 0,
  })
  if (!result.ok || !result.quote.breakdown) return null
  const b = result.quote.breakdown
  return {
    plan,
    yearPayCents: b.labourCents,
    timeOffCents: yearPayCents(input.dailyRateCents, { ...plan, weeksOff: 0 }) - pay,
    runningCostsCents: input.companyCostPct === null ? null : b.companyCostCents,
    profitCents: input.profitPct === null ? null : b.profitCents,
    chargedCents:
      input.companyCostPct === null || input.profitPct === null ? null : result.quote.centralCents,
  }
}

export const EXAMPLE_JOB_CENTS = 400_000

/**
 * The range a job that works out at €4,000 reads at this percentage, from the same formula as an
 * estimate. With "VAT included" the VAT is added to the €4,000 (`calculatePrice` with the tax), so
 * the example is honest; "plus VAT" and "No VAT" add nothing.
 */
export function exampleRange(
  rangePct: number,
  tax: PriceTax | null = null,
): { lowerCents: number; upperCents: number; vatAdded: boolean } | null {
  const result = calculatePrice({
    mode: 'detailed',
    detailed: {
      materialsCents: 0,
      labour: { kind: 'total', totalCents: EXAMPLE_JOB_CENTS },
      otherCostsCents: [],
      companyCostPct: 0,
      profitPct: 0,
    },
    rangePct,
    tax,
  })
  return result.ok
    ? {
        lowerCents: result.quote.lowerCents,
        upperCents: result.quote.upperCents,
        vatAdded: (result.quote.vatRatePct ?? null) !== null,
      }
    : null
}
