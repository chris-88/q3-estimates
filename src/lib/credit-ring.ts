/*
 * The credit ring beside the account button (round 19; Chris, 2026-12-09): the number of
 * estimates he can still send, with a ring that is full at the level he had straight after his
 * last top-up (his free estimates before any) and empties as he sends. Soft green while more than
 * half remains, amber from half down, red at 2 or fewer. Every figure is the server's
 * (`credit_summary`): the count is `freeDraftsRemaining + estimatesCovered`, "full" is
 * `lastTopUp.estimatesCoveredAfter`, else `freeDraftLimit`.
 */

export type RingTone = 'green' | 'amber' | 'red'

export type Ring = {
  /** Estimates he can still send. */
  left: number
  /** 0 to 1: the share of the ring drawn (capped at full). */
  fraction: number
  tone: RingTone
}

type Summary = {
  freeDraftsRemaining?: number | null
  estimatesCovered?: number | null
  freeDraftLimit?: number | null
  lastTopUp?: { estimatesCoveredAfter: number } | null
}

/** The ring from the summary, or null when the server gives no count to show. */
export function creditRing(summary: Summary): Ring | null {
  const free = summary.freeDraftsRemaining
  const covered = summary.estimatesCovered
  if (typeof free !== 'number' || typeof covered !== 'number') return null
  const left = Math.max(0, free + covered)
  const full = summary.lastTopUp
    ? summary.lastTopUp.estimatesCoveredAfter
    : (summary.freeDraftLimit ?? 0)
  // Above the last top-up's level (a bonus, a second top-up) the ring is simply full.
  const fraction = full > 0 ? Math.min(1, left / full) : left > 0 ? 1 : 0
  const tone: RingTone = left <= 2 ? 'red' : fraction <= 0.5 ? 'amber' : 'green'
  return { left, fraction, tone }
}

/** "18 estimates left. Credit" */
export function ringLabel(left: number): string {
  return `${left} ${left === 1 ? 'estimate' : 'estimates'} left. Credit`
}
