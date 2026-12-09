// The email to the tradesman when a customer answers an estimate (round 13). The words live in
// COPY so the reviewer can reword them in one place; the message is the customer's own plain text,
// escaped in the HTML and never turned into a link.
import { formatEuro } from '../_lib/pricing/index.ts'
import { formatQuoteNumber } from '../_lib/estimate/index.ts'
import type { QuoteResponseEmail, ResponseEmail } from './types.ts'
import type { Mail } from './smtp.ts'

const APP = 'https://est.q3interiors.ie'

export const COPY = {
  someone: 'Your customer',
  untitled: 'your estimate',
  subject: {
    wants_quote: (who: string, job: string) => `${who} would like a quote: ${job}`,
    declined: (who: string, job: string) => `${who} does not want to go ahead: ${job}`,
    other: (who: string, job: string) => `${who} answered your estimate: ${job}`,
  },
  lead: {
    wants_quote: (who: string, job: string) =>
      `${who} has asked for a quote for ${job}. This is not a booking or an agreement on price: get in touch to arrange the next step.`,
    declined: (who: string, job: string) => `${who} does not want to go ahead with ${job}.`,
    other: (who: string, job: string) => `${who} has answered your estimate for ${job}.`,
  },
  messageHeading: 'Their message:',
  noMessage: 'They did not leave a message.',
  open: 'Open the estimate',
  footer: 'Sent by Q3 Estimates because a customer answered an estimate you sent.',
} as const

type Kind = 'wants_quote' | 'declined' | 'other'
const kindOf = (answer: string): Kind =>
  answer === 'wants_quote' || answer === 'declined' ? answer : 'other'

const escape = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')

/**
 * Round 15: the words for a choice among the three options (the brief's: "<Name> chose Standard:
 * €X. Quote Q-0001 has been sent. Next: take the 10% deposit (€Y) and agree a start date.").
 */
export const CHOICE_COPY = {
  subject: (who: string, option: string, job: string) => `${who} chose ${option}: ${job}`,
  lead: (who: string, option: string, price: string, quote: string) =>
    `${who} chose ${option}: ${price}. Quote ${quote} has been sent.`,
  next: (deposit: string, pct: number | null) =>
    pct === null
      ? `Next: take the deposit (${deposit}) and agree a start date.`
      : `Next: take the ${pct}% deposit (${deposit}) and agree a start date.`,
  noDeposit: 'Next: agree a start date.',
} as const

export function responseEmail(r: ResponseEmail): Mail {
  if (r.answer === 'chose' && r.optionName && r.priceCents != null && r.quoteNumber != null)
    return choiceEmail(r)
  const who = r.customerName?.trim() || COPY.someone
  const job = r.jobTitle?.trim() || COPY.untitled
  const kind = kindOf(r.answer)
  const link = `${APP}/#/estimates/${encodeURIComponent(r.estimateId)}`
  const lead = COPY.lead[kind](who, job)
  const text = [
    lead,
    '',
    r.message ? `${COPY.messageHeading}\n${r.message}` : COPY.noMessage,
    '',
    `${COPY.open}: ${link}`,
    '',
    COPY.footer,
    '',
  ].join('\n')
  const html = `<!doctype html>
<html><body style="font-family: Roboto, Arial, sans-serif; color: #171717; line-height: 1.5">
<p>${escape(lead)}</p>
${
  r.message
    ? `<p style="margin-bottom: 4px">${escape(COPY.messageHeading)}</p>
<p style="white-space: pre-wrap; margin-top: 0; padding: 12px; background: #f5f5f5">${escape(r.message)}</p>`
    : `<p>${escape(COPY.noMessage)}</p>`
}
<p><a href="${escape(link)}" style="color: #000000">${escape(COPY.open)}</a></p>
<p style="color: #555555; font-size: 13px">${escape(COPY.footer)}</p>
</body></html>
`
  return { to: r.to, subject: COPY.subject[kind](who, job), text, html }
}

