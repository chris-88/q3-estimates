// The email to the tradesman when a customer answers an estimate (round 13). The words live in
// COPY so the reviewer can reword them in one place; the message is the customer's own plain text,
// escaped in the HTML and never turned into a link.
import type { ResponseEmail } from './types.ts'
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

export function responseEmail(r: ResponseEmail): Mail {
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
