// Three options on an estimate (round 15; vault q3-estimates-three-options-brief and
// q3-ux-review-9-three-options). The words (names, summaries, points) come from the reviewer's
// copy per trade (option-copy.data.ts), may be picked from any trade and edited per estimate
// before sending, and are stored with the version exactly as sent. Prices come from
// src/lib/pricing/options.ts. Shared by the app and the functions.
import { z } from 'zod'
import {
  DEFAULT_DEPOSIT_RULE,
  depositFor,
  OPTION_KEYS,
  paymentPlan,
  type PaymentPlan,
  OPTION_RULE_VERSION,
  OPTION_UPLIFT_PCT,
  optionPrices,
  type DepositRule,
  type OptionDeposit,
  type OptionKey,
} from '../pricing/index.ts'
import { PublishRequestSchema, TokenSchema } from './api.ts'
import { OPTION_COPY_DATA } from './option-copy.data.ts'
import { cleanResponseMessage, CustomerResponseSchema } from './response.ts'

export { OPTION_KEYS, type OptionKey }

export const OPTION_COPY_VERSION: string = OPTION_COPY_DATA.version

/** Caps on the words as sent (the reviewer's copy keeps summaries to 64, points to 70, 2 or 3). */
export const OPTION_NAME_MAX = 40
export const OPTION_SUMMARY_MAX = 140
export const OPTION_POINT_MAX = 140
export const OPTION_POINTS_MAX = 5

export type OptionWords = { key: OptionKey; name: string; summary: string; points: string[] }

type CopyEntry = { summary: string; points: readonly string[] }
const TRADES_COPY = OPTION_COPY_DATA.trades as Record<string, Record<OptionKey, CopyEntry>>

/** The copy keys there are: every trade, `other` and `general`. */
export const OPTION_COPY_TRADES = Object.keys(TRADES_COPY)

/** The trade key the words come from: the given one when the copy has it, else `general`. */
export function optionCopyTrade(trade: string | null | undefined): string {
  return trade && trade in TRADES_COPY ? trade : 'general'
}

/** The three options' words from a trade's copy (`general` when unknown or none). */
export function defaultOptionWords(trade: string | null | undefined): OptionWords[] {
  const copy = TRADES_COPY[optionCopyTrade(trade)]!
  const names = OPTION_COPY_DATA.names as Record<OptionKey, string>
  return OPTION_KEYS.map((key) => ({
    key,
    name: names[key],
    summary: copy[key].summary,
    points: [...copy[key].points],
  }))
}

const clean = (max: number) =>
  z
    .string()
    .max(max * 4)
    .transform((s) => cleanResponseMessage(s)?.replace(/\n+/g, ' ') ?? '')
    .refine((s) => s.length >= 1 && [...s].length <= max, { message: 'too_long_or_empty' })

/** One option's words as the screen sends them (cleaned: one line each, capped). */
export const OptionWordsSchema = z.object({
  key: z.enum(OPTION_KEYS),
  name: clean(OPTION_NAME_MAX),
  summary: clean(OPTION_SUMMARY_MAX),
  points: z.array(clean(OPTION_POINT_MAX)).min(1).max(OPTION_POINTS_MAX),
})

/**
 * On a publish: `presentation: 'options'` sends the three options. `trade` is the copy the words
 * started from (any copy key); `words` are the three as the screen shows them (one per key).
 * Without `words` the server uses `trade`'s copy, else the business's first trade's.
 */
export const PublishOptionsSchema = z.object({
  trade: z.string().max(40).optional(),
  words: z
    .array(OptionWordsSchema)
    .length(3)
    .refine((w) => OPTION_KEYS.every((k) => w.some((o) => o.key === k)), { message: 'keys' })
    .optional(),
})
export type PublishOptions = z.input<typeof PublishOptionsSchema>

/**
 * POST publish with options (round 15): the round 2 request plus `presentation` and `options`.
 * Without `presentation` (an older app) the estimate is sent as a range, as before. With
 * 'options' the confirmed figures are the rounded basic and top prices.
 */
