import { RESPONSE_ANSWERS, responseLabel, type EstimateResponseRow } from '@/lib/estimate'

/*
 * The customer's answer to an estimate (round 13; vault `q3-estimates-customer-response-brief`
 * and `q3-ux-review-7-customer-response`), worded for both sides. An estimate is a fast range; a
 * quote is one exact price: the words teach that. Never a guess at the customer's gender. An
 * answer this build does not know reads "Answered".
 */

export type AnswerKind = 'wants_quote' | 'declined' | 'unknown'

export function answerKind(answer: unknown): AnswerKind {
  return typeof answer === 'string' && (RESPONSE_ANSWERS as readonly string[]).includes(answer)
    ? (answer as AnswerKind)
    : 'unknown'
}

const dublin = (iso: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-IE', { timeZone: 'Europe/Dublin', ...options }).formatToParts(
    new Date(iso),
  )

/** "8 Dec", in Dublin. */
export function answeredDay(iso: string): string {
  if (Number.isNaN(new Date(iso).getTime())) return 'an earlier date'
  const parts = dublin(iso, { day: 'numeric', month: 'short' })
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return `${part('day')} ${part('month')}`
}

/** "8 Dec at 14:20", in Dublin. */
export function answeredAt(iso: string): string {
  if (Number.isNaN(new Date(iso).getTime())) return 'an earlier date'
  const parts = dublin(iso, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return `${answeredDay(iso)} at ${part('hour')}:${part('minute')}`
}

// ------------------------------------------------------------------------------------------
// The customer's page
// ------------------------------------------------------------------------------------------

/**
 * The two sentences above the answers (round 13 grade, defect 5): an estimate is a range, a
 * quote one exact price, and asking for one is not a booking and agrees no price.
 */
export function answerExplainer(): string {
  return 'An estimate is a price range; a quote is one exact price. Asking for a quote is not a booking and does not agree a price.'
}

/** "You asked for a quote on 8 Dec at 14:20." and the like. */
export function customerAnsweredLine(answer: unknown, business: string, iso: string): string {
  switch (answerKind(answer)) {
    case 'wants_quote':
      return `You asked for a quote on ${answeredAt(iso)}.`
    case 'declined':
      return `On ${answeredAt(iso)} you told ${business} you won't go ahead.`
    default:
      return `You answered this estimate on ${answeredAt(iso)}.`
  }
}

/**
 * A revised link (round 13e): the earlier version was answered, this one not yet. The new
 * estimate is answered afresh; this line says why the answers are back.
 */
export function earlierAnswerLine(answer: unknown, iso: string): string {
  const again = 'This is an updated estimate, so you can answer again.'
  switch (answerKind(answer)) {
    case 'wants_quote':
      return `You asked for a quote on ${answeredDay(iso)}. ${again}`
    case 'declined':
      return `You said you wouldn't go ahead on ${answeredDay(iso)}. ${again}`
    default:
      return `You answered an earlier version on ${answeredDay(iso)}. ${again}`
  }
}

/** A dead link that was answered (round 13e, mock 9): the one fact that matters, kept. */
export function deadAnsweredLine(answer: unknown, business: string, iso: string): string {
  switch (answerKind(answer)) {
    case 'wants_quote':
      return `You asked for a quote on ${answeredDay(iso)}. ${business} has your answer.`
    case 'declined':
      return `On ${answeredDay(iso)} you told ${business} you won't go ahead. ${business} has your answer.`
    default:
      return `You answered this estimate on ${answeredDay(iso)}. ${business} has your answer.`
  }
}

/** After a yes, what happens next. Nothing after a no. */
export function customerNextLine(answer: unknown, business: string): string | null {
  return answerKind(answer) === 'wants_quote'
    ? `${business} will be in touch to confirm the details and send you one exact price.`
    : null
}

// ------------------------------------------------------------------------------------------
// The tradesman's side
// ------------------------------------------------------------------------------------------

/** The name to use: the first word of what he typed, else "Your customer". */
export function firstName(customerName: string | null | undefined): string | null {
  const first = customerName?.trim().split(/\s+/)[0]
  return first ? first : null
}

export const NEXT_STEP = 'Your next step: firm up the price and send a quote.'

/** "Aoife asked for a quote on 8 Dec at 14:20." */
export function traderAnsweredLine(
  answer: unknown,
  customerName: string | null | undefined,
  iso: string,
): string {
  const who = firstName(customerName) ?? 'Your customer'
  switch (answerKind(answer)) {
    case 'wants_quote':
      return `${who} asked for a quote on ${answeredAt(iso)}.`
    case 'declined':
      return `${who} said no on ${answeredAt(iso)}.`
    default:
      return `${who} answered on ${answeredAt(iso)}.`
  }
}

/** The Home card's line for one answer: "Aoife Byrne wants a quote for Bathroom refit". */
export function cardLine(
  answer: unknown,
  customerName: string | null | undefined,
  job: string | null | undefined,
): string {
  const who = customerName?.trim() || 'Your customer'
  const what = job?.trim() || 'your estimate'
  switch (answerKind(answer)) {
    case 'wants_quote':
      return `${who} wants a quote for ${what}`
    case 'declined':
      return `${who} said no to ${what}`
    default:
      return `${who} answered ${what}`
  }
}

export { responseLabel }

/**
 * Rows the app can read; a malformed row is dropped rather than failing the list (fields from a
 * newer release are kept by the loose schema, and any `answer` string is accepted).
 */
export function currentAnswer(
  rows: readonly EstimateResponseRow[],
  estimateId: string,
  currentVersionId: string | null,
): EstimateResponseRow | null {
  if (!currentVersionId) return null
  return rows.find((r) => r.estimate_id === estimateId && r.version_id === currentVersionId) ?? null
}

/** The latest answer to an earlier version, when the current one has none. */
export function earlierAnswer(
  rows: readonly EstimateResponseRow[],
  estimateId: string,
  currentVersionId: string | null,
): EstimateResponseRow | null {
  return (
    rows
      .filter((r) => r.estimate_id === estimateId && r.version_id !== currentVersionId)
      .sort((a, b) => b.answered_at.localeCompare(a.answered_at))[0] ?? null
  )
}

/** Answers he has not opened yet, newest first. */
export function unseen(rows: readonly EstimateResponseRow[]): EstimateResponseRow[] {
  return rows
    .filter((r) => r.seen_at === null)
    .sort((a, b) => b.answered_at.localeCompare(a.answered_at))
}
