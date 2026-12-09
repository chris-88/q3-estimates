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
  /** Round 3: the staff console enquiry this house estimate belongs to. */
  enquiryRef?: string | null
}

export type HouseMembership = {
  house: { name: string; phone: string | null; email: string | null }
  /** Round 6: may read the tradesmen list (admin_traders). */
  isAdmin?: boolean
  checkedAt: string
  confirmedAt: string
}

export type OutboxRow = {
  id: number
  estimateId: string
  versionId: string
  kind: string
  payload: unknown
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
  /** Round 15: the three options, stored with the version (null: a range estimate). */
  options?: unknown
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
  | { outcome: 'rate_limited'; reason: string }

/** A stored customer answer (round 13); `optionKey` for a round 15 choice. */
export type StoredResponse = {
  answer: string
  message: string | null
  answeredAt: string
  optionKey?: string | null
}

/** Round 15: what a live link's version offers. */
export type LinkOptions = {
  linkId: string
  presentation: 'range' | 'options'
  options: unknown
  snapshot: unknown
  priceInput: unknown
  logoPath: string | null
}

/** Round 15: the quote a choice created. */
export type ChosenQuote = {
  quoteNumber: number
  priceCents: number
  taxLabel: string
  validUntil: string
  option: { key: string; name: string; summary: string; points: string[] }
  depositPct: number | null
  depositCents: number
  /** Round 16: 'percent' or 'materials' ('percent' for older quotes). */
  depositMode: string
}

export type ChooseOutcome =
  | ({
      outcome: 'chose' | 'answered' | 'conflict'
      created: boolean
      responseId: string
      estimateId: string
      optionKey: string | null
      quote: ChosenQuote | null
    } & StoredResponse)
  | { outcome: 'not_viewed' | 'not_options' | 'quote_sent' | 'not_available' | 'mismatch' }

export type RespondOutcome =
  | ({
      outcome: 'answered'
      created: boolean
      responseId: string
      estimateId: string
    } & StoredResponse)
  | ({ outcome: 'conflict' } & StoredResponse)
  | { outcome: 'not_viewed' }
  | { outcome: 'not_available' }
  /** Round 14: the job has a quote now (estimate answers stop); a quote past its date. */
  | { outcome: 'quote_sent' }
  | { outcome: 'expired' }
  /** Round 15: the estimate's yes on an options estimate. */
  | { outcome: 'options_estimate' }

/** Round 14: the sent estimate version a quote follows. */
export type EstimateForQuote = {
  currentVersionId: string | null
  snapshot: unknown
  priceInput: unknown
  logoPath: string | null
}

export type PublishQuoteArgs = {
  owner: string
  estimateId: string
  estimateVersionId: string
  publishKey: string
  tokenHash: string
  priceCents: number
  taxMode: string | null
  taxLabel: string
  validUntil: string
  note: string | null
  snapshot: unknown
  logoPath: string | null
  channel: string
}

export type PublishQuoteOutcome =
  | { outcome: 'published'; quoteNumber: number; versionNumber: number; validUntil: string }
  | { outcome: 'not_found' | 'not_sent' | 'house' | 'version_changed' | 'bad_valid_until' }

/** Round 14: a quote link as the customer page reads it. */
export type QuoteRead = {
  state: 'live' | 'expired' | 'dead'
  linkId: string
  snapshot: unknown
  logoPath: string | null
  quoteNumber: number
  versionNumber: number
  validUntil: string
  sentAt: string
  response: StoredResponse | null
  /** Round 15: where the quote came from, the option a pick carried, the deposit stated. */
  origin?: string
  option?: { key: string; name: string; summary: string; points: string[] } | null
  deposit?: { pct: number | null; cents: number } | null
  /** Round 16: the deposit's rule ('percent' or 'materials'); null without a deposit. */
  depositMode?: string | null
  /** Round 17: the payment plan stored on the quote (null on hand quotes and older ones). */
  paymentPlan?: unknown
  /** Round 21: job progress on this version (YYYY-MM-DD or null). */
  depositTakenOn?: string | null
  startDate?: string | null
}

/** Round 14: what the quote answer email needs. */
export type QuoteResponseEmail = {
  to: string
  businessName: string
  customerName: string | null
  jobTitle: string | null
  estimateId: string
  answer: string
  message: string | null
  priceCents: number
  taxLabel: string
  quoteNumber: number
}

/** Round 13d: what a withdrawn, expired or replaced link that was answered may still show. */
export type AnsweredDeadLink = {
  answer: string
  answeredAt: string
  business: { name: string; phone: string | null; email: string | null }
}

/** What the answer email needs (claimed at most once per answer). */
export type ResponseEmail = {
  to: string
  businessName: string
  customerName: string | null
  jobTitle: string | null
  estimateId: string
  answer: string
  message: string | null
  /** Round 15, a choice: the option, and the quote it sent. */
  optionName?: string | null
  priceCents?: number | null
  taxLabel?: string | null
  quoteNumber?: number | null
  depositCents?: number | null
  /** Round 16: the deposit's rule. */
  depositPct?: number | null
  depositMode?: string | null
}

export type ResolvedLink = { snapshot: unknown; logoPath: string | null; linkId?: string }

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
  /** As resolveLink, but reads only: an expired link is not marked expired (link previews). */
  peekLink(tokenHash: string): Promise<ResolvedLink | null>
  recordView(tokenHash: string): Promise<ResolvedLink | null>
  rateLimitTake(bucket: string, addrHash: string, limit: number): Promise<boolean>
  /** The active (confirmed within 24 hours) house membership, or null. */
  houseMember(owner: string): Promise<HouseMembership | null>
  /** The bridge's answer: the house details for staff, null for not staff. */
  recordHouseCheck(
    owner: string,
    house: HouseMembership['house'] | null,
    isAdmin?: boolean,
  ): Promise<void>
  /** The bridge could not answer: keep the last confirmed answer. */
  touchHouseCheck(owner: string): Promise<void>
  setNextStep(versionId: string, label: string, url: string): Promise<void>
  nextStepForLink(linkId: string): Promise<{ label: string; url: string } | null>
  /** Round 13: store the customer's answer for a link (private.respond_to_link). */
  respondToLink(tokenHash: string, answer: string, message: string | null): Promise<RespondOutcome>
  /** Round 13: the stored answer for a link, or null. */
  linkResponse(linkId: string): Promise<StoredResponse | null>
  /** Round 13d: the latest answer on an earlier version of this link's estimate, or null. */
  earlierResponse(linkId: string): Promise<{ answer: string; answeredAt: string } | null>
  /** Round 13d: a dead link's answer and sender contact, or null (live, unanswered, unknown). */
  answeredDeadLink(tokenHash: string): Promise<AnsweredDeadLink | null>
  /** Round 20: count one "Email me a copy" send for a quote link (false at the limit). */
  claimQuoteEmail(linkId: string, limit: number): Promise<boolean>
  /** Round 17: push. Claim an event once and read what the notification needs (null: none). */
  pushClaim(kind: string, ref: string): Promise<import('./push.ts').PushInfo | null>
  /** What the push service answered (404 and 410 remove the subscription). */
  pushResult(subscriptionId: string, status: number): Promise<void>
  /** Round 15: three options. */
  firstTrade(owner: string): Promise<string | null>
  /** The stored options of a link's version, or null for a range estimate. */
  versionOptions(linkId: string): Promise<unknown>
  linkOptions(tokenHash: string): Promise<LinkOptions | null>
  chooseOption(args: {
    tokenHash: string
    choice: string
    message: string | null
    quoteTokenHash: string
    quoteSnapshot: unknown
    validUntil: string
  }): Promise<ChooseOutcome>
  /** Round 14: quotes. */
  estimateForQuote(owner: string, estimateId: string): Promise<EstimateForQuote | null>
  publishQuote(args: PublishQuoteArgs): Promise<PublishQuoteOutcome>
  resolveQuoteLink(tokenHash: string, viaEstimate: boolean): Promise<string | null>
  readQuoteLink(linkId: string, countView: boolean): Promise<QuoteRead | null>
  respondToQuote(linkId: string, answer: string, message: string | null): Promise<RespondOutcome>
  quoteForEstimateLink(linkId: string): Promise<{ quoteNumber: number; sentAt: string } | null>
  peekQuoteLink(tokenHash: string): Promise<ResolvedLink | null>
  claimQuoteResponseEmail(responseId: string): Promise<QuoteResponseEmail | null>
  noteQuoteResponseEmailError(responseId: string, error: string): Promise<void>
  /** Round 13: claim the answer's email (once); null when claimed, no email, or house. */
  claimResponseEmail(responseId: string): Promise<ResponseEmail | null>
  /** Round 13: why the answer's email was not sent (masked server reply). */
  noteResponseEmailError(responseId: string, error: string): Promise<void>
  outboxClaim(limit: number, estimateId: string | null): Promise<OutboxRow[]>
  outboxDelivered(id: number): Promise<void>
  outboxFailed(id: number, error: string): Promise<void>
  /** A permanent refusal: keep the error, never retry. */
  outboxGiveUp(id: number, error: string): Promise<void>
  /** Report whether top-ups are open (credit_summary.salesEnabled reads it). */
  setSalesFlag(open: boolean): Promise<void>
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
  /** A logo's bytes (at most `maxBytes`), or null if it is missing, larger or unreadable. */
  getLogo(
    path: string,
    maxBytes: number,
  ): Promise<{ bytes: Uint8Array; contentType: string } | null>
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
