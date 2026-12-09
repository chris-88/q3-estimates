// Quotes (round 14; vault q3-estimates-quote-brief v1.1.0, q3-ux-review-8-quote). After an
// estimate the tradesman sends one exact price; the customer accepts it or says no. A quote
// belongs to an estimate (one job); each send is an immutable version with its own link, and a
// later version replaces the earlier link. Quotes cost nothing. Not for Q3's own estimates.
// Shared by the app and the functions.
import { z } from 'zod'
import { ChannelSchema } from './draft.ts'
import { TokenSchema } from './api.ts'
import { cleanResponseMessage, CustomerResponseSchema } from './response.ts'

export const QUOTE_STATES = [
  'sent',
  'viewed',
  'accepted',
  'declined',
  'expired',
  'withdrawn',
] as const
export type QuoteState = (typeof QUOTE_STATES)[number]

/** Trader-facing chip words (the reviewer's); one from a newer release reads "Quote updated". */
export const QUOTE_STATE_LABELS: Record<QuoteState | 'unknown', string> = {
  sent: 'Quote sent',
  viewed: 'Quote viewed',
  accepted: 'Quote accepted',
  declined: 'Quote declined',
  expired: 'Quote expired',
  withdrawn: 'Quote withdrawn',
  unknown: 'Quote updated',
}

export function parseQuoteState(value: unknown): QuoteState | 'unknown' {
  return typeof value === 'string' && (QUOTE_STATES as readonly string[]).includes(value)
    ? (value as QuoteState)
    : 'unknown'
}

export const quoteStateLabel = (value: unknown) => QUOTE_STATE_LABELS[parseQuoteState(value)]

/** The customer's answers to a quote (the estimate's are wants_quote / declined). */
export const QUOTE_ANSWERS = ['accepted', 'declined'] as const
export type QuoteAnswer = (typeof QUOTE_ANSWERS)[number]

export const QUOTE_NOTE_MAX = 600
export const QUOTE_DEFAULT_VALID_DAYS = 30
export const QUOTE_MAX_VALID_DAYS = 365
export const QUOTE_MAX_CENTS = 1_000_000_000

/** Q-0001: the per-business running number as both sides see it. */
export function formatQuoteNumber(n: number): string {
  return `Q-${String(n).padStart(4, '0')}`
}

const line = z.string().trim().min(1).max(500)

/** The scope on the quote: seeded from the estimate as sent, editable before sending. */
export const QuoteScopeSchema = z.object({
  inclusions: z.array(line).min(1).max(50),
  exclusions: z.array(line).max(50),
  exclusionsNoneSpecified: z.boolean(),
})
export type QuoteScope = z.infer<typeof QuoteScopeSchema>

const isoDate = z.iso.date()

/**
 * POST quote-publish (signed in). `estimateVersionId` is the sent estimate version the screen
 * showed (a later revision answers 409 version_changed). The price is one typed number in cents;
 * with "VAT included" it is the price including VAT. `validUntil` defaults to 30 days from today
 * (Europe/Dublin). `scope` defaults to the estimate's sent scope. One idempotency key per attempt.
 */
export const QuotePublishRequestSchema = z.object({
  estimateId: z.uuid(),
  estimateVersionId: z.uuid(),
  idempotencyKey: z.uuid(),
  priceCents: z.number().int().min(1).max(QUOTE_MAX_CENTS),
  validUntil: isoDate.optional(),
  scope: QuoteScopeSchema.optional(),
  note: z
    .string()
    .max(4000)
    .nullable()
    .optional()
    .transform(cleanResponseMessage)
    .refine((n) => n === null || [...n].length <= QUOTE_NOTE_MAX, { message: 'too_long' }),
  channel: ChannelSchema,
})
export type QuotePublishRequest = z.input<typeof QuotePublishRequestSchema>

