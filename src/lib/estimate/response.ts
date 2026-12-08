// The customer's answer to an estimate (round 13; vault q3-estimates-customer-response-brief,
// v1.1.0). After viewing, the customer says they would like a quote (`wants_quote`: a request for a
// firm quote, never an acceptance of the price or a booking) or that they do not want to go ahead
// (`declined`), with an optional short message. One answer per link, final. Shared by the app and
// the `public-estimate-respond` function.
import { z } from 'zod'
import { TokenSchema } from './api.ts'

export const RESPONSE_ANSWERS = ['wants_quote', 'declined'] as const
export type ResponseAnswer = (typeof RESPONSE_ANSWERS)[number]

/** The longest message kept, in characters, after cleaning. */
export const RESPONSE_MESSAGE_MAX = 500

/** Trader-facing words for each answer (the reviewer may reword them here). */
export const RESPONSE_LABELS: Record<ResponseAnswer | 'unknown', string> = {
  wants_quote: 'Wants a quote',
  declined: 'Said no',
  unknown: 'Answered',
}

/** The label for a stored answer; one from a newer release reads "Answered". */
/**
 * The label for a stored answer; one from a newer release reads "Answered". Round 15: a choice
 * among three options (`chose`) reads "Chose <option name>" from the stored name, or "Chose an
 * option" when the name is missing.
 */
export function responseLabel(answer: unknown, optionName?: string | null): string {
  if (answer === 'chose') {
    const name = typeof optionName === 'string' ? optionName.trim() : ''
    return name ? `Chose ${name}` : 'Chose an option'
  }
  return typeof answer === 'string' && (RESPONSE_ANSWERS as readonly string[]).includes(answer)
    ? RESPONSE_LABELS[answer as ResponseAnswer]
    : RESPONSE_LABELS.unknown
}

// Control characters other than the line break, and the bidirectional overrides that can make
// plain text read differently from what is stored.
function unwanted(code: number): boolean {
  return (
    (code <= 0x1f && code !== 0x0a) ||
    (code >= 0x7f && code <= 0x9f) ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  )
}

/**
 * The message as stored: line breaks normalised to \n, control characters removed, at most two
 * blank lines in a row, trimmed. Empty (or not a string) is null. Length is checked separately.
 */
export function cleanResponseMessage(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const text = [...raw.replace(/\r\n?/g, '\n')]
    .filter((c) => !unwanted(c.codePointAt(0) ?? 0))
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return text.length > 0 ? text : null
}

/** POST public-estimate-respond (anon key). The message is cleaned, then must fit in 500. */
export const PublicRespondRequestSchema = z.object({
  token: TokenSchema,
  answer: z.enum(RESPONSE_ANSWERS),
  message: z
    .string()
    .max(4000)
    .nullable()
    .optional()
    .transform(cleanResponseMessage)
    .refine((m) => m === null || [...m].length <= RESPONSE_MESSAGE_MAX, {
      message: 'too_long',
    }),
})
export type PublicRespondRequest = z.input<typeof PublicRespondRequestSchema>

/** A stored answer as the customer page and the tradesman's screens read it. `answer` is open. */
export const CustomerResponseSchema = z.object({
  answer: z.string(),
  message: z.string().nullable(),
  answeredAt: z.string(),
})
export type CustomerResponse = z.infer<typeof CustomerResponseSchema>

/** 200: the stored answer (also for the same answer sent again). */
export const PublicRespondResponseSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('answered'), response: CustomerResponseSchema }),
  z.object({ status: z.literal('not_available') }),
])
export type PublicRespondResponse = z.infer<typeof PublicRespondResponseSchema>

/** 409 `conflict`: a different answer was already given for this link; the stored one. */
export const RespondConflictSchema = z.object({
  error: z.literal('conflict'),
  response: CustomerResponseSchema,
})

/**
 * A row of `estimate_responses` as the trader reads it (PostgREST, owner only). Loose: columns
 * from a newer release are kept, and `answer` is any string (use responseLabel).
 */
export const EstimateResponseRowSchema = z.looseObject({
  id: z.string(),
  estimate_id: z.string(),
  version_id: z.string(),
  answer: z.string(),
  message: z.string().nullable(),
  answered_at: z.string(),
  seen_at: z.string().nullable(),
})
export type EstimateResponseRow = z.infer<typeof EstimateResponseRowSchema>
