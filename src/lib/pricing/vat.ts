// VAT on a worked-out price (owner's decision, 2026-12-08; vault decision
// 2026-11-30-q3-estimates-build-set-up v0.6.0, VAT row): when the trader picks "VAT included",
// VAT is added to the price the app works out (detailed mode), at the trader's rate, else 13.5%.
// A single price is taken as typed (already including VAT); "No VAT" adds nothing; "plus VAT at
// X%" stays a label on a before-VAT price. This module states the rule; it gives no tax advice
// and does not say which rate is right for any trade.
import { fraction, mul, roundHalfUp, toHundredths } from './fixed.ts'

/** The rate used for "VAT included" when the trader has not set one. */
export const DEFAULT_VAT_RATE_PCT = 13.5

/** Recorded in every quote (and so in each published version's `quote`), so the rule can change. */
export const VAT_RULE_VERSION = 'included-adds-vat-to-detailed-v1' as const
export type VatRuleVersion = typeof VAT_RULE_VERSION

/** The tax choice that applies to a price: the mode and the trader's typed rate, if any. */
export type PriceTax = { mode: string | null; ratePct: number | null }

/**
 * The VAT rate added to a detailed price, or null when nothing is added: only for
 * mode 'included', at the given rate, else DEFAULT_VAT_RATE_PCT. An invalid rate is returned as
 * is, for calculatePrice to report.
 */
export function addedVatRate(tax: PriceTax | null | undefined): number | null {
  if (!tax || tax.mode !== 'included') return null
  return tax.ratePct ?? DEFAULT_VAT_RATE_PCT
}

/** A rate the engine accepts: above 0, at most 100, two decimal places. */
export function validVatRate(ratePct: unknown): ratePct is number {
  return (
    typeof ratePct === 'number' &&
    Number.isFinite(ratePct) &&
    ratePct > 0 &&
    ratePct <= 100 &&
    toHundredths(ratePct) !== null
  )
}

/**
 * VAT on a before-VAT price in whole cents, rounded half-up once: before x rate / 100. The total
 * is before + VAT, so the three figures always add up.
 */
export function vatOn(beforeVatCents: number, ratePct: number): number {
  const hundredths = toHundredths(ratePct) ?? 0
  return roundHalfUp(mul(fraction(BigInt(beforeVatCents)), fraction(BigInt(hundredths), 10_000n)))
}
