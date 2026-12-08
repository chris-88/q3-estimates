// Three options on an estimate (round 15; Chris, 2026-12-08, vault
// q3-estimates-three-options-brief): the basic at the price the tradesman's figures come to, the
// middle at 5% more, the top at 10% more. What separates them is finish and fittings (the words
// live in src/lib/estimate/option-copy.ts). Prices only here.
//
// basic exact = the worked-out central price (VAT-inclusive where VAT is added; the typed price
// in Single mode); middle exact = basic x 1.05; top exact = basic x 1.10, each in whole cents,
// half-up once (BigInt). Each is then rounded as the customer's range is (round.ts: nearest €10
// under €2,000, €50 from €2,000). The rounded three must rise: when rounding would make an option
// equal to (or below) the one before, which only happens on small prices, it is raised one
// rounding step above it. The exact figures are kept beside the rounded ones.
import { roundEnd, roundingStep } from './round.ts'

export const OPTION_RULE_VERSION = 'basic-plus5-plus10-rounded-rising-v1' as const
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
}

const TEN_EUROS = 1_000n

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
  let previous = 0n
  return OPTION_KEYS.map((key) => {
    const exact = uplifted(basic, OPTION_UPLIFT_PCT[key])
    let rounded = roundEnd(exact)
    if (rounded < TEN_EUROS) rounded = TEN_EUROS
    if (rounded <= previous) rounded = previous + roundingStep(previous)
    previous = rounded
    return { key, exactCents: Number(exact), cents: Number(rounded) }
  })
}

/** The deposit the brief states on a chosen option's quote (never taken by the tool). */
export const DEPOSIT_PCT = 10

/** 10% of a rounded price, to the cent, half-up (the same as the stored quote's). */
export function depositFor(priceCents: number): { pct: number; cents: number } {
  const cents = (BigInt(priceCents) * BigInt(DEPOSIT_PCT) * 2n + 100n) / 200n
  return { pct: DEPOSIT_PCT, cents: Number(cents) }
}
