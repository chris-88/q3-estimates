import type { ProcessRequest, ProcessResponse } from '@/lib/estimate'
import { readScope } from '@/lib/estimate'
import type { EstimateRow } from './estimate-row'
import { mergeSuggestions } from './merge-suggestions'

/*
 * Turning the trader's notes (typed, or dictated with the keyboard's microphone) into a draft.
 * The order is: create the estimate (once), ask `process` to read the text, then merge any
 * reading into the draft. Every step is retried with the same ids, so a retry never makes a
 * second estimate or a second charge.
 */

/** How the reading went, for the banner on the review screen. */
export type Reading = 'processed' | 'not_configured' | 'failed' | 'allowance'

/** A failure that keeps the trader on this screen with Try again (nothing is lost). */
export type StayProblem = 'offline' | 'busy' | 'rate_limited'

export type Outcome =
  | { kind: 'review'; estimateId: string; reading: Reading }
  | { kind: 'stay'; estimateId: string | null; problem: StayProblem }

export type ProcessFiguresOrNull =
  Extract<ProcessResponse, { status: 'processed' }>['suggestions']['figures'] | null

export type Deps = {
  createEstimate: () => Promise<string>
  process: (request: ProcessRequest) => Promise<ProcessResponse>
  loadEstimate: (estimateId: string) => Promise<EstimateRow | null>
  saveScope: (
    estimateId: string,
    scope: ReturnType<typeof readScope>,
    customerName: string | null,
  ) => Promise<void>
  /** Keeps the notes (and any figures read from them) on this device. */
  keepNotes: (estimateId: string, figures: ProcessFiguresOrNull) => void
}

export type Attempt = { estimateId: string | null; operationId: string }

/** What `process` accepts as text (ProcessRequestSchema). */
export const MAX_NOTES_CHARS = 20_000

function errorCode(error: unknown): string {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code: unknown }).code)
    : 'offline'
}

export async function runNewEstimate(attempt: Attempt, text: string, deps: Deps): Promise<Outcome> {
  if (!attempt.estimateId) {
    try {
      attempt.estimateId = await deps.createEstimate()
    } catch {
      return { kind: 'stay', estimateId: null, problem: 'offline' }
    }
  }
  const estimateId = attempt.estimateId
  deps.keepNotes(estimateId, null)

  let response: ProcessResponse
  try {
    response = await deps.process({
      estimateId,
      operationId: attempt.operationId,
      input: { kind: 'text', text: text.trim().slice(0, MAX_NOTES_CHARS) },
    })
  } catch (error) {
    const code = errorCode(error)
    if (code === 'offline') return { kind: 'stay', estimateId, problem: 'offline' }
    if (code === 'conflict') return { kind: 'stay', estimateId, problem: 'busy' }
    if (code === 'rate_limited') return { kind: 'stay', estimateId, problem: 'rate_limited' }
    if (code === 'allowance_exhausted') return { kind: 'review', estimateId, reading: 'allowance' }
    return { kind: 'review', estimateId, reading: 'failed' }
  }

  if (response.status === 'ai_not_configured') {
    return { kind: 'review', estimateId, reading: 'not_configured' }
  }

  try {
    const row = await deps.loadEstimate(estimateId)
    const merged = mergeSuggestions(
      readScope(row?.draft),
      row?.customer_name ?? null,
      response.suggestions,
    )
    await deps.saveScope(estimateId, merged.scope, merged.customerName)
    deps.keepNotes(estimateId, response.suggestions.figures)
  } catch {
    // The reading is replayed free with the same operation id.
    return { kind: 'stay', estimateId, problem: 'offline' }
  }
  return { kind: 'review', estimateId, reading: 'processed' }
}
