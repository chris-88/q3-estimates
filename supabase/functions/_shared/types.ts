// The ports the handlers depend on. db.ts, storage.ts and ai.ts implement them against the
// stack; testing/fakes.ts implements them in memory for the unit tests.

export type EstimateRow = {
  id: string
  state: string
  customerEmail: string | null
  customerPhone: string | null
  draft: unknown
  priceMode: string
  detailedInputs: unknown
  singleInputs: unknown
  rangePct: number | null
  taxMode: string | null
  taxRatePct: number | null
}

export type BusinessRow = {
  name: string
  logoPath: string | null
  initials: string | null
  phone: string | null
  email: string | null
  taxMode: string
  taxRatePct: number | null
}

export type ClaimOutcome =
  | { outcome: 'claimed'; freeDraftsRemaining: number }
  | { outcome: 'replay'; result: unknown }
  | { outcome: 'in_progress' | 'not_found' | 'bad_path' }
  | { outcome: 'rate_limited'; reason?: 'hourly' | 'daily' }
  | { outcome: 'allowance_exhausted' }

export type Usage = {
  transcribe_provider?: string
  transcribe_model?: string
  audio_seconds?: number
  extract_provider?: string
  extract_model?: string
  input_tokens?: number
  output_tokens?: number
}

export type PublishArgs = {
  owner: string
  estimateId: string
  publishKey: string
  tokenHash: string
  formulaVersion: string
  priceInput: unknown
  quote: unknown
  lowerCents: number
  centralCents: number
  upperCents: number
  snapshot: unknown
  logoPath: string | null
  channel: string
}

export type PublishOutcome =
  | {
      outcome: 'published'
      versionId: string
      versionNumber: number
      expiresAt: string
      reservedMicros: number
    }
  | {
      outcome: 'insufficient_balance'
      requiredMicros: number
      availableMicros: number
      shortfallMicros: number
    }
  | { outcome: 'not_found' }

export type ResolvedLink = { snapshot: unknown; logoPath: string | null }

export interface Db {
  getEstimate(owner: string, id: string): Promise<EstimateRow | null>
  getBusiness(owner: string): Promise<BusinessRow | null>
  claimAi(
    owner: string,
    estimateId: string,
    operationId: string,
    kind: 'text' | 'audio',
    audioPath: string | null,
  ): Promise<ClaimOutcome>
  completeAi(operationId: string, usage: Usage, result: unknown): Promise<void>
  failAi(operationId: string, errorCode: string, usage: Usage): Promise<void>
  freeDraftsRemaining(owner: string): Promise<number>
  audioDue(limit: number): Promise<string[]>
  markAudioDeleted(paths: string[]): Promise<void>
  publish(args: PublishArgs): Promise<PublishOutcome>
  revoke(owner: string, estimateId: string): Promise<number | null>
  resolveLink(tokenHash: string): Promise<ResolvedLink | null>
  recordView(tokenHash: string): Promise<ResolvedLink | null>
  rateLimitTake(bucket: string, addrHash: string, limit: number): Promise<boolean>
  /** The pg_cron secret from Vault (private.cron_secret), or null. */
  cronSecret(): Promise<string | null>
  createOrder(
    owner: string,
  ): Promise<
    { outcome: 'created'; orderId: string; priceCents: number } | { outcome: 'rate_limited' }
  >
  attachCheckoutSession(orderId: string, sessionId: string, livemode: boolean): Promise<void>
  /** Applies one verified Stripe event; returns the outcome (see private.credit_checkout). */
  creditCheckout(event: {
    eventId: string
    eventType: string
    sessionId: string
    paymentStatus: string
    amountTotal: number | null
    currency: string
    livemode: boolean
  }): Promise<string>
}

export interface Storage {
  /** The uploaded recording, or null if it is not there. */
  getAudio(path: string): Promise<{ bytes: Uint8Array; contentType: string } | null>
  removeAudio(paths: string[]): Promise<void>
  /** A short-lived signed URL for a logo, or null if it cannot be signed. */
  signLogo(path: string, seconds: number): Promise<string | null>
}

export type Transcription = { text: string; durationSeconds: number | null }

export interface Transcriber {
  readonly provider: string
  readonly model: string
  transcribe(audio: Uint8Array, contentType: string): Promise<Transcription>
}

export type Extraction = { output: unknown; inputTokens: number; outputTokens: number }

export interface Extractor {
  readonly provider: string
  readonly model: string
  /** The model's JSON answer (unvalidated) and its token usage. Throws AiError on failure. */
  extract(notes: string): Promise<Extraction>
}

/** A provider failure. `usage` is whatever was consumed before it failed (not billable). */
export class AiError extends Error {
  constructor(
    readonly code: string,
    readonly usage: Usage = {},
  ) {
    super(code)
  }
}
