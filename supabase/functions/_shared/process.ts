// POST /process: one AI pass over the trader's notes (typed text, or a recording transcribed
// first), returning unconfirmed draft suggestions. Idempotent on operationId. The model never
// prices: figures come back only where the notes state them, for the trader to confirm.
// Never logs the audio, the transcript, the model output or contact details.
import {
  ExtractionResultSchema,
  keepStatedFigures,
  MAX_AUDIO_PROCESS_BYTES,
  MAX_AUDIO_SECONDS,
  ProcessRequestSchema,
  toSuggestions,
} from '../_lib/estimate/index.ts'
import { fail, ok, type HandlerResult } from './http.ts'
import {
  AiError,
  type Db,
  type Extractor,
  type Storage,
  type Transcriber,
  type Usage,
} from './types.ts'

export type ProcessDeps = {
  db: Db
  storage: Storage | null
  extractor: Extractor | null
  transcriber: Transcriber | null
  /** Q3E_AUDIO_ENABLED. Off unless true: traders dictate into the text box in this release. */
  audioEnabled?: boolean
}

/** A recording may run a little over the cap before it is refused (container rounding). */
const DURATION_GRACE_SECONDS = 10

/** Delete audio that is due: failed operations past 24 hours and abandoned uploads. */
export async function sweepAudio(db: Db, storage: Storage, limit = 50): Promise<number> {
  const due = await db.audioDue(limit)
  if (due.length === 0) return 0
  await storage.removeAudio(due)
  await db.markAudioDeleted(due)
  return due.length
}

export async function handleProcess(
  owner: string,
  body: unknown,
  deps: ProcessDeps,
): Promise<HandlerResult> {
  const parsed = ProcessRequestSchema.safeParse(body)
  if (!parsed.success) return fail('bad_request', 400)
  const { estimateId, operationId, input } = parsed.data

  // Audio is switched off for this release; refused before anything is claimed or recorded.
  if (input.kind === 'audio' && !deps.audioEnabled) return fail('audio_not_available', 400)

  // Without keys the trader finishes the estimate by hand; nothing is recorded or billed.
  if (!deps.extractor || (input.kind === 'audio' && (!deps.transcriber || !deps.storage))) {
    return ok({ status: 'ai_not_configured' })
  }

  const audioPath = input.kind === 'audio' ? input.path : null
  const claim = await deps.db.claimAi(owner, estimateId, operationId, input.kind, audioPath)
  switch (claim.outcome) {
    case 'replay':
      return ok({
        status: 'processed',
        operationId,
        suggestions: claim.result,
        freeDraftsRemaining: await deps.db.freeDraftsRemaining(owner),
      })
    case 'not_found':
      return fail('not_found', 404)
    case 'bad_path':
      return fail('bad_request', 400)
    case 'in_progress':
      return fail('conflict', 409)
    case 'rate_limited':
      return fail('rate_limited', 429, claim.reason ? { reason: claim.reason } : {})
    case 'allowance_exhausted':
      return fail('allowance_exhausted', 402)
    case 'claimed':
      break
  }

  const usage: Usage = {}
  try {
    let notes: string
    if (input.kind === 'audio') {
      const storage = deps.storage as Storage
      const transcriber = deps.transcriber as Transcriber
      const audio = await storage.getAudio(input.path)
      if (!audio) throw new AiError('audio_missing')
      // Refused before any provider call: more bytes than 3 minutes at the recording bitrate
      // the app uses can only be an over-long (or not voice) recording.
      if (audio.bytes.length > MAX_AUDIO_PROCESS_BYTES) throw new AiError('audio_too_large')
      usage.transcribe_provider = transcriber.provider
      usage.transcribe_model = transcriber.model
      const transcript = await transcriber.transcribe(audio.bytes, audio.contentType)
      usage.audio_seconds = transcript.durationSeconds ?? input.durationSeconds
      if (usage.audio_seconds > MAX_AUDIO_SECONDS + DURATION_GRACE_SECONDS)
        throw new AiError('audio_too_long', usage)
      notes = transcript.text.trim()
      if (!notes) throw new AiError('nothing_heard', usage)
    } else {
      notes = input.text
    }

    const extractor = deps.extractor
    usage.extract_provider = extractor.provider
    usage.extract_model = extractor.model
    const extraction = await extractor.extract(notes)
    usage.input_tokens = extraction.inputTokens
    usage.output_tokens = extraction.outputTokens
    const valid = ExtractionResultSchema.safeParse(extraction.output)
    if (!valid.success) throw new AiError('invalid_extraction', usage)

    const suggestions = toSuggestions(keepStatedFigures(valid.data, notes))
    await deps.db.completeAi(operationId, usage, suggestions)
    if (input.kind === 'audio') {
      try {
        await deps.storage?.removeAudio([input.path])
        await deps.db.markAudioDeleted([input.path])
      } catch {
        // Left for the sweep; the result still stands.
      }
    }
    return ok({
      status: 'processed',
      operationId,
      suggestions,
      freeDraftsRemaining: claim.freeDraftsRemaining,
    })
  } catch (e) {
    const code = e instanceof AiError ? e.code : 'provider_error'
    await deps.db.failAi(operationId, code, e instanceof AiError ? { ...usage, ...e.usage } : usage)
    console.error('process: operation failed:', code)
    return fail('ai_failed', 422, { reason: code })
  }
}
