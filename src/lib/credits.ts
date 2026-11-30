import type { CreditSummary } from '@/lib/estimate'
import { formatMicros } from '@/lib/pricing'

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

export type SendCost =
  | { kind: 'none' }
  | { kind: 'free' }
  | { kind: 'charge'; usageMicros: number; availableMicros: number; enough: boolean }

/**
 * What sending this estimate will cost, from the summary: nothing when it was never read by the
 * AI, nothing for a free draft, else the usage not yet held (held at send, charged only when the
 * customer opens it). Already-held usage of an earlier version is moved, not added.
 */
export function sendCost(summary: CreditSummary, estimateId: string): SendCost {
  const usage = summary.estimates.find((e) => e.estimateId === estimateId)
  if (!usage || usage.usageMicros === 0) return { kind: 'none' }
  if (usage.free) return { kind: 'free' }
  const due = usage.unbilledMicros + usage.reservedMicros
  return {
    kind: 'charge',
    usageMicros: due,
    availableMicros: summary.availableMicros,
    enough: usage.unbilledMicros <= summary.availableMicros,
  }
}

/** The quiet line on the review screen; null when there is nothing to say. */
export function usageLine(summary: CreditSummary, estimateId: string): string | null {
  const usage = summary.estimates.find((e) => e.estimateId === estimateId)
  if (!usage || usage.usageMicros === 0) return null
  if (usage.free) return 'Reading these notes used one of your free drafts.'
  if (usage.settledMicros > 0)
    return `Usage ${formatMicros(usage.usageMicros)}, charged when it was opened.`
  return `Usage so far ${formatMicros(usage.usageMicros)}. Charged only when your customer opens the estimate.`
}

/** Whether top-ups can be offered: off when the server says so, or when checkout said so. */
export function salesOpen(summarySays: boolean | null, checkoutSaidOff: boolean): boolean {
  return summarySays !== false && !checkoutSaidOff
}
