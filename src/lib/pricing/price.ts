// The estimating engine: deterministic prices from the trader's own figures. No AI, no I/O.
// Shared by the app (preview) and the `publish` function (the price of record), so both compute
// the same cents from the same inputs.
//
// Formula `margin-v1` (the brief's proposed convention, recorded in the vault decision
// 2026-11-30-q3-estimates-build-set-up; not founder-approved, hence the version tag):
//   detailed: B = M + labour + other; H = B x O/100; C = B + H; S = C / (1 - P/100)
//   single:   S as entered (no overhead or profit added)
//   range:    lower = S x (1 - V/100); upper = S x (1 + V/100)
// All amounts are integer euro cents. Intermediates are exact fractions; each reported figure is
// rounded half-up to whole cents from its exact value (so lower and upper are not computed from
// a rounded S). The customer's range is then rounded to €10 or €50 steps (round.ts), and the
// exact ends are kept beside it. No VAT arithmetic: see tax.ts.
import {
  add,
  div,
  exceeds,
  fraction,
  mul,
  roundHalfUp,
  sub,
  toHundredths,
  type Fraction,
} from './fixed.ts'
import { ROUNDING_VERSION, roundRangeCents, type RoundingVersion } from './round.ts'

export const FORMULA_VERSION = 'margin-v1' as const
export type FormulaVersion = typeof FORMULA_VERSION

/** Range presets offered first; any whole or two-place percentage from 0 to 100 is allowed. */
export const RANGE_PRESETS = [0, 5, 10, 15] as const

/** €10,000,000 in cents: the largest amount accepted or produced. */
export const MAX_CENTS = 1_000_000_000
/** Largest number of days in a detailed price. */
export const MAX_DAYS = 1000
/** Largest company-cost percentage (fits the businesses.company_cost_pct numeric(5,2)). */
export const MAX_COMPANY_COST_PCT = 999.99
/** At most this many separately confirmed cost items. */
export const MAX_OTHER_COSTS = 50

export type PriceMode = 'detailed' | 'single'

export type LabourInput =
  | { kind: 'days'; days: number | null; dailyRateCents: number | null }
  | { kind: 'total'; totalCents: number | null }

/** Detailed-mode figures. Nulls are allowed while drafting; calculation reports them missing. */
export type DetailedInput = {
  materialsCents: number | null
  labour: LabourInput
  /** Optional cost items the trader confirmed separately from materials, in cents. */
  otherCostsCents?: readonly number[]
  companyCostPct: number | null
  profitPct: number | null
}

export type SingleInput = { centralCents: number | null }

export type PriceInput =
  | { mode: 'detailed'; detailed: DetailedInput; rangePct: number | null }
  | { mode: 'single'; single: SingleInput; rangePct: number | null }

export type PriceErrorCode =
  | 'required'
  | 'not_a_number'
  | 'not_whole_cents'
  | 'negative'
  | 'too_large'
  | 'too_precise'
  | 'profit_too_high'
  | 'out_of_range'
  | 'unknown_mode'

export type PriceError = { field: string; code: PriceErrorCode }

export type Breakdown = {
  materialsCents: number
  labourCents: number
  otherCents: number
  /** B: materials + labour + other. */
  directCents: number
  /** H: B x company cost %. */
  companyCostCents: number
  /** C: B + H. */
  costCents: number
  /** S - C. */
  profitCents: number
}

export type PriceQuote = {
  formulaVersion: FormulaVersion
  mode: PriceMode
  /** A normalised copy of exactly what was priced, to store with the published version. */
  input: PriceInput
  /** Detailed mode only. */
  breakdown: Breakdown | null
  centralCents: number
  /** The customer's range, rounded (round.ts): what previews, publish and the customer show. */
  lowerCents: number
  upperCents: number
  /** The range before the customer rounding, to the cent (private; kept with the version). */
  exactLowerCents: number
  exactUpperCents: number
  /** Which rounding rule produced lowerCents and upperCents. */
  roundingVersion: RoundingVersion
  rangePct: number
}

export type PriceResult = { ok: true; quote: PriceQuote } | { ok: false; errors: PriceError[] }

type Errors = PriceError[]

function checkNumber(errors: Errors, field: string, value: unknown): value is number {
  if (value === null || value === undefined) {
    errors.push({ field, code: 'required' })
    return false
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    errors.push({ field, code: 'not_a_number' })
    return false
  }
  if (value < 0) {
    errors.push({ field, code: 'negative' })
    return false
  }
  return true
}

/** Whole cents from 0 to MAX_CENTS, as an exact fraction. */
function cents(errors: Errors, field: string, value: unknown): Fraction | null {
  if (!checkNumber(errors, field, value)) return null
  if (!Number.isInteger(value)) {
    errors.push({ field, code: 'not_whole_cents' })
    return null
  }
  if (value > MAX_CENTS) {
    errors.push({ field, code: 'too_large' })
    return null
  }
  return fraction(BigInt(value))
}

/** A decimal with at most two places, within [0, max], as an exact fraction. */
function decimal(
  errors: Errors,
  field: string,
  value: unknown,
  max: number,
  overCode: PriceErrorCode = 'out_of_range',
): Fraction | null {
  if (!checkNumber(errors, field, value)) return null
  if (value > max) {
    errors.push({ field, code: overCode })
    return null
  }
  const hundredths = toHundredths(value)
  if (hundredths === null) {
    errors.push({ field, code: 'too_precise' })
    return null
  }
  return fraction(BigInt(hundredths), 100n)
}

