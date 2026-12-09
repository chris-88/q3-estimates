import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { z } from 'zod'
import { FunctionError, callPublicFunction, callTraderFunction } from '@/api/functions'
import {
  CustomerResponseSchema,
  JobProgressResultSchema,
  PublicQuoteRespondResponseSchema,
  PublicQuoteResponseSchema,
  QuotePublishResponseSchema,
  QuoteSnapshotSchema,
  QuoteSummaryRowSchema,
  dublinDate,
  type CustomerResponse,
  type PublicQuoteResponse,
  type QuotePublishRequest,
  type QuoteSummaryRow,
} from '@/lib/estimate'
import { readStartDate, readTakenOn, type JobProgress } from '@/lib/progress'
import { supabase } from '@/lib/supabase'
import { toApiError } from './errors'

/*
 * Quotes (round 14; docs/backend.md, "Quotes"). The tradesman sends with `quote-publish` and reads
 * `quote_summaries`; the customer reads `public-quote` and answers with `public-quote-respond`,
 * by the quote's own token or the estimate's.
 */

export const quoteSummariesKey = ['quote-summaries'] as const

/** One row per job with a quote, its latest version. A row this build cannot read is dropped. */
export function useQuoteSummaries(enabled = true) {
  return useQuery({
    queryKey: quoteSummariesKey,
    enabled,
    queryFn: async (): Promise<QuoteSummaryRow[]> => {
      const { data, error } = await supabase.rpc('quote_summaries')
      if (error) throw toApiError(error)
      return ((data ?? []) as unknown[]).flatMap((row) => {
        const parsed = QuoteSummaryRowSchema.safeParse(row)
        return parsed.success ? [parsed.data] : []
      })
    },
  })
}

export function useWithdrawQuote() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (estimateId: string) => {
      const { error } = await supabase.rpc('withdraw_quote', { p_estimate_id: estimateId })
      if (error) throw toApiError(error)
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: quoteSummariesKey }),
  })
}

export function useMarkQuoteResponsesSeen() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (estimateId: string) => {
      const { error } = await supabase.rpc('mark_quote_responses_seen', {
        p_estimate_id: estimateId,
      })
      if (error) throw toApiError(error)
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: quoteSummariesKey }),
  })
}

/** What the estimate's sent version told the customer: the range, the VAT line and the scope. */
export type SentEstimate = {
  lowerCents: number
  upperCents: number
  taxLabel: string | null
  inclusions: string[]
  exclusions: string[]
  exclusionsNoneSpecified: boolean
  /** The Dublin day the estimate went out (YYYY-MM-DD), for the preview of the quote. */
  sentOn: string
}

const SentSnapshotSchema = z.looseObject({
  taxLabel: z.string().nullable().optional(),
  inclusions: z.array(z.string()).optional(),
  exclusions: z.array(z.string()).optional(),
  exclusionsNoneSpecified: z.boolean().optional(),
})

export function useSentEstimate(versionId: string | null) {
  return useQuery({
    queryKey: ['sent-estimate', versionId],
    enabled: versionId !== null,
    queryFn: async (): Promise<SentEstimate> => {
      const { data, error } = await supabase
        .from('estimate_versions')
        .select('lower_cents, upper_cents, snapshot, created_at')
        .eq('id', versionId ?? '')
        .single()
      if (error) throw toApiError(error)
      const row = data as {
        lower_cents: number
        upper_cents: number
        snapshot: unknown
        created_at: string
      }
      const snap = SentSnapshotSchema.safeParse(row.snapshot)
      const s = snap.success ? snap.data : {}
      return {
        lowerCents: Number(row.lower_cents),
        upperCents: Number(row.upper_cents),
        taxLabel: s.taxLabel ?? null,
        inclusions: s.inclusions ?? [],
        exclusions: s.exclusions ?? [],
        exclusionsNoneSpecified: s.exclusionsNoneSpecified ?? false,
        sentOn: dublinDate(new Date(row.created_at)),
      }
    },
  })
}

export function publishQuote(request: QuotePublishRequest) {
  return callTraderFunction(
    'quote-publish',
    request as Record<string, unknown>,
    QuotePublishResponseSchema,
  )
}

// ------------------------------------------------------------------------------------------
// The customer's side
// ------------------------------------------------------------------------------------------

export type QuoteKey = { token: string } | { estimateToken: string }

const keep = <T extends Record<string, unknown>>(value: unknown, keys: readonly string[]) =>
  value && typeof value === 'object'
    ? (Object.fromEntries(
        Object.entries(value as Record<string, unknown>).filter(([k]) => keys.includes(k)),
      ) as T)
    : value

const QUOTE_KEYS = [
  ...Object.keys(QuoteSnapshotSchema.shape),
  'quoteNumber',
  'versionNumber',
  'sentAt',
]
const BUSINESS_KEYS = Object.keys(QuoteSnapshotSchema.shape.business.shape)

/**
 * The snapshot schema is strict (an exact allowlist), so fields a newer server adds are dropped
 * here before parsing rather than failing the page. A status this build does not know reads as
 * not available.
 */
function tolerantQuote(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw
  const body = raw as Record<string, unknown>
  if (!['quote', 'expired', 'not_available'].includes(String(body.status)))
    return { status: 'not_available' }
  if (body.status !== 'quote' || !body.quote || typeof body.quote !== 'object') return body
  const quote = keep<Record<string, unknown>>(body.quote, QUOTE_KEYS) as Record<string, unknown>
  return { ...body, quote: { ...quote, business: keep(quote.business, BUSINESS_KEYS) } }
}

