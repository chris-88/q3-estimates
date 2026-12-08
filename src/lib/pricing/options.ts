// Three options on an estimate (round 15; Chris, 2026-12-08, vault
// q3-estimates-three-options-brief): the basic at the price the tradesman's figures come to, the
// middle at 5% more, the top at 10% more. What separates them is finish and fittings (the words
// live in src/lib/estimate/option-copy.ts). Prices only here.
//
// basic exact = the worked-out central price (VAT-inclusive where VAT is added; the typed price
// in Single mode); middle exact = basic x 1.05; top exact = basic x 1.10, each in whole cents,
// half-up once (BigInt). Each is then rounded (v2, round 15c): when the basic is under €1,000, all
// three to the nearest €1 (half up), so a small job keeps +5% and +10% ("€100 / €105 / €110");
// from €1,000 as the customer's range is (round.ts: nearest €10 under €2,000, €50 from €2,000).
// The band is chosen by the basic, so the three are rounded alike. The rounded three must rise:
// when rounding would make an option equal to (or below) the one before (only on tiny prices), it
// is raised one step above it (€1 in the small band). The exact figures, the step over the basic
// and the actual uplift to one decimal are kept beside the rounded ones. Versions stored under v1
// keep their figures and are never recalculated.
import { roundEnd, roundingStep } from './round.ts'

export const OPTION_RULE_VERSION = 'basic-plus5-plus10-euro-under-1000-rising-v2' as const
export type OptionRuleVersion = typeof OPTION_RULE_VERSION

export const OPTION_KEYS = ['basic', 'middle', 'top'] as const
export type OptionKey = (typeof OPTION_KEYS)[number]

/** The uplift on the basic, in percent. Fixed for the proof of concept. */
export const OPTION_UPLIFT_PCT: Record<OptionKey, number> = { basic: 0, middle: 5, top: 10 }

export type OptionPrice = {
  key: OptionKey
  /** basic x (100 + uplift) / 100, whole cents, half-up once. */
  exactCents: number
  /** What the customer sees and the quote is sent at. */
  cents: number
  /** The rounded step over the rounded basic, in cents (0 for the basic). */
  stepCents: number
  /** The real uplift after rounding, in percent to one decimal (e.g. 4.8 for €4,400 on €4,200). */
  actualPct: number
}

const ONE_EURO = 100n
const TEN_EUROS = 1_000n
/** Under this basic, options round to the nearest €1. */
export const EURO_ROUNDING_BELOW_CENTS = 100_000

const toEuro = (cents: bigint) => ((2n * cents + ONE_EURO) / (2n * ONE_EURO)) * ONE_EURO

/** (step / basic) x 100, to one decimal, half-up. */
function actualPct(step: bigint, basic: bigint): number {
  if (basic <= 0n) return 0
  return Number((step * 2000n + basic) / (2n * basic)) / 10
}

function uplifted(basic: bigint, pct: number): bigint {
  // (basic x (100 + pct)) / 100, half-up, for whole-number percentages.
  const n = basic * BigInt(100 + pct)
  return (2n * n + 100n) / 200n
}

/** The three option prices from the basic (whole cents, at least 1). */
export function optionPrices(basicCents: number): OptionPrice[] {
  if (!Number.isSafeInteger(basicCents) || basicCents < 1)
    throw new Error('basic must be whole cents')
  const basic = BigInt(basicCents)
  const small = basicCents < EURO_ROUNDING_BELOW_CENTS
  let previous = 0n
  const rounded = OPTION_KEYS.map((key) => {
    const exact = uplifted(basic, OPTION_UPLIFT_PCT[key])
    let r: bigint
    if (small) {
      r = toEuro(exact)
      if (r < ONE_EURO) r = ONE_EURO
      if (r <= previous) r = previous + ONE_EURO
    } else {
      r = roundEnd(exact)
      if (r < TEN_EUROS) r = TEN_EUROS
      if (r <= previous) r = previous + roundingStep(previous)
    }
    previous = r
    return { key, exact, r }
  })
  const base = rounded[0]!.r
  return rounded.map(({ key, exact, r }) => ({
    key,
    exactCents: Number(exact),
    cents: Number(r),
    stepCents: Number(r - base),
    actualPct: actualPct(r - base, base),
  }))
}

/** The deposit the brief states on a chosen option's quote (never taken by the tool). */
export const DEPOSIT_PCT = 10

/** 10% of a rounded price, to the cent, half-up (the same as the stored quote's). */
export function depositFor(priceCents: number): { pct: number; cents: number } {
  const cents = (BigInt(priceCents) * BigInt(DEPOSIT_PCT) * 2n + 100n) / 200n
  return { pct: DEPOSIT_PCT, cents: Number(cents) }
}
