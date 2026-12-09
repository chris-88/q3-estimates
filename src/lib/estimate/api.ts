// Request and response contracts of the edge functions, shared by the functions (which parse
// requests with them) and the app (which parses responses with them). docs/backend.md describes
// each call. Response readers tolerate fields and codes from newer releases.
import { z } from 'zod'
import { ChannelSchema } from './draft.ts'
import { PublicSnapshotSchema } from './snapshot.ts'

export const MAX_AUDIO_SECONDS = 180
/** The `audio` bucket's upload limit. */
export const MAX_AUDIO_BYTES = 8 * 1024 * 1024
/**
 * The most audio `process` will send for transcription: 3 minutes at 192 kbit/s (24,000 bytes a
 * second). Larger uploads are refused before any provider is paid. Record at 128 kbit/s or less
 * (MediaRecorder `audioBitsPerSecond`) so a full 3 minutes always fits.
 */
export const MAX_AUDIO_BYTES_PER_SECOND = 24_000
export const MAX_AUDIO_PROCESS_BYTES = MAX_AUDIO_SECONDS * MAX_AUDIO_BYTES_PER_SECOND
export const AUDIO_MIME_TYPES = ['audio/webm', 'audio/mp4', 'audio/ogg', 'audio/mpeg', 'audio/wav']

/** 32 random bytes, base64url: 43 characters (256 bits). */
export const TokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/)

/** Every error a function returns, as `{ error: code }` with a non-2xx status. */
export const ERROR_CODES = [
  'method_not_allowed',
  'forbidden_origin',
  'unauthorized',
  'bad_request',
  'too_large',
  'not_found',
  'rate_limited',
  'conflict',
  'allowance_exhausted',
  'ai_failed',
  'not_publishable',
  'price_changed',
  'server_error',
  // Round 2 (additive)
  'insufficient_balance',
  'payments_not_configured',
  'audio_not_available',
  // Round 3 (additive)
  'not_house_member',
  'bridge_unavailable',
  // Round 13 (additive): an answer before the estimate was viewed.
  'not_viewed',
  // Round 20 (additive): Email me a copy.
  'bad_email',
  'email_limit',
  'email_not_sent',
  // Round 15 (additive): three options.
  'not_options',
  'options_estimate',
  // Round 14 (additive): quotes.
  'not_sent',
  'not_for_house',
  'version_changed',
  'quote_sent',
  'quote_expired',
  'quote_answers_off',
] as const
export type ErrorCode = (typeof ERROR_CODES)[number]

/** Read an error body; a code from a newer release is kept as a string, never dropped. */
export const ErrorBodySchema = z.looseObject({ error: z.string() })

// ---------------------------------------------------------------------------------------------
// process (trader)
// ---------------------------------------------------------------------------------------------

export const ProcessRequestSchema = z.object({
  estimateId: z.uuid(),
  /** A fresh UUID per tap of "Process"; a retry with the same one is free and returns the same. */
  operationId: z.uuid(),
  input: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('text'), text: z.string().trim().min(1).max(20_000) }),
    z.object({
      kind: z.literal('audio'),
      /** The object already uploaded to the `audio` bucket: `<owner_id>/<estimate_id>/<file>`. */
      path: z.string().min(1).max(300),
      durationSeconds: z.number().positive().max(MAX_AUDIO_SECONDS),
    }),
  ]),
})
export type ProcessRequest = z.infer<typeof ProcessRequestSchema>

const ItemSchema = z.object({
  id: z.string(),
  text: z.string(),
  confirmed: z.boolean(),
  source: z.string(),
})

export const DraftSuggestionsSchema = z.looseObject({
  title: z.string().nullable(),
  customerName: z.string().nullable(),
  jobAddress: z.string().nullable(),
  inclusions: z.array(ItemSchema),
  exclusions: z.array(ItemSchema),
  assumptions: z.array(ItemSchema),
  customerSupplied: z.array(ItemSchema),
  figures: z.looseObject({
    materialsCents: z.number().nullable(),
    days: z.number().nullable(),
    labourCents: z.number().nullable(),
    statedTotalCents: z.number().nullable(),
  }),
  reviewFlags: z.array(z.string()),
})

/**
 * 200 responses. `ai_not_configured`: no AI keys on the server; the trader completes the estimate
 * by hand and nothing is recorded. `processed` may be a replay of an earlier operation.
 */
export const ProcessResponseSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('processed'),
    operationId: z.string(),
    suggestions: DraftSuggestionsSchema,
    /** Free processed drafts left before a top-up is needed. */
    freeDraftsRemaining: z.number().int(),
  }),
  z.object({ status: z.literal('ai_not_configured') }),
])
export type ProcessResponse = z.infer<typeof ProcessResponseSchema>

// ---------------------------------------------------------------------------------------------
// publish (trader)
// ---------------------------------------------------------------------------------------------

export const PublishRequestSchema = z.object({
  estimateId: z.uuid(),
  /** One per tap of "Share"; a retry with the same key re-issues the link of that version. */
  idempotencyKey: z.uuid(),
  /** The range the trader saw and confirmed; the server recomputes and must agree. */
  confirmedLowerCents: z.number().int().min(0),
  confirmedUpperCents: z.number().int().min(0),
  channel: ChannelSchema,
})
export type PublishRequest = z.infer<typeof PublishRequestSchema>