/**
 * Round 16: the deposit rule on the publish. `{ mode: 'percent', pct }` (0 to 100 in steps of 5) or
 * `{ mode: 'materials' }` (refused without a detailed price with materials above zero). Absent:
 * 10%.
 */
export const DepositRuleSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('percent'),
    pct: z
      .number()
      .int()
      .min(0)
      .max(100)
      .refine((p) => p % 5 === 0, { message: 'step_5' }),
  }),
  z.object({ mode: z.literal('materials') }),
])

export const PublishWithOptionsRequestSchema = PublishRequestSchema.extend({
  presentation: z.enum(['range', 'options']).optional(),
  options: PublishOptionsSchema.optional(),
  deposit: DepositRuleSchema.optional(),
  /**
   * Round 17: how long the job will take, in weeks, as the tradesman says (0.5 to 104 in half
   * weeks). Absent: 4 weeks or less (deposit, then the balance). Not shown to the customer.
   */
  jobWeeks: z
    .number()
    .min(0.5)
    .max(104)
    .refine((w) => Number.isInteger(w * 2), { message: 'half_weeks' })
    .nullable()
    .optional(),
})

/** The rule as returned on reads: `pct` is null for materials. Older versions read as 10%. */
export const DepositRuleReadSchema = z.object({ mode: z.string(), pct: z.number().nullable() })
export type DepositRuleRead = z.infer<typeof DepositRuleReadSchema>

export function depositRuleRead(rule: DepositRule): DepositRuleRead {
  return rule.mode === 'percent'
    ? { mode: 'percent', pct: rule.pct }
    : { mode: 'materials', pct: null }
}

/** A stored rule read back; anything missing or unreadable is the 10% every older version had. */
export function readDepositRule(stored: unknown): DepositRule {
  const parsed = DepositRuleSchema.safeParse(stored)
  return parsed.success ? parsed.data : DEFAULT_DEPOSIT_RULE
}
export type PublishWithOptionsRequest = z.input<typeof PublishWithOptionsRequestSchema>

export type EstimateOptionItem = OptionWords & {
  /** basic x (100 + uplift) / 100, whole cents. */
  exactCents: number
  /** The rounded price the customer sees and a chosen quote is sent at. */
  priceCents: number
  /** The rounded step over the basic ("€500 more"); 0 for the basic. */
  stepCents: number
  /** The rule's uplift (0, 5, 10). */
  upliftPct: number
  /** Round 15c: the real uplift after rounding, to one decimal ("+5.3%"). */
  actualPct: number
  /** Round 16: the deposit under the estimate's rule (`pct` null for materials). */
  deposit: OptionDeposit
  /** Round 17: the payment plan (keys and cents; the app owns the words). */
  plan: PaymentPlan
}

/** What is stored with the version and shown to the tradesman. */
export type EstimateOptions = {
  ruleVersion: string
  copyVersion: string
  /** The copy key the words started from. */
  trade: string
  /** Round 16: the deposit rule chosen for this estimate. */
  depositRule: DepositRule
  /** Round 17: the job length the plan was worked out from (null: 4 weeks or less). */
  jobWeeks: number | null
  items: EstimateOptionItem[]
}

/** The three options at their prices, from the basic (centralCents) and the words. */
/**
 * The three options at their prices, from the basic (centralCents) and the words, with each
 * option's deposit under `deposit.rule` (default 10%). `deposit.materialsCents` is the estimate's
 * confirmed materials figure, needed for the materials rule.
 */