export const QuotePublishResponseSchema = z.object({
  status: z.literal('published'),
  quoteNumber: z.string(),
  versionNumber: z.number().int(),
  /** https://e.q3interiors.ie/<token>, shown once (only the hash is stored). */
  url: z.url(),
  validUntil: z.string(),
})
export type QuotePublishResponse = z.infer<typeof QuotePublishResponseSchema>

/** The customer-facing allowlist stored with each quote version (never recalculated). */
export const QuoteSnapshotSchema = z.strictObject({
  schemaVersion: z.literal(1),
  business: z.strictObject({
    name: z.string().min(1).max(120),
    logoUrl: z.url().nullable(),
    initials: z.string().max(3).nullable(),
    phone: z.string().max(40).nullable(),
    email: z.string().max(254).nullable(),
  }),
  jobTitle: z.string().min(1).max(120),
  priceCents: z.number().int().min(1).max(QUOTE_MAX_CENTS),
  taxLabel: z.string().min(1).max(60),
  inclusions: z.array(z.string()).min(1),
  exclusions: z.array(z.string()),
  exclusionsNoneSpecified: z.boolean(),
  note: z.string().nullable(),
  /** YYYY-MM-DD, Europe/Dublin. */
  validUntil: isoDate,
  quotedOn: isoDate,
  /** The day the estimate it follows was sent. */
  estimateDate: isoDate,
})
export type QuoteSnapshot = z.infer<typeof QuoteSnapshotSchema>

/** By the quote's own token, or by the estimate's token (its "Open the quote" block). */
export const PublicQuoteRequestSchema = z.union([
  z.object({ token: TokenSchema }),
  z.object({ estimateToken: TokenSchema }),
])

const ContactSchema = z.object({
  name: z.string(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  initials: z.string().nullable(),
  logoUrl: z.string().nullable(),
})

/**
 * POST public-quote (anon key). The first read of a live quote counts as the view (no tap).
 * `quote`: the price and scope as sent. `expired`: past its good-until date (contact, number and
 * date, never the price). `not_available`: unknown, withdrawn or replaced (with `answered` when
 * that link was answered). Unknown fields are ignored by older readers.
 */
export const PublicQuoteResponseSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('quote'),
    quote: QuoteSnapshotSchema.extend({
      quoteNumber: z.string(),
      versionNumber: z.number().int(),
      sentAt: z.string(),
    }),
    response: CustomerResponseSchema.nullable(),
    /** False when answers are switched off (Q3E_QUOTE_ACCEPT_ENABLED=false): show no buttons. */
    answersEnabled: z.boolean(),
    /** Round 15c: `customer_choice` for a quote sent by a pick among options, else `trader`. */
    origin: z.string().optional(),
    /** Round 15c: the option a customer's pick carried, and the deposit stated on it. */
    option: z
      .looseObject({
        key: z.string(),
        name: z.string(),
        summary: z.string(),
        points: z.array(z.string()),
      })
      .nullable()
      .optional(),
    deposit: z.object({ pct: z.number().nullable(), cents: z.number() }).nullable().optional(),
    /** Round 17: the payment plan (null on hand quotes and quotes from before). */
    paymentPlan: z
      .object({
        version: z.string(),
        lines: z.array(z.object({ key: z.string(), cents: z.number() })),
      })
      .nullable()
      .optional(),
    /** Round 16: the rule the deposit follows (null without a deposit, as on a hand quote). */
    depositRule: z.object({ mode: z.string(), pct: z.number().nullable() }).nullable().optional(),
    /** Round 21: the day the tradesman marked the deposit taken, and the start date (YYYY-MM-DD). */
    depositTakenOn: z.string().nullable().optional(),
    startDate: z.string().nullable().optional(),
  }),
  z.object({
    status: z.literal('expired'),
    quoteNumber: z.string(),
    validUntil: z.string(),
    business: ContactSchema,
    response: CustomerResponseSchema.nullable(),
  }),
  z.object({
    status: z.literal('not_available'),
    answered: z
      .object({
        answer: z.string(),
        answeredAt: z.string(),
        business: z.object({
          name: z.string(),
          phone: z.string().nullable(),
          email: z.string().nullable(),
        }),
      })
      .optional(),
  }),
])
export type PublicQuoteResponse = z.infer<typeof PublicQuoteResponseSchema>