function choiceEmail(r: ResponseEmail): Mail {
  const who = r.customerName?.trim() || COPY.someone
  const job = r.jobTitle?.trim() || COPY.untitled
  const option = r.optionName!
  const price = `${formatEuro(r.priceCents!)}${r.taxLabel ? `, ${r.taxLabel}` : ''}`
  const quote = formatQuoteNumber(r.quoteNumber!)
  const link = `${APP}/#/estimates/${encodeURIComponent(r.estimateId)}`
  const lead = CHOICE_COPY.lead(who, option, price, quote)
  const next =
    // Round 16: the deposit as the rule states it; no deposit sentence at zero.
    r.depositCents != null && r.depositCents > 0
      ? CHOICE_COPY.next(
          formatEuro(r.depositCents),
          r.depositMode === 'materials' ? null : (r.depositPct ?? 10),
        )
      : CHOICE_COPY.noDeposit
  const text = [
    lead,
    '',
    r.message ? `${COPY.messageHeading}\n${r.message}` : COPY.noMessage,
    '',
    next,
    '',
    `${COPY.open}: ${link}`,
    '',
    COPY.footer,
    '',
  ].join('\n')
  const html = `<!doctype html>
<html><body style="font-family: Roboto, Arial, sans-serif; color: #171717; line-height: 1.5">
<p>${escape(lead)}</p>
${
  r.message
    ? `<p style="margin-bottom: 4px">${escape(COPY.messageHeading)}</p>
<p style="white-space: pre-wrap; margin-top: 0; padding: 12px; background: #f5f5f5">${escape(r.message)}</p>`
    : `<p>${escape(COPY.noMessage)}</p>`
}
<p>${escape(next)}</p>
<p><a href="${escape(link)}" style="color: #000000">${escape(COPY.open)}</a></p>
<p style="color: #555555; font-size: 13px">${escape(COPY.footer)}</p>
</body></html>
`
  return { to: r.to, subject: CHOICE_COPY.subject(who, option, job), text, html }
}

/** Round 14: the words for a quote answer (the reviewer's, review 8 section 3). */
export const QUOTE_COPY = {
  someone: 'Your customer',
  untitled: 'your job',
  subject: {
    accepted: (who: string, job: string) => `${who} accepted your quote for ${job}`,
    declined: (who: string, job: string) => `${who} said no to your quote for ${job}`,
    other: (who: string, job: string) => `${who} answered your quote for ${job}`,
  },
  answer: {
    accepted: (price: string) => `Their answer: I accept the quote (${price}).`,
    declined: (price: string) => `Their answer: no, I won't go ahead (quote ${price}).`,
    other: (price: string) => `They answered your quote (${price}).`,
  },
  next: { accepted: 'Your next step: agree a start date with them.', declined: null, other: null },
  messageHeading: 'Their message:',
  noMessage: 'They did not leave a message.',
  open: 'Open the job',
  footer: 'Sent by Q3 Estimates because a customer answered a quote you sent.',
} as const

type QuoteKind = 'accepted' | 'declined' | 'other'

/** The email for a quote answer: the price may appear (his own figure), never the customer's
 * contact details, and the message never in the subject. */
export function quoteResponseEmail(r: QuoteResponseEmail): Mail {
  const who = r.customerName?.trim() || QUOTE_COPY.someone
  const job = r.jobTitle?.trim() || QUOTE_COPY.untitled
  const kind: QuoteKind = r.answer === 'accepted' || r.answer === 'declined' ? r.answer : 'other'
  const price = `${formatEuro(r.priceCents)}, ${r.taxLabel} · ${formatQuoteNumber(r.quoteNumber)}`
  const link = `${APP}/#/estimates/${encodeURIComponent(r.estimateId)}`
  const answer = QUOTE_COPY.answer[kind](price)
  const next = QUOTE_COPY.next[kind]
  const text = [
    answer,
    '',
    r.message ? `${QUOTE_COPY.messageHeading}\n${r.message}` : QUOTE_COPY.noMessage,
    ...(next ? ['', next] : []),
    '',
    `${QUOTE_COPY.open}: ${link}`,
    '',
    QUOTE_COPY.footer,
    '',
  ].join('\n')
  const html = `<!doctype html>
<html><body style="font-family: Roboto, Arial, sans-serif; color: #171717; line-height: 1.5">
<p>${escape(answer)}</p>
${
  r.message
    ? `<p style="margin-bottom: 4px">${escape(QUOTE_COPY.messageHeading)}</p>
<p style="white-space: pre-wrap; margin-top: 0; padding: 12px; background: #f5f5f5">${escape(r.message)}</p>`
    : `<p>${escape(QUOTE_COPY.noMessage)}</p>`
}
${next ? `<p>${escape(next)}</p>` : ''}
<p><a href="${escape(link)}" style="color: #000000">${escape(QUOTE_COPY.open)}</a></p>
<p style="color: #555555; font-size: 13px">${escape(QUOTE_COPY.footer)}</p>
</body></html>
`
  return { to: r.to, subject: QUOTE_COPY.subject[kind](who, job), text, html }
}
