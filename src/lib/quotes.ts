import {
  QUOTE_DEFAULT_VALID_DAYS,
  QUOTE_MAX_VALID_DAYS,
  QUOTE_STATES,
  dublinDate,
  quoteStateLabel,
  type QuoteState,
} from '@/lib/estimate'
import { formatEuroWhole } from '@/lib/pricing'
import { answeredAt, answeredDay, firstName } from './responses'

/*
 * Quotes (round 14; vault `q3-estimates-quote-brief` v1.1.0, `q3-ux-review-8-quote`), worded for
 * both sides. An estimate is a range; a quote is one exact price, typed by the tradesman and
 * never worked out here (no VAT arithmetic). No gendered words: names, or "your customer".
 */

// ------------------------------------------------------------------------------------------
// The tradesman's quote screen
// ------------------------------------------------------------------------------------------

/** The price field's label, from the estimate's tax mode. */
export function quotePriceLabel(taxMode: string | null): string {
  if (taxMode === 'included') return 'Your price, VAT included (€)'
  if (taxMode === 'plus') return 'Your price before VAT (€)'
  return 'Your price (€)'
}

/** "€11,200 is €750 above your estimate.", or null inside the range (repeated in the confirm). */
export function outsideRangeLine(
  priceCents: number,
  lowerCents: number,
  upperCents: number,
): string | null {
  if (priceCents > upperCents)
    return `${formatEuroWhole(priceCents)} is ${formatEuroWhole(priceCents - upperCents)} above your estimate.`
  if (priceCents < lowerCents)
    return `${formatEuroWhole(priceCents)} is ${formatEuroWhole(lowerCents - priceCents)} below your estimate.`
  return null
}

/** The amber note when the typed price is outside the estimate's range: a note, not an error. */
export function outsideRangeNote(
  priceCents: number,
  lowerCents: number,
  upperCents: number,
): string | null {
  if (priceCents > upperCents)
    return `${formatEuroWhole(priceCents)} is ${formatEuroWhole(priceCents - upperCents)} above your estimate. That's fine if the job changed; say why in the note.`
  if (priceCents < lowerCents)
    return `${formatEuroWhole(priceCents)} is ${formatEuroWhole(lowerCents - priceCents)} below your estimate. That's fine if the job changed; say why in the note.`
  return null
}

/** "€9,800, VAT included": the price as the customer's page will read it. */
export function quoteFigure(priceCents: number, taxLabel: string | null): string {
  return taxLabel ? `${formatEuroWhole(priceCents)}, ${taxLabel}` : formatEuroWhole(priceCents)
}

const DAY_MS = 86_400_000
const isoDay = (date: string) => new Date(`${date}T12:00:00Z`)

/** Today in Dublin, YYYY-MM-DD. */
export const dublinToday = (now = new Date()) => dublinDate(now)

/** `days` after a YYYY-MM-DD date. */
export function addDays(date: string, days: number): string {
  return new Date(isoDay(date).getTime() + days * DAY_MS).toISOString().slice(0, 10)
}

export const defaultValidUntil = (today: string) => addDays(today, QUOTE_DEFAULT_VALID_DAYS)

/** The server's limits: after today and within a year. Null when the date is fine. */
export function validUntilProblem(date: string, today: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(isoDay(date).getTime()))
    return 'Pick the date the price is good until.'
  if (date <= today) return 'Pick a date after today.'
  if (date > addDays(today, QUOTE_MAX_VALID_DAYS)) return 'Pick a date within a year.'
  return null
}