/** POST public-quote-respond (anon key): by either token, as public-quote. */
export const PublicQuoteRespondRequestSchema = z
  .object({
    token: TokenSchema.optional(),
    estimateToken: TokenSchema.optional(),
    answer: z.enum(QUOTE_ANSWERS),
    message: z
      .string()
      .max(4000)
      .nullable()
      .optional()
      .transform(cleanResponseMessage)
      .refine((m) => m === null || [...m].length <= 500, { message: 'too_long' }),
  })
  .refine((r) => Boolean(r.token) !== Boolean(r.estimateToken), { message: 'one_token' })

/** 200: the stored answer (also for the same answer again). */
export const PublicQuoteRespondResponseSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('answered'), response: CustomerResponseSchema }),
  z.object({ status: z.literal('not_available') }),
])

/** A row of quote_summaries() (signed in): the latest quote per job. Loose; state is open. */
export const QuoteSummaryRowSchema = z.looseObject({
  estimate_id: z.string(),
  quote_number: z.string(),
  version_number: z.number(),
  price_cents: z.union([z.number(), z.string()]).transform(Number),
  tax_label: z.string(),
  valid_until: z.string(),
  sent_at: z.string(),
  viewed_at: z.string().nullable(),
  state: z.string(),
  response_id: z.string().nullable(),
  answer: z.string().nullable(),
  message: z.string().nullable(),
  answered_at: z.string().nullable(),
  seen_at: z.string().nullable(),
  /** Round 21 (absent from an older server). */
  deposit_taken_on: z.string().nullable().optional(),
  start_date: z.string().nullable().optional(),
})
export type QuoteSummaryRow = z.infer<typeof QuoteSummaryRowSchema>

/** On the estimate's own public answers once a quote exists (no second token). */
export const EstimateQuoteNoticeSchema = z.object({ quoteNumber: z.string(), sentAt: z.string() })

/** Round 20: "Email me a copy" sends per quote link, in all. */
export const QUOTE_EMAIL_LIMIT = 3

/** An address the copy can go to: one plain address, no spaces, quotes or angle brackets. */
export const CopyEmailSchema = z
  .string()
  .trim()
  .max(254)
  .regex(/^[^\s<>"'(),;:\\@]+@[^\s<>"'(),;:\\@]+\.[^\s<>"'(),;:\\@]+$/)

/** POST public-quote-email (anon key): by the quote's token or the estimate's, and the address. */
export const PublicQuoteEmailRequestSchema = z.union([
  z.object({ token: TokenSchema, email: CopyEmailSchema }),
  z.object({ estimateToken: TokenSchema, email: CopyEmailSchema }),
])

/** 200: the relay accepted it; `maskedEmail` for "Sent to a••••@gmail.com". */
export const PublicQuoteEmailResponseSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('sent'), maskedEmail: z.string() }),
  z.object({ status: z.literal('not_available') }),
])

/** "a••••@gmail.com": the first letter, four dots and the domain. */
export function maskEmail(address: string): string {
  const at = address.lastIndexOf('@')
  if (at < 1) return '••••'
  return `${address[0]}••••${address.slice(at)}`
}

/** Round 21: the answer of mark_deposit_taken, unmark_deposit_taken and set_start_date. */
export const JOB_PROGRESS_RESULTS = [
  'ok',
  'no_quote',
  'not_agreed',
  'no_deposit',
  'past_date',
] as const
export const JobProgressResultSchema = z.looseObject({
  /** Open: a refusal this build does not know reads as not done. */
  result: z.string(),
  deposit_taken_on: z.string().nullable(),
  start_date: z.string().nullable(),
})
export type JobProgressResult = z.infer<typeof JobProgressResultSchema>
