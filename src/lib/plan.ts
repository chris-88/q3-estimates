import { formatAmount } from '@/lib/deposit'

/*
 * The payment plan on an options estimate and its chosen quote (round 19; vault
 * `q3-estimates-three-options-brief` v1.5.0, "Payment plan on the quote"; docs/backend.md "The
 * payment plan"). The server works the lines out (`paymentPlan` in src/lib/pricing, the same
 * function the editor previews with); the app owns the words. The job's length is the
 * tradesman's and is never shown to the customer.
 */

export type PlanLine = { key: string; cents: number }

export const PLAN_LABELS: Record<string, string> = {
  deposit: 'Deposit to get a start date',
  halfway: 'Halfway through the job',
  completion: 'When the job is finished',
  balance: 'When the job is finished',
}

/** A line's words; a key this build does not know reads as a plain payment. */
export const planLabel = (key: string) => PLAN_LABELS[key] ?? 'Payment'

/** A plan read from the server, or null (older versions, hand-sent quotes): today's behaviour. */
export function readPlan(raw: unknown): PlanLine[] | null {
  const lines = (raw as { lines?: unknown } | null | undefined)?.lines
  if (!Array.isArray(lines)) return null
  const read = lines.flatMap((l: unknown) => {
    const line = l as { key?: unknown; cents?: unknown }
    return typeof line.key === 'string' &&
      typeof line.cents === 'number' &&
      Number.isSafeInteger(line.cents) &&
      line.cents > 0
      ? [{ key: line.key, cents: line.cents }]
      : []
  })
  return read.length > 0 ? read : null
}

/** "Deposit to get a start date €1,000 · Halfway through the job €4,250 · …" (screen reader). */
export const planText = (lines: readonly PlanLine[]) =>
  lines.map((l) => `${planLabel(l.key)} ${formatAmount(l.cents)}`).join(' · ')

/** Whether the plan is staged (a halfway payment), so the editor can say plainly when it is not. */
export const staged = (lines: readonly PlanLine[] | null) =>
  lines?.some((l) => l.key === 'halfway') === true

export const NOT_STAGED = '4 weeks or less: the deposit, then the balance when the job is finished.'

/** The tradesman's quiet line under Next: "Plan: €1,000 deposit · €4,250 halfway · €4,750 at the end". */
export function traderPlanLine(lines: readonly PlanLine[]): string {
  const word: Record<string, string> = {
    deposit: 'deposit',
    halfway: 'halfway',
    completion: 'at the end',
    balance: 'at the end',
  }
  return `Payment plan: ${lines.map((l) => `${formatAmount(l.cents)} ${word[l.key] ?? ''}`.trim()).join(' · ')}`
}

// ------------------------------------------------------------------------------------------
// The job's length, as he says it
// ------------------------------------------------------------------------------------------

export const WEEKS_MIN = 0.5
export const WEEKS_MAX = 104
/** Working days in a week, for the prefill from detailed labour (over 20 days is over 4 weeks). */
const DAYS_A_WEEK = 5

/** Weeks from labour days, up to the next half week. */
export function weeksFromDays(days: number | null | undefined): number | null {
  if (typeof days !== 'number' || !Number.isFinite(days) || days <= 0) return null
  return Math.min(WEEKS_MAX, Math.max(WEEKS_MIN, Math.ceil((days / DAYS_A_WEEK) * 2) / 2))
}

/** A typed length: half weeks from 0.5 to 104, or null for empty; undefined when it cannot be read. */
export function parseWeeks(text: string): number | null | undefined {
  const t = text.trim().replace(',', '.')
  if (t === '') return null
  const n = Number(t)
  if (!Number.isFinite(n) || n < WEEKS_MIN || n > WEEKS_MAX) return undefined
  return Math.round(n * 2) / 2
}

/** On Check and send: the plan rule he is sending. */
export function planRuleLine(weeks: number | null): string {
  if (weeks === null || weeks <= 4)
    return `Job length: ${weeks === null ? 'not given' : `${weeks} ${weeks === 1 ? 'week' : 'weeks'}`}. Payment plan: the deposit, then the balance when the job is finished.`
  return `Job length: ${weeks} weeks. Payment plan: the deposit, a halfway payment, and the rest when the job is finished, with 5% held to the end.`
}

const key = (estimateId: string) => `q3.estimates.jobWeeks.${estimateId}`

/** The length kept on this phone for an estimate: undefined when none is kept. */
export function keptWeeks(estimateId: string): number | null | undefined {
  try {
    const raw = localStorage.getItem(key(estimateId))
    if (raw === null) return undefined
    const parsed = JSON.parse(raw) as unknown
    if (parsed === null) return null
    return typeof parsed === 'number' && parsed >= WEEKS_MIN && parsed <= WEEKS_MAX
      ? parsed
      : undefined
  } catch {
    return undefined
  }
}

export function keepWeeks(estimateId: string, weeks: number | null) {
  try {
    localStorage.setItem(key(estimateId), JSON.stringify(weeks))
  } catch {
    // Best effort: the length on screen still goes with the send.
  }
}

export function forgetWeeks(estimateId: string) {
  try {
    localStorage.removeItem(key(estimateId))
  } catch {
    // Nothing to do.
  }
}

/**
 * The length to start from: kept on this phone, else the last version's, else the detailed
 * labour days (days ÷ 5, up to the half week), else none.
 */
export function startingWeeks(
  estimateId: string,
  previous: number | null | undefined,
  labourDays: number | null,
): number | null {
  const kept = keptWeeks(estimateId)
  if (kept !== undefined) return kept
  if (previous !== undefined) return previous
  return weeksFromDays(labourDays)
}