export const PublishResponseSchema = z.object({
  status: z.literal('published'),
  versionId: z.string(),
  versionNumber: z.number().int(),
  /** Shown once: only the token's hash is stored. */
  url: z.url(),
  expiresAt: z.string(),
  /** Usage held against the balance for this version, micro-euro (0 when free). Round 2. */
  reservedMicros: z.number().int().optional(),
})
export type PublishResponse = z.infer<typeof PublishResponseSchema>

/**
 * 402 body: the available balance does not cover the estimate's usage. Nothing was published.
 * Amounts in micro-euro (1 EUR = 1,000,000).
 */
export const InsufficientBalanceSchema = z.looseObject({
  error: z.literal('insufficient_balance'),
  requiredMicros: z.number().int(),
  availableMicros: z.number().int(),
  shortfallMicros: z.number().int(),
})

/** 422 body: `{ error: 'not_publishable', missing: [{ code, priceErrors? }] }`. */
export const NotPublishableSchema = z.object({
  error: z.literal('not_publishable'),
  missing: z.array(z.looseObject({ code: z.string() })),
})

/** 409 body: the server's own figures differ from what the trader confirmed. */
export const PriceChangedSchema = z.object({
  error: z.literal('price_changed'),
  lowerCents: z.number().int(),
  upperCents: z.number().int(),
})

// ---------------------------------------------------------------------------------------------
// checkout (trader). Round 2.
// ---------------------------------------------------------------------------------------------

/** The only product is the founding pack; its price is fixed on the server. */
export const CheckoutRequestSchema = z.object({
  product: z.literal('founding_pack').default('founding_pack'),
})

export const CheckoutResponseSchema = z.discriminatedUnion('status', [
  /** Open `url` (Stripe's hosted page). Credit arrives only from the verified webhook. */
  z.object({ status: z.literal('checkout_created'), orderId: z.string(), url: z.url() }),
  /** Sales are off or Stripe is not set up: hide or disable top-up. */
  z.object({ status: z.literal('payments_not_configured') }),
])
export type CheckoutResponse = z.infer<typeof CheckoutResponseSchema>

// ---------------------------------------------------------------------------------------------
// credit_summary RPC (trader). Round 2. Amounts in micro-euro (formatMicros to show them).
// ---------------------------------------------------------------------------------------------

const micros = z.number().int()

export const EstimateUsageSchema = z.looseObject({
  estimateId: z.string(),
  /** Within the free allowance: never charged. */
  free: z.boolean(),
  usageMicros: micros,
  unbilledMicros: micros,
  reservedMicros: micros,
  settledMicros: micros,
  operations: z.number().int(),
  /** Round 5: the estimate's footing once sent: 'free', 'house' or 'paid' (open set). */
  billing: z.string().nullable().optional(),
  /**
   * Round 5: 'not_sent', 'free', 'house', 'held' (€1 held, charged when the customer opens it),
   * 'charged', or 'not_held' (sent, hold released by revoke or expiry). Open set.
   */
  charge: z.string().optional(),
})

export const CreditSummarySchema = z.looseObject({
  balanceMicros: micros,
  reservedMicros: micros,
  availableMicros: micros,
  freeDraftLimit: z.number().int(),
  freeDraftsRemaining: z.number().int(),
  freeAllowanceApplies: z.boolean(),
  tariffVersion: z.string().nullable(),
  tariffApproved: z.boolean().nullable(),
  /** Round 5: the price of one delivered estimate (1,000,000 = €1). */
  pricePerEstimateMicros: micros.optional(),
  /** Round 5: whole estimates the available balance covers (null when the price is 0). */
  estimatesCovered: z.number().int().nullable().optional(),
  /**
   * Round 17: the level straight after the last top-up (null before any): `estimatesCoveredAfter`
   * is the free estimates left then plus what the credit then covered at today's price (so,
   * unlike estimatesCovered, it includes free ones; compare it with freeDraftsRemaining +
   * estimatesCovered). A record of that moment; cap the ring at full.
   */
  lastTopUp: z
    .looseObject({
      at: z.string(),
      estimatesCoveredAfter: z.number().int(),
      freeLeftAfter: z.number().int().optional(),
      availableMicrosAfter: z.number().optional(),
    })
    .nullable()
    .optional(),
  // `salesEnabled` (boolean, round 4) passes through this loose schema untyped: the app already
  // reads it as boolean | null (absent on an older server), so it is not declared here.
  /** One entry per estimate with processed usage, newest first. A malformed entry is dropped. */
  estimates: z.array(z.unknown()).transform((items) =>
    items.flatMap((item) => {
      const parsed = EstimateUsageSchema.safeParse(item)
      return parsed.success ? [parsed.data] : []
    }),
  ),
})
export type CreditSummary = z.infer<typeof CreditSummarySchema>

// ---------------------------------------------------------------------------------------------
// house-status and enquiry-prefill (round 3: house mode)
// ---------------------------------------------------------------------------------------------