/** "Thu 7 Jan 2027". */
export function quoteDate(date: string): string {
  const d = isoDay(date)
  if (Number.isNaN(d.getTime())) return date
  const parts = new Intl.DateTimeFormat('en-IE', {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).formatToParts(d)
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return `${part('weekday')} ${part('day')} ${part('month')} ${part('year')}`
}

/** The confirm states his side of it. */
export function confirmCommitment(customerName: string | null | undefined): string {
  const who = firstName(customerName) ?? 'your customer'
  return `If ${who} accepts, you've agreed to do this work for this price. Check it's right.`
}

// ------------------------------------------------------------------------------------------
// History, the job screen and Home
// ------------------------------------------------------------------------------------------

export type JobChip = { label: string; tone: 'filled' | 'muted' }

/**
 * One chip per job, highest first (docs/backend.md, round 14): a quote that is not withdrawn
 * shows its own state ("Quote updated" for one this build does not know); otherwise the
 * estimate's answer; otherwise null (the caller shows the link state).
 */
export function jobChip(
  quoteState: string | null,
  estimateAnswerLabel: string | null,
  estimateAnswerFilled: boolean,
  /** Round 15: the quote went out by itself on the customer's choice ("Chose Upgraded"). */
  choiceLabel: string | null = null,
): JobChip | null {
  if (quoteState !== null && quoteState !== 'withdrawn' && choiceLabel)
    return { label: choiceLabel, tone: 'filled' }
  if (quoteState !== null && quoteState !== 'withdrawn')
    return {
      label: quoteStateLabel(quoteState),
      tone: quoteState === 'accepted' ? 'filled' : 'muted',
    }
  if (estimateAnswerLabel)
    return { label: estimateAnswerLabel, tone: estimateAnswerFilled ? 'filled' : 'muted' }
  return null
}

export function isKnownQuoteState(value: string): value is QuoteState {
  return (QUOTE_STATES as readonly string[]).includes(value)
}

/** The Home card's line for a quote answer; the price is his own figure, so it may show. */
export function quoteCardLine(
  answer: string | null,
  customerName: string | null | undefined,
  job: string | null | undefined,
  priceCents: number | null,
): string {
  const who = customerName?.trim() || 'Your customer'
  const what = job?.trim() || 'your job'
  if (answer === 'accepted')
    return `${who} accepted your quote for ${what}${priceCents ? `: ${formatEuroWhole(priceCents)}` : ''}`
  if (answer === 'declined') return `${who} said no to your quote for ${what}`
  return `${who} answered your quote for ${what}`
}

export const QUOTE_NEXT_STEP = 'Your next step: agree a start date.'

/** "Aoife accepted on 10 Dec at 09:12." on the job screen. */
export function traderQuoteAnsweredLine(
  answer: string | null,
  customerName: string | null | undefined,
  iso: string,
): string {
  const who = firstName(customerName) ?? 'Your customer'
  if (answer === 'accepted') return `${who} accepted the quote on ${answeredAt(iso)}.`
  if (answer === 'declined') return `${who} said no to the quote on ${answeredAt(iso)}.`
  return `${who} answered the quote on ${answeredAt(iso)}.`
}

// ------------------------------------------------------------------------------------------
// The customer's quote page
// ------------------------------------------------------------------------------------------

/** What accepting means, and that the work is agreed between the customer and the business. */
export function acceptExplainer(business: string, figure: string): string {
  return `Accepting tells ${business} you'd like them to do this work for ${figure}. You'll agree a start date with them. The work is agreed between you and ${business}.`
}

/** "You accepted this quote on 10 Dec at 09:12." (the date never reads as the day of the work). */
export function quoteAnsweredLine(answer: string, business: string, iso: string): string {
  if (answer === 'accepted') return `You accepted this quote on ${answeredAt(iso)}.`
  if (answer === 'declined') return `On ${answeredAt(iso)} you told ${business} you won't go ahead.`
  return `You answered this quote on ${answeredAt(iso)}.`
}

export function quoteNextLine(answer: string, business: string): string | null {
  return answer === 'accepted' ? `${business} will be in touch to agree a start date.` : null
}

/** A withdrawn or replaced quote link that was answered. */
export function deadQuoteLine(answer: string, business: string, iso: string): string {
  if (answer === 'accepted')
    return `You accepted this quote on ${answeredDay(iso)}. ${business} has your answer.`
  if (answer === 'declined')
    return `On ${answeredDay(iso)} you told ${business} you won't go ahead. ${business} has your answer.`
  return `You answered this quote on ${answeredDay(iso)}. ${business} has your answer.`
}