const TolerantPublicQuoteSchema = z.preprocess(tolerantQuote, PublicQuoteResponseSchema)

/** Round 21: a public-quote read, with the deposit taken and the start date when set. */
export type PublicQuoteRead = PublicQuoteResponse & { progress?: JobProgress }

export async function readPublicQuote(key: QuoteKey): Promise<PublicQuoteRead> {
  const raw: unknown = await callPublicFunction('public-quote', key, z.unknown())
  const parsed = TolerantPublicQuoteSchema.safeParse(raw)
  if (!parsed.success) throw new FunctionError(200, 'server_error', {})
  if (parsed.data.status !== 'quote') return parsed.data
  // Read beside the parse, so an older server (neither field) or a stricter schema loses nothing.
  const body = raw as Record<string, unknown>
  return {
    ...parsed.data,
    progress: {
      depositTakenOn: readTakenOn(body.depositTakenOn),
      startDate: readStartDate(body.startDate),
    },
  }
}

// ------------------------------------------------------------------------------------------
// Round 21: deposit taken and start date (docs/backend.md, "Deposit taken and start date")
// ------------------------------------------------------------------------------------------

/** True when the server knows about slice 3 (sends the fields, even as null). */
export function tracksProgress(row: QuoteSummaryRow): boolean {
  const raw = row as Record<string, unknown>
  return 'deposit_taken_on' in raw && 'start_date' in raw
}

/** From a `quote_summaries` row; an older server sends neither field, which reads as nothing. */
export function summaryProgress(row: QuoteSummaryRow): JobProgress {
  const raw = row as Record<string, unknown>
  return {
    depositTakenOn: readTakenOn(raw.deposit_taken_on),
    startDate: readStartDate(raw.start_date),
  }
}

export type ProgressChange =
  { kind: 'deposit'; taken: boolean } | { kind: 'start'; date: string | null }

/** A refusal, worded for him; the dates as they stand come back with it. */
export class ProgressRefused extends Error {
  readonly result: string
  readonly progress: JobProgress
  constructor(result: string, progress: JobProgress) {
    super(result)
    this.result = result
    this.progress = progress
  }
}

export function progressProblem(error: unknown): string {
  if (error instanceof ProgressRefused) {
    if (error.result === 'past_date') return 'Pick today or a later date.'
    if (error.result === 'no_deposit') return 'This quote has no deposit to mark.'
    if (error.result === 'not_agreed')
      return 'Your customer has not agreed to this quote yet, so there is nothing to mark.'
    if (error.result === 'no_quote') return 'This job has no quote to mark.'
    return 'That was not saved. Try again.'
  }
  return 'That was not saved. Check your connection and try again.'
}

export function useJobProgress(estimateId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (change: ProgressChange): Promise<JobProgress> => {
      const call =
        change.kind === 'deposit'
          ? supabase.rpc(change.taken ? 'mark_deposit_taken' : 'unmark_deposit_taken', {
              p_estimate_id: estimateId,
            })
          : supabase.rpc('set_start_date', {
              p_estimate_id: estimateId,
              p_start_date: change.date,
            })
      const { data, error } = await call
      if (error) throw toApiError(error)
      const parsed = JobProgressResultSchema.safeParse(data)
      const raw = (data ?? {}) as Record<string, unknown>
      const progress = {
        depositTakenOn: readTakenOn(raw.deposit_taken_on),
        startDate: readStartDate(raw.start_date),
      }
      // An unknown result reads as not done.
      if (!parsed.success || parsed.data.result !== 'ok')
        throw new ProgressRefused(parsed.success ? parsed.data.result : 'unknown', progress)
      return progress
    },
    // Awaited, so the screen shows the saved dates when the call resolves.
    onSettled: () => queryClient.invalidateQueries({ queryKey: quoteSummariesKey }),
  })
}

export type QuoteAnswerOutcome =
  | { kind: 'answered'; response: CustomerResponse }
  | { kind: 'conflict'; response: CustomerResponse }
  | { kind: 'expired' }
  | { kind: 'off' }
  | { kind: 'not_available' }

/** One request per tap; the same answer again is safe. `not_viewed` reads the quote, then retries. */
export async function sendQuoteAnswer(
  key: QuoteKey,
  answer: 'accepted' | 'declined',
  message: string | null,
): Promise<QuoteAnswerOutcome> {
  const send = () =>
    callPublicFunction(
      'public-quote-respond',
      { ...key, answer, message },
      PublicQuoteRespondResponseSchema,
    )
  let result
  try {
    result = await send()
  } catch (error) {
    if (!(error instanceof FunctionError)) throw error
    if (error.code === 'conflict') {
      const parsed = CustomerResponseSchema.safeParse(error.body.response)
      if (parsed.success) return { kind: 'conflict', response: parsed.data }
    }
    if (error.code === 'quote_expired') return { kind: 'expired' }
    if (error.code === 'quote_answers_off') return { kind: 'off' }
    if (error.code !== 'not_viewed') throw error
    await readPublicQuote(key)
    result = await send()
  }
  return result.status === 'answered'
    ? { kind: 'answered', response: CustomerResponseSchema.parse(result.response) }
    : { kind: 'not_available' }
}
