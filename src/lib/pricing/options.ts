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

/**
 * Round 16 (Chris, 2026-12-09): the tradesman chooses the deposit per estimate: a percentage of
 * the option's price (0 to 100 in steps of 5, default 10) or the cost of materials (his confirmed
 * materials figure, the same on all three options, never more than the option's price).
 */
export type DepositRule = { mode: 'percent'; pct: number } | { mode: 'materials' }

export const DEFAULT_DEPOSIT_RULE: DepositRule = { mode: 'percent', pct: DEPOSIT_PCT }
export const DEPOSIT_PCT_STEP = 5

/** A percentage the rule accepts: a whole multiple of 5 from 0 to 100. */
export function validDepositPct(pct: unknown): pct is number {
  return (
    Number.isInteger(pct) &&
    (pct as number) >= 0 &&
    (pct as number) <= 100 &&
    (pct as number) % DEPOSIT_PCT_STEP === 0
  )
}

/** The deposit on one option. `pct` is null for the materials rule (its share is not stated). */
export type OptionDeposit = { pct: number | null; cents: number }

/**
 * The deposit for an option's rounded price under a rule. Percent: that share of the price, to the
 * cent, half-up (0% gives 0). Materials: `materialsCents` as entered, capped at the price.
 * Without a rule, 10% (every version sent before round 16).
 */
export function depositFor(
  priceCents: number,
  rule: DepositRule = DEFAULT_DEPOSIT_RULE,
  materialsCents: number | null = null,
): OptionDeposit {
  if (rule.mode === 'materials') {
    if (materialsCents === null || !Number.isSafeInteger(materialsCents) || materialsCents <= 0)
      throw new Error('materials deposit needs a materials figure above zero')
    return { pct: null, cents: Math.min(materialsCents, priceCents) }
  }
  if (!validDepositPct(rule.pct)) throw new Error('deposit percentage must be 0 to 100 in 5s')
  const cents = (BigInt(priceCents) * BigInt(rule.pct) * 2n + 100n) / 200n
  return { pct: rule.pct, cents: Number(cents) }
}

/**
 * Round 17 (Chris, 2026-12-09): the payment plan on an option. Over 4 weeks: the deposit, a
 * halfway payment of half of what is left after the deposit and 5% of the price held back
 * (half-up to the cent), and the rest on completion, so the lines always add up to the price.
 * 4 weeks or less (or no length given): the deposit, then the balance. A zero line is left out
 * (no deposit line at 0%); a deposit that leaves nothing for a halfway payment gives the deposit
 * and the balance. Keys only: the app owns the words.
 */
export const PAYMENT_PLAN_VERSION = 'deposit-halfway-hold5-over-4-weeks-v1' as const
export const PLAN_HOLD_BACK_PCT = 5
export const PLAN_WEEKS_THRESHOLD = 4

export type PlanLineKey = 'deposit' | 'halfway' | 'completion' | 'balance'
export type PaymentPlan = { version: string; lines: { key: PlanLineKey; cents: number }[] }

export function paymentPlan(
  priceCents: number,
  depositCents: number,
  jobWeeks: number | null,
): PaymentPlan {
  if (!Number.isSafeInteger(priceCents) || priceCents < 1)
    throw new Error('price must be whole cents')
  if (!Number.isSafeInteger(depositCents) || depositCents < 0 || depositCents > priceCents)
    throw new Error('deposit must be whole cents within the price')
  const price = BigInt(priceCents)
  const deposit = BigInt(depositCents)
  const lines: { key: PlanLineKey; cents: bigint }[] = [{ key: 'deposit', cents: deposit }]
  const hold = (price * BigInt(PLAN_HOLD_BACK_PCT) * 2n + 100n) / 200n
  const forHalfway = price - deposit - hold
  if (jobWeeks !== null && jobWeeks > PLAN_WEEKS_THRESHOLD && forHalfway > 0n) {
    const halfway = (forHalfway + 1n) / 2n
    lines.push(
      { key: 'halfway', cents: halfway },
      { key: 'completion', cents: price - deposit - halfway },
    )
  } else {
    lines.push({ key: 'balance', cents: price - deposit })
  }
  return {
    version: PAYMENT_PLAN_VERSION,
    lines: lines.filter((l) => l.cents > 0n).map((l) => ({ key: l.key, cents: Number(l.cents) })),
  }
}
