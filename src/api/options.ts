import { useQuery } from '@tanstack/react-query'
import { z } from 'zod'
import { FunctionError, callPublicFunction } from '@/api/functions'
import {
  ChosenQuoteSchema,
  CustomerResponseSchema,
  EstimateOptionsSchema,
  OPTION_COPY_TRADES,
  PublicChooseResponseSchema,
  PublicOptionSchema,
  PublicViewResponseSchema,
  defaultOptionWords,
  optionCopyTrade,
  type CustomerResponse,
  type OptionKey,
  type OptionWords,
  type PublicViewResponse,
} from '@/lib/estimate'
import { isOptionKey } from '@/lib/options'
import { readDepositRule, type DepositRule } from '@/lib/deposit'
import { readPlan, type PlanLine } from '@/lib/plan'
import { supabase } from '@/lib/supabase'
import { toApiError } from './errors'

/*
 * Three options (round 15, docs/backend.md "Three options"): the customer's view and choice, the
 * tradesman's stored options, and the words he edits before sending.
 */

// ------------------------------------------------------------------------------------------
// The customer's side
// ------------------------------------------------------------------------------------------

export type PublicOption = {
  key: OptionKey
  name: string
  summary: string
  points: string[]
  priceCents: number
  /** Round 15c: the deposit a pick states, from the server (null from an older one). */
  depositCents: number | null
  /** Round 19: the payment plan for this option, from the server (null: none, as today). */
  plan: PlanLine[] | null
}

export type ViewRead = {
  view: PublicViewResponse
  /** The three options when this is an options estimate this build can offer, else null. */
  options: PublicOption[] | null
  /** The option chosen on this link (round 15 `response.optionKey`), if any. */
  optionKey: string | null
  /** Round 16: the tradesman's deposit rule for this version (null: an older server, 10%). */
  depositRule: DepositRule | null
}

/**
 * The options an estimate offers, or null: only with `presentation: 'options'` and all three
 * known keys readable. Anything else (an unknown presentation, an option this build cannot read)
 * reads as the range the snapshot always carries.
 */
export function offeredOptions(raw: unknown): PublicOption[] | null {
  const body = raw as { presentation?: unknown; options?: unknown } | null
  if (body?.presentation !== 'options' || !Array.isArray(body.options)) return null
  const read = body.options.flatMap((o: unknown) => {
    const parsed = PublicOptionSchema.safeParse(o)
    return parsed.success && isOptionKey(parsed.data.key)
      ? [
          {
            key: parsed.data.key,
            name: parsed.data.name,
            summary: parsed.data.summary,
            points: parsed.data.points,
            priceCents: parsed.data.priceCents,
            depositCents: depositCents(parsed.data.deposit),
            plan: readPlan((o as { plan?: unknown }).plan),
          },
        ]
      : []
  })
  if (read.length !== 3 || new Set(read.map((o) => o.key)).size !== 3) return null
  return [...read].sort((a, b) => a.priceCents - b.priceCents)
}

function depositCents(deposit: unknown): number | null {
  const cents = (deposit as { cents?: unknown } | null | undefined)?.cents
  return typeof cents === 'number' && Number.isSafeInteger(cents) && cents >= 0 ? cents : null
}

/** public-estimate-view, keeping the round 15 fields the shared schema leaves out. */
export async function readEstimateView(token: string): Promise<ViewRead> {
  const raw = await callPublicFunction('public-estimate-view', { token }, z.unknown())
  const view = PublicViewResponseSchema.parse(raw)
  const response = (raw as { response?: { optionKey?: unknown } | null } | null)?.response
  return {
    view,
    options: view.status === 'viewed' ? offeredOptions(raw) : null,
    optionKey: typeof response?.optionKey === 'string' ? response.optionKey : null,
    depositRule: readDepositRule((raw as { depositRule?: unknown } | null)?.depositRule),
  }
}

export type ChosenQuote = z.infer<typeof ChosenQuoteSchema>

export type ChooseOutcome =
  | { kind: 'chose'; response: CustomerResponse; optionKey: string | null; quote: ChosenQuote }
  | { kind: 'declined'; response: CustomerResponse }
  /** A different answer was given first: the stored one (and its quote after a choice). */
  | {
      kind: 'conflict'
      response: CustomerResponse
      optionKey: string | null
      quote: ChosenQuote | null
    }
  | { kind: 'not_available' }

const ConflictSchema = z.looseObject({
  response: CustomerResponseSchema.extend({ optionKey: z.string().nullable().optional() }),
  quote: ChosenQuoteSchema.optional(),
})

/**
 * Sends a choice (an option or `declined`). One request per tap; the same choice again is safe.
 * `not_viewed` records the view and sends once more, quietly.
 */