export const HouseStatusResponseSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('house'),
    house: z.object({
      name: z.string(),
      phone: z.string().nullable(),
      email: z.string().nullable(),
    }),
    /** When the booking system last confirmed it (ISO). */
    confirmedAt: z.string(),
    /** True when the booking system could not be asked and the last answer (under 24 h) stands. */
    stale: z.boolean(),
    /** Round 6: a Q3 admin, who may open the tradesmen list. Absent (older server) means no. */
    admin: z.boolean().optional(),
  }),
  z.object({ status: z.literal('not_house') }),
])
export type HouseStatusResponse = z.infer<typeof HouseStatusResponseSchema>

export const EnquiryPrefillRequestSchema = z.object({ enquiryId: z.uuid() })

/** What the booking system knows about the enquiry; every field may be null. Nothing is stored. */
export const EnquiryPrefillSchema = z.looseObject({
  customerName: z.string().nullable(),
  area: z.string().nullable(),
  projectType: z.string().nullable(),
  description: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
})
export type EnquiryPrefill = z.infer<typeof EnquiryPrefillSchema>

export const EnquiryPrefillResponseSchema = z.object({
  status: z.literal('prefill'),
  enquiry: EnquiryPrefillSchema,
})

// ---------------------------------------------------------------------------------------------
// revoke (trader)
// ---------------------------------------------------------------------------------------------

export const RevokeRequestSchema = z.object({ estimateId: z.uuid() })
export const RevokeResponseSchema = z.object({
  status: z.literal('revoked'),
  revokedLinks: z.number().int(),
})

// ---------------------------------------------------------------------------------------------
// public-estimate and public-estimate-view (customer, anon key only)
// ---------------------------------------------------------------------------------------------

export const PublicRequestSchema = z.object({ token: TokenSchema })

/**
 * Invalid, expired and revoked tokens all look exactly like this. Round 13d: `public-estimate` adds
 * `answered` only for a withdrawn, expired or replaced link that holds an answer (the answer,
 * when, and the sender's contact); never for an unknown token or an unanswered link.
 */
export const NotAvailableSchema = z.object({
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
})

/** Before the customer taps "View estimate": the sender only, no scope, no price. */
export const PublicLandingSchema = z.object({
  status: z.literal('available'),
  business: z.object({
    name: z.string(),
    logoUrl: z.string().nullable(),
    initials: z.string().nullable(),
  }),
  /** Round 3: sent by Q3 Interiors staff; show the bundled wordmark. */
  house: z.literal(true).optional(),
  /** Round 13: the customer's answer for this link, if given (null or absent: none yet). */
  response: z
    .object({ answer: z.string(), message: z.string().nullable(), answeredAt: z.string() })
    .nullable()
    .optional(),
  /** Round 14: a quote exists for this job: open it with public-quote { estimateToken }. */
  quote: z.object({ quoteNumber: z.string(), sentAt: z.string() }).optional(),
})

export const PublicEstimateResponseSchema = z.discriminatedUnion('status', [
  PublicLandingSchema,
  NotAvailableSchema,
])
export type PublicEstimateResponse = z.infer<typeof PublicEstimateResponseSchema>

/** After the tap: the evidence is recorded (once) and the snapshot returned. */
export const PublicViewResponseSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('viewed'),
    estimate: PublicSnapshotSchema,
    /** Round 13: the customer's answer for this link, if given (null or absent: none yet). */
    response: z
      .object({ answer: z.string(), message: z.string().nullable(), answeredAt: z.string() })
      .nullable()
      .optional(),
    /** Round 13d: the latest answer on an earlier version of this estimate (no message). */
    earlierResponse: z.object({ answer: z.string(), answeredAt: z.string() }).optional(),
    /** Round 14: a quote exists for this job: open it with public-quote { estimateToken }. */
    quote: z.object({ quoteNumber: z.string(), sentAt: z.string() }).optional(),
    /** Round 15: 'options' when the customer picks one of three (absent or 'range': as before). */
    presentation: z.string().optional(),
    /** Round 16: the deposit rule (`mode` 'percent' with `pct`, or 'materials' with null). */
    depositRule: z.object({ mode: z.string(), pct: z.number().nullable() }).optional(),
    /** Round 15: the three options (PublicOptionSchema), only with presentation 'options'. */
    options: z
      .array(
        z.looseObject({
          key: z.string(),
          name: z.string(),
          summary: z.string(),
          points: z.array(z.string()),
          priceCents: z.number(),
          /**
           * Round 15c: the deposit a pick of this option states. Round 16: under the estimate's
           * rule (`depositRule`); `pct` is null for the materials rule, and 0% gives 0.
           */
          deposit: z.object({ pct: z.number().nullable(), cents: z.number() }).optional(),
          /** Round 17: the payment plan for this option (null on versions from before). */
          plan: z
            .object({
              version: z.string(),
              lines: z.array(z.object({ key: z.string(), cents: z.number() })),
            })
            .nullable()
            .optional(),
        }),
      )
      .optional(),
  }),
  NotAvailableSchema,
])
export type PublicViewResponse = z.infer<typeof PublicViewResponseSchema>
