import type { ProcessRequest, ProcessResponse } from '@/lib/estimate'
import { readScope } from '@/lib/estimate'
import type { EstimateRow } from './estimate-row'
import { mergeSuggestions } from './merge-suggestions'

/*
 * Turning notes or a recording into a draft. The order is: create the estimate (once), upload a
 * recording (once), ask `process` to read it, then merge any reading into the draft. Every step is
 * retried with the same ids, so a retry never makes a second estimate or a second charge.
 */

/** How the reading went, for the banner on the review screen. */
export type Reading = 'processed' | 'not_configured' | 'failed' | 'allowance'

/** A failure that keeps the trader on this screen with Try again (nothing is lost). */
export type StayProblem = 'offline' | 'busy' | 'rate_limited' | 'upload'

export type Outcome =
  | { kind: 'review'; estimateId: string; reading: Reading }
  | { kind: 'stay'; estimateId: string | null; problem: StayProblem }

export type Deps = {
  createEstimate: () => Promise<string>
  upload: (estimateId: string, operationId: string) => Promise<string>
  process: (request: ProcessRequest) => Promise<ProcessResponse>
  loadEstimate: (estimateId: string) => Promise<EstimateRow | null>
  saveScope: (
    estimateId: string,
    scope: ReturnType<typeof readScope>,
    customerName: string | null,
  ) => Promise<void>
  /** Keeps what the trader typed (and any figures read from it) on this device. */
  keepNotes: (estimateId: string, figures: ProcessFiguresOrNull) => void
}

export type ProcessFiguresOrNull =
  Extract<ProcessResponse, { status: 'processed' }>['suggestions']['figures'] | null

export type Attempt = {
  estimateId: string | null
  operationId: string
  audioPath: string | null
}

function errorCode(error: unknown): string {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code: unknown }).code)
    : 'offline'
}

export async function runNewEstimate(
  attempt: Attempt,
  input: { kind: 'text'; text: string } | { kind: 'audio'; durationSeconds: number },
  deps: Deps,
): Promise<Outcome> {
  if (!attempt.estimateId) {
    try {
      attempt.estimateId = await deps.createEstimate()
    } catch {
      return { kind: 'stay', estimateId: null, problem: 'offline' }
    }
  }
  const estimateId = attempt.estimateId
  deps.keepNotes(estimateId, null)

  let request: ProcessRequest
  if (input.kind === 'audio') {
    if (!attempt.audioPath) {
      try {
        attempt.audioPath = await deps.upload(estimateId, attempt.operationId)
      } catch {
        return { kind: 'stay', estimateId, problem: 'upload' }
      }
    }
    request = {
      estimateId,
      operationId: attempt.operationId,
      input: {
        kind: 'audio',
        path: attempt.audioPath,
        durationSeconds: Math.max(1, Math.min(180, Math.round(input.durationSeconds))),
      },
    }
  } else {
    request = {
      estimateId,
      operationId: attempt.operationId,
      input: { kind: 'text', text: input.text.trim().slice(0, 20_000) },
    }
  }

  let response: ProcessResponse
  try {
    response = await deps.process(request)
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