export function buildEstimateOptions(
  basicCents: number,
  words: OptionWords[],
  trade: string,
  deposit: { rule?: DepositRule; materialsCents?: number | null; jobWeeks?: number | null } = {},
): EstimateOptions {
  const rule = deposit.rule ?? DEFAULT_DEPOSIT_RULE
  const jobWeeks = deposit.jobWeeks ?? null
  const prices = optionPrices(basicCents)
  return {
    ruleVersion: OPTION_RULE_VERSION,
    copyVersion: OPTION_COPY_VERSION,
    trade: optionCopyTrade(trade),
    depositRule: rule,
    jobWeeks,
    items: prices.map((p) => {
      const w = words.find((o) => o.key === p.key)!
      const optionDeposit = depositFor(p.cents, rule, deposit.materialsCents ?? null)
      return {
        key: p.key,
        name: w.name,
        summary: w.summary,
        points: w.points,
        exactCents: p.exactCents,
        priceCents: p.cents,
        stepCents: p.stepCents,
        upliftPct: OPTION_UPLIFT_PCT[p.key],
        actualPct: p.actualPct,
        deposit: optionDeposit,
        plan: paymentPlan(p.cents, optionDeposit.cents, jobWeeks),
      }
    }),
  }
}

/** A stored options object read back (loose: newer fields and keys tolerated). */
export const EstimateOptionsSchema = z.looseObject({
  ruleVersion: z.string(),
  copyVersion: z.string(),
  trade: z.string(),
  /** Round 16; absent on older versions (read them as 10% with readDepositRule). */
  depositRule: z.unknown().optional(),
  items: z.array(
    z.looseObject({
      key: z.string(),
      name: z.string(),
      summary: z.string(),
      points: z.array(z.string()),
      exactCents: z.number().optional(),
      priceCents: z.number(),
      stepCents: z.number().optional(),
      upliftPct: z.number().optional(),
      actualPct: z.number().optional(),
      deposit: z.object({ pct: z.number().nullable(), cents: z.number() }).optional(),
      plan: z
        .object({
          version: z.string(),
          lines: z.array(z.object({ key: z.string(), cents: z.number() })),
        })
        .optional(),
    }),
  ),
})

/** What the customer's page gets for an options estimate (after the view): no exact figures. */
export const PublicOptionSchema = z.looseObject({
  key: z.string(),
  name: z.string(),
  summary: z.string(),
  points: z.array(z.string()),
  priceCents: z.number(),
})

/** POST public-estimate-choose (anon key): an option key, or `declined` with a message. */
export const PublicChooseRequestSchema = z.object({
  token: TokenSchema,
  choice: z.enum([...OPTION_KEYS, 'declined']),
  message: z
    .string()
    .max(4000)
    .nullable()
    .optional()
    .transform(cleanResponseMessage)
    .refine((m) => m === null || [...m].length <= 500, { message: 'too_long' }),
})

/** The quote a choice created, as the page shows it (no token: read later by the estimate's). */
export const ChosenQuoteSchema = z.looseObject({
  quoteNumber: z.string(),
  priceCents: z.number(),
  taxLabel: z.string(),
  validUntil: z.string(),
  option: z.looseObject({
    key: z.string(),
    name: z.string(),
    summary: z.string(),
    points: z.array(z.string()),
  }),
  deposit: z.object({ pct: z.number().nullable(), cents: z.number() }),
  /** Round 16: the rule the deposit follows. */
  depositRule: z.object({ mode: z.string(), pct: z.number().nullable() }).optional(),
  /** Round 17: the payment plan (null on quotes from before). */
  plan: z
    .object({
      version: z.string(),
      lines: z.array(z.object({ key: z.string(), cents: z.number() })),
    })
    .nullable()
    .optional(),
})

/** The stored answer with the option chosen (`chose`), or a no. */
export const ChoiceResponseSchema = CustomerResponseSchema.extend({
  optionKey: z.string().nullable().optional(),
})

/**
 * 200 from public-estimate-choose: `chose` with the answer and the quote it sent; `answered` for
 * a no; `not_available` for unknown, withdrawn, expired or replaced links.
 */
export const PublicChooseResponseSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('chose'),
    response: ChoiceResponseSchema,
    quote: ChosenQuoteSchema,
  }),
  z.object({ status: z.literal('answered'), response: ChoiceResponseSchema }),
  z.object({ status: z.literal('not_available') }),
])
export type PublicChooseResponse = z.infer<typeof PublicChooseResponseSchema>