const HUNDRED = fraction(100n)
const ONE = fraction(1n)

function rangePct(errors: Errors, value: unknown): Fraction | null {
  return decimal(errors, 'rangePct', value, 100)
}

function normaliseNumber(value: unknown): number | null {
  return typeof value === 'number' ? value : null
}

function snapshot(input: PriceInput): PriceInput {
  if (input.mode === 'single') {
    return {
      mode: 'single',
      single: { centralCents: normaliseNumber(input.single.centralCents) },
      rangePct: normaliseNumber(input.rangePct),
    }
  }
  const d = input.detailed
  const labour: LabourInput =
    d.labour.kind === 'total'
      ? { kind: 'total', totalCents: normaliseNumber(d.labour.totalCents) }
      : {
          kind: 'days',
          days: normaliseNumber(d.labour.days),
          dailyRateCents: normaliseNumber(d.labour.dailyRateCents),
        }
  return {
    mode: 'detailed',
    detailed: {
      materialsCents: normaliseNumber(d.materialsCents),
      labour,
      otherCostsCents: [...(d.otherCostsCents ?? [])],
      companyCostPct: normaliseNumber(d.companyCostPct),
      profitPct: normaliseNumber(d.profitPct),
    },
    rangePct: normaliseNumber(input.rangePct),
  }
}

function applyRange(central: Fraction, range: Fraction) {
  const share = div(range, HUNDRED)
  return {
    lower: mul(central, sub(ONE, share)),
    upper: mul(central, add(ONE, share)),
  }
}

function detailed(input: DetailedInput, errors: Errors) {
  const materials = cents(errors, 'materialsCents', input.materialsCents)

  let labour: Fraction | null = null
  if (input.labour?.kind === 'total') {
    labour = cents(errors, 'labour.totalCents', input.labour.totalCents)
  } else if (input.labour?.kind === 'days') {
    const days = decimal(errors, 'labour.days', input.labour.days, MAX_DAYS, 'too_large')
    const rate = cents(errors, 'labour.dailyRateCents', input.labour.dailyRateCents)
    if (days && rate) labour = mul(days, rate)
  } else {
    errors.push({ field: 'labour', code: 'required' })
  }

  let other: Fraction | null = fraction(0n)
  const items = input.otherCostsCents ?? []
  if (!Array.isArray(items) || items.length > MAX_OTHER_COSTS) {
    errors.push({ field: 'otherCostsCents', code: 'too_large' })
    other = null
  } else {
    items.forEach((item, i) => {
      const value = cents(errors, `otherCostsCents.${i}`, item)
      other = value && other ? add(other, value) : null
    })
  }

  const companyPct = decimal(
    errors,
    'companyCostPct',
    input.companyCostPct,
    MAX_COMPANY_COST_PCT,
    'too_large',
  )
  // Gross margin: 100% or more has no finite price.
  const profitPct = decimal(errors, 'profitPct', input.profitPct, 99.99, 'profit_too_high')

  if (!materials || !labour || !other || !companyPct || !profitPct) return null

  const direct = add(add(materials, labour), other)
  const companyCost = mul(direct, div(companyPct, HUNDRED))
  const cost = add(direct, companyCost)
  const central = div(cost, sub(ONE, div(profitPct, HUNDRED)))
  return { materials, labour, other, direct, companyCost, cost, central }
}

/**
 * Price an estimate. Never throws on user input: every problem comes back as a typed error, and a
 * quote is returned only when every figure is valid.
 */
export function calculatePrice(input: PriceInput): PriceResult {
  const errors: Errors = []
  const mode = (input as { mode?: unknown }).mode
  if (mode !== 'detailed' && mode !== 'single') {
    return { ok: false, errors: [{ field: 'mode', code: 'unknown_mode' }] }
  }
  const range = rangePct(errors, input.rangePct)

  let central: Fraction | null = null
  let breakdown: Breakdown | null = null
  if (input.mode === 'single') {
    central = cents(errors, 'single.centralCents', input.single?.centralCents)
  } else {
    const parts = detailed(input.detailed ?? ({} as DetailedInput), errors)
    if (parts) {
      central = parts.central
      breakdown = {
        materialsCents: roundHalfUp(parts.materials),
        labourCents: roundHalfUp(parts.labour),
        otherCents: roundHalfUp(parts.other),
        directCents: roundHalfUp(parts.direct),
        companyCostCents: roundHalfUp(parts.companyCost),
        costCents: roundHalfUp(parts.cost),
        profitCents: roundHalfUp(sub(parts.central, parts.cost)),
      }
    }
  }

  if (!central || !range || errors.length > 0) return { ok: false, errors }

  const { lower, upper } = applyRange(central, range)
  if (exceeds(upper, MAX_CENTS) || (breakdown && exceeds(central, MAX_CENTS))) {
    return { ok: false, errors: [{ field: 'centralCents', code: 'too_large' }] }
  }

  const centralCents = roundHalfUp(central)
  const exactLowerCents = roundHalfUp(lower)
  const exactUpperCents = roundHalfUp(upper)
  const customer = roundRangeCents(exactLowerCents, exactUpperCents, centralCents)
  return {
    ok: true,
    quote: {
      formulaVersion: FORMULA_VERSION,
      mode: input.mode,
      input: snapshot(input),
      breakdown,
      centralCents,
      lowerCents: customer.lowerCents,
      upperCents: customer.upperCents,
      exactLowerCents,
      exactUpperCents,
      roundingVersion: ROUNDING_VERSION,
      rangePct: input.rangePct as number,
    },
  }
}