export async function sendChoice(
  token: string,
  choice: OptionKey | 'declined',
  message: string | null,
): Promise<ChooseOutcome> {
  const send = () =>
    callPublicFunction(
      'public-estimate-choose',
      { token, choice, message },
      PublicChooseResponseSchema,
    )
  let result
  try {
    result = await send()
  } catch (error) {
    if (error instanceof FunctionError && error.code === 'conflict') {
      const parsed = ConflictSchema.safeParse(error.body)
      if (parsed.success) {
        const { optionKey = null, ...response } = parsed.data.response
        return {
          kind: 'conflict',
          response,
          optionKey: optionKey ?? null,
          quote: parsed.data.quote ?? null,
        }
      }
    }
    if (error instanceof FunctionError && error.code === 'not_viewed') {
      await callPublicFunction('public-estimate-view', { token }, z.unknown())
      result = await send()
    } else throw error
  }
  if (result.status === 'not_available') return { kind: 'not_available' }
  const { optionKey = null, ...response } = result.response
  if (result.status === 'chose')
    return { kind: 'chose', response, optionKey: optionKey ?? null, quote: result.quote }
  return { kind: 'declined', response }
}

// ------------------------------------------------------------------------------------------
// The tradesman's side
// ------------------------------------------------------------------------------------------

export type StoredOptions = {
  versionId: string
  estimateId: string
  items: { key: string; name: string; priceCents: number; plan: PlanLine[] | null }[]
  /** Round 16: the deposit rule sent with this version (null: before round 16, 10%). */
  depositRule: DepositRule | null
  /** Round 19: the job length sent (null: none given; undefined: a version from before). */
  jobWeeks: number | null | undefined
}

/** His options estimates as sent, for the chips ("Chose Upgraded"). A bad row is dropped. */
export function useEstimateOptions(enabled = true) {
  return useQuery({
    queryKey: ['estimate-options'],
    enabled,
    queryFn: async (): Promise<StoredOptions[]> => {
      const { data, error } = await supabase
        .from('estimate_version_options')
        .select('version_id,estimate_id,options')
      if (error) throw toApiError(error)
      return (data ?? []).flatMap((row: unknown) => {
        const r = row as { version_id?: unknown; estimate_id?: unknown; options?: unknown }
        const parsed = EstimateOptionsSchema.safeParse(r.options)
        if (
          !parsed.success ||
          typeof r.version_id !== 'string' ||
          typeof r.estimate_id !== 'string'
        )
          return []
        return [
          {
            versionId: r.version_id,
            estimateId: r.estimate_id,
            items: parsed.data.items.map((i) => ({
              key: i.key,
              name: i.name,
              priceCents: i.priceCents,
              plan: readPlan((i as { plan?: unknown }).plan),
            })),
            jobWeeks: (() => {
              const w = (r.options as { jobWeeks?: unknown } | null)?.jobWeeks
              return typeof w === 'number' ? w : w === null ? null : undefined
            })(),
            depositRule: readDepositRule(
              (r.options as { depositRule?: unknown } | null)?.depositRule,
            ),
          },
        ]
      })
    },
  })
}

/** The name of the option a stored answer chose, or null when it cannot be told. */
export function chosenName(
  stored: readonly StoredOptions[],
  versionId: string,
  optionKey: unknown,
): string | null {
  if (typeof optionKey !== 'string') return null
  return (
    stored.find((s) => s.versionId === versionId)?.items.find((i) => i.key === optionKey)?.name ??
    null
  )
}

// ------------------------------------------------------------------------------------------
// The words he edits before sending, kept on this phone per estimate until sent
// ------------------------------------------------------------------------------------------

export type DraftWords = { trade: string; words: OptionWords[] }

const wordsKey = (estimateId: string) => `q3.estimates.optionWords.${estimateId}`

const DraftWordsSchema = z.object({
  trade: z.string(),
  words: z
    .array(
      z.object({
        key: z.enum(['basic', 'middle', 'top']),
        name: z.string(),
        summary: z.string(),
        points: z.array(z.string()),
      }),
    )
    .length(3),
})

/** The words to start from: kept edits, else the trade's copy (his first trade, else general). */
export function startingWords(estimateId: string, firstTrade: string | null): DraftWords {
  try {
    const kept = localStorage.getItem(wordsKey(estimateId))
    if (kept) {
      const parsed = DraftWordsSchema.safeParse(JSON.parse(kept))
      if (parsed.success && OPTION_COPY_TRADES.includes(parsed.data.trade)) return parsed.data
    }
  } catch {
    // Storage blocked or unreadable: start from the copy.
  }
  const trade = optionCopyTrade(firstTrade)
  return { trade, words: defaultOptionWords(trade) }
}

export function keepWords(estimateId: string, draft: DraftWords) {
  try {
    localStorage.setItem(wordsKey(estimateId), JSON.stringify(draft))
  } catch {
    // Best effort: the words on screen still go with the send.
  }
}

export function forgetWords(estimateId: string) {
  try {
    localStorage.removeItem(wordsKey(estimateId))
  } catch {
    // Nothing to do.
  }
}
