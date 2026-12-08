import type { CreditSummary } from '@/lib/estimate'
import { formatMicros } from '@/lib/pricing'

/** The founding offer, word for word on the landing page and Credits (owner, 2026-11-30). */
export const FOUNDING_OFFER =
  'Your first 3 estimates are free. After that, €1 per estimate, charged only when your customer opens it. Put €10 in and we add €10: that is 20 estimates. No subscription.'

/*
 * Credits in the trader's words. Amounts are micro-euro from the server, shown with
 * `formatMicros`; nothing here adds credit or works out a balance of its own.
 */

/** One ledger line: what it was, and how it moved the balance. */
export function ledgerText(
  kind: string,
  amountMicros: number,
  estimate: string | null,
): { text: string; amount: string } {
  const plus = `+${formatMicros(Math.abs(amountMicros))}`
  const minus = `−${formatMicros(Math.abs(amountMicros))}`
  const about = estimate ? `: ${estimate}` : ''
  switch (kind) {
    case 'purchase':
      return { text: 'Top-up', amount: plus }
    case 'bonus':
      return { text: 'Welcome bonus', amount: plus }
    case 'settle':
      return { text: `Estimate delivered${about}`, amount: minus }
    case 'reserve':
      return { text: `Held while waiting to be opened${about}`, amount: formatMicros(amountMicros) }
    case 'release':
      return { text: `Hold released${about}`, amount: formatMicros(amountMicros) }
    case 'adjustment':
      return { text: 'Adjustment', amount: amountMicros < 0 ? minus : plus }
    default:
      return { text: 'Account change', amount: formatMicros(amountMicros) }
  }
}

/** €1 per delivered estimate (round 5); the server's figure wins when it sends one. */
export const PRICE_PER_ESTIMATE_MICROS = 1_000_000

export function pricePerEstimate(summary: CreditSummary): number {
  return summary.pricePerEstimateMicros ?? PRICE_PER_ESTIMATE_MICROS
}

export type SendCost =
  /** One of the account's free estimates (already, or the next send uses one). */
  | { kind: 'free' }
  /** Already charged: a revision is free. */
  | { kind: 'paid_already' }
  /** €1 held when sent, charged when the customer opens it. */
  | { kind: 'charge'; priceMicros: number; availableMicros: number; enough: boolean }
  /** House estimates are never charged. */
  | { kind: 'house' }

/**
 * What sending this estimate will cost, from the summary's per-estimate `charge` (docs/backend.md,
 * "Credits"). A charge state this build does not know reads as the plain €1 line; the server
 * decides on publish either way.
 */
export function sendCost(summary: CreditSummary, estimateId: string): SendCost {
  const entry = summary.estimates.find((e) => e.estimateId === estimateId)
  const price = pricePerEstimate(summary)
  const charge = entry?.charge ?? 'not_sent'
  if (charge === 'house') return { kind: 'house' }
  if (charge === 'free') return { kind: 'free' }
  if (charge === 'charged') return { kind: 'paid_already' }
  if (charge === 'not_sent' && summary.freeDraftsRemaining > 0) return { kind: 'free' }
  // A held estimate carries its hold forward to the revision: nothing more is needed.
  const enough = charge === 'held' || summary.availableMicros >= price
  return { kind: 'charge', priceMicros: price, availableMicros: summary.availableMicros, enough }
}

export type NewEstimateGate = { kind: 'open' } | { kind: 'top_up'; reason: string }

/**
 * Whether a trader may start another estimate (round 11a, Chris): not once the free estimates are
 * used and the credit is under the price of one. The same test as Send for an estimate not sent
 * yet (`sendCost`), so the two never disagree. Never a lock-out with no way to pay: no summary
 * (loading, failed, or a shape this build cannot read) or top-ups not on (`salesEnabled` false, or
 * not said by an older server) keeps "New estimate".
 */
export function newEstimateGate(
  summary: (CreditSummary & { salesEnabled: boolean | null }) | null | undefined,
): NewEstimateGate {
  if (!summary || summary.salesEnabled !== true) return { kind: 'open' }
  const cost = sendCost(summary, '')
  if (cost.kind !== 'charge' || cost.enough) return { kind: 'open' }
  // `freeAllowanceApplies` only says whether free ones remain (live `credit_summary`), so the
  // wording rests on the limit: he had free estimates, they are used, and there is no credit.
  const usedFree = summary.freeDraftLimit > 0 && summary.availableMicros <= 0
  return {
    kind: 'top_up',
    reason: usedFree
      ? `You have used your ${summary.freeDraftLimit} free estimates. Add credit to write another.`
      : 'You do not have enough credit for another estimate. Add credit to write another.',
  }
}

/** "€20.00: enough for 20 estimates", or the amount alone when the server gives no count. */
export function balanceLine(summary: CreditSummary): string {
  const amount = formatMicros(summary.availableMicros)
  const covered = summary.estimatesCovered
  if (covered === null || covered === undefined) return amount
  return `${amount}: enough for ${covered} ${covered === 1 ? 'estimate' : 'estimates'}`
}

export function freeLeftLine(summary: CreditSummary): string | null {
  if (!summary.freeAllowanceApplies) return null
  const n = summary.freeDraftsRemaining
  return `${n} free ${n === 1 ? 'estimate' : 'estimates'} left`
}

/** Whether top-ups can be offered: off when the server says so, or when checkout said so. */
export function salesOpen(summarySays: boolean | null, checkoutSaidOff: boolean): boolean {
  return summarySays !== false && !checkoutSaidOff
}
