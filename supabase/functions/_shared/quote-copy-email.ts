// "Email me a copy" (round 20; vault q3-estimates-three-options-brief v1.6.0, q3-ux-review-10 mock
// panel 4): the whole quote, from the stored quote only, in plain text with a simple HTML twin.
// The words live in COPY_EMAIL, worded as the customer's page words them.
import { formatEuro, formatEuroWhole } from '../_lib/pricing/index.ts'
import type { QuoteSnapshot } from '../_lib/estimate/index.ts'
import type { Mail } from './smtp.ts'

export type QuoteCopy = {
  snapshot: QuoteSnapshot
  quoteNumber: string
  option: { key: string; name: string; summary: string; points: string[] } | null
  deposit: { pct: number | null; cents: number } | null
  paymentPlan: { lines: { key: string; cents: number }[] } | null
  /** The e.q3interiors.ie link of the token the copy was asked for with. */
  link: string
  /** Round 21: job progress (YYYY-MM-DD), when the tradesman has set it. */
  depositTakenOn?: string | null
  startDate?: string | null
}

const money = (cents: number) => (cents % 100 === 0 ? formatEuroWhole(cents) : formatEuro(cents))

export const COPY_EMAIL = {
  fromName: (business: string) => `${business} via Q3`,
  subject: (business: string, job: string) => `Your quote from ${business}: ${job}`,
  intro: (number: string, business: string) => `Here is your quote ${number} from ${business}.`,
  goodUntil: (date: string) => `Good until ${date}`,
  depositPct: (pct: number, amount: string, business: string) =>
    `A ${pct}% deposit of ${amount} is required to get a start date. ${business} will be in touch to arrange it.`,
  depositAmount: (amount: string, business: string) =>
    `A deposit of ${amount} is required to get a start date. ${business} will be in touch to arrange it.`,
  noDeposit: (business: string) => `${business} will be in touch to agree a start date.`,
  planHeading: "How you'd pay",
  planLine: {
    deposit: 'Deposit to get a start date',
    halfway: 'Halfway through the job',
    completion: 'When the job is finished',
    balance: 'When the job is finished',
  } as Record<string, string>,
  included: "What's included",
  notIncluded: 'Not included',
  noneSpecified: 'None specified',
  means: (option: string) => `${option} means`,
  note: (business: string) => `A note from ${business}`,
  online: 'See it online:',
  depositTaken: (business: string, amount: string, day: string) =>
    `${business} has marked your deposit of ${amount} as received on ${day}.`,
  startDate: (date: string) => `Start date: ${date}.`,
} as const

/** One line for a header: no line breaks or control characters. */
export const oneLine = (text: string) =>
  [...text]
    .map((c) => ((c.codePointAt(0) ?? 0) < 32 || c === '\u007f' ? ' ' : c))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()

const escape = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')

/** "Fri 8 Jan 2027" from YYYY-MM-DD. */
export function longDate(isoDate: string): string {
  const d = new Date(`${isoDate}T12:00:00Z`)
  const day = d.toLocaleDateString('en-IE', { weekday: 'short', timeZone: 'UTC' })
  const month = d.toLocaleDateString('en-IE', { month: 'short', timeZone: 'UTC' })
  return `${day} ${d.getUTCDate()} ${month} ${d.getUTCFullYear()}`
}

/** "9 Dec" from YYYY-MM-DD. */
export function shortDate(isoDate: string): string {
  const d = new Date(`${isoDate}T12:00:00Z`)
  return `${d.getUTCDate()} ${d.toLocaleDateString('en-IE', { month: 'short', timeZone: 'UTC' })}`
}

type Block = { heading?: string; lines: string[]; list?: boolean }

export function quoteCopyEmail(to: string, q: QuoteCopy): Mail {
  const s = q.snapshot
  const business = oneLine(s.business.name)
  const job = oneLine(s.jobTitle)
  const blocks: Block[] = [
    { lines: [COPY_EMAIL.intro(q.quoteNumber, business)] },
    {
      lines: [
        q.option ? `${job}, ${q.option.name}` : job,
        `${money(s.priceCents)}, ${s.taxLabel}`,
        COPY_EMAIL.goodUntil(longDate(s.validUntil)),
      ],
    },
  ]
  if (q.deposit) {
    const amount = money(q.deposit.cents)
    blocks.push({
      lines: [
        q.deposit.cents === 0
          ? COPY_EMAIL.noDeposit(business)
          : q.deposit.pct === null
            ? COPY_EMAIL.depositAmount(amount, business)
            : COPY_EMAIL.depositPct(q.deposit.pct, amount, business),
      ],
    })
  }
  if (q.paymentPlan && q.paymentPlan.lines.length > 0)
    blocks.push({
      heading: COPY_EMAIL.planHeading,
      list: true,
      lines: q.paymentPlan.lines.map(
        (l) => `${COPY_EMAIL.planLine[l.key] ?? 'Payment'}: ${money(l.cents)}`,
      ),
    })
  const progress = [
    ...(q.depositTakenOn && q.deposit && q.deposit.cents > 0
      ? [COPY_EMAIL.depositTaken(business, money(q.deposit.cents), shortDate(q.depositTakenOn))]
      : []),
    ...(q.startDate ? [COPY_EMAIL.startDate(longDate(q.startDate))] : []),
  ]
  if (progress.length > 0) blocks.push({ lines: progress })
  blocks.push({ heading: COPY_EMAIL.included, list: true, lines: s.inclusions })
  blocks.push({
    heading: COPY_EMAIL.notIncluded,
    list: s.exclusions.length > 0,
    lines: s.exclusions.length > 0 ? s.exclusions : [COPY_EMAIL.noneSpecified],
  })
  if (q.option)
    blocks.push({
      heading: COPY_EMAIL.means(q.option.name),
      list: true,
      lines: [q.option.summary, ...q.option.points].filter((t) => t.trim().length > 0),
    })
  if (s.note) blocks.push({ heading: COPY_EMAIL.note(business), lines: [s.note] })
  blocks.push({ lines: [`${COPY_EMAIL.online} ${q.link}`] })
  const contact = [s.business.phone, s.business.email].filter((v): v is string => Boolean(v))
  blocks.push({ lines: [business, ...(contact.length ? [contact.join(' · ')] : [])] })

  const text =
    blocks
      .map((b) =>
        [...(b.heading ? [b.heading] : []), ...b.lines.map((l) => (b.list ? `- ${l}` : l))].join(
          '\n',
        ),
      )
      .join('\n\n') + '\n'
  const html = `<!doctype html>
<html><body style="font-family: Roboto, Arial, sans-serif; color: #171717; line-height: 1.5">
${blocks
  .map((b) => {
    const heading = b.heading
      ? `<p style="margin: 16px 0 4px; font-weight: 500">${escape(b.heading)}</p>`
      : ''
    const body = b.list
      ? `<ul style="margin: 0; padding-left: 20px">${b.lines.map((l) => `<li>${escape(l)}</li>`).join('')}</ul>`
      : b.lines
          .map((l) => `<p style="margin: 0 0 4px; white-space: pre-wrap">${escape(l)}</p>`)
          .join('')
    return `<div style="margin-bottom: 12px">${heading}${body}</div>`
  })
  .join('\n')}
</body></html>
`
  const replyTo = s.business.email ?? null
  return {
    to,
    subject: oneLine(COPY_EMAIL.subject(business, job)),
    text,
    html,
    fromName: oneLine(COPY_EMAIL.fromName(business)),
    replyTo,
  }
}
