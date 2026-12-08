// In-memory ports for the handler tests. Simple stand-ins: the real rules (allowance, owner
// checks, immutability) are proven against Postgres in supabase/tests/estimates.sql.
import type {
  BusinessRow,
  ClaimOutcome,
  Db,
  EstimateRow,
  Extractor,
  HouseMembership,
  OutboxRow,
  PublishArgs,
  PublishOutcome,
  ResolvedLink,
  RespondOutcome,
  Storage,
  Transcriber,
  Usage,
} from '../types.ts'

export const OWNER = 'a0000000-0000-4000-8000-00000000000a'
export const OTHER = 'b0000000-0000-4000-8000-00000000000b'
export const ESTIMATE = '6f1e2d3c-4b5a-4987-8a6b-5c4d3e2f1a0b'

type Op = {
  owner: string
  status: 'pending' | 'succeeded' | 'failed'
  usage: Usage
  result?: unknown
  error?: string
}
type Link = PublishArgs & { revoked: boolean; views: number }

export class FakeDb implements Db {
  estimates = new Map<string, { owner: string; row: EstimateRow }>()
  businesses = new Map<string, BusinessRow>()
  ops = new Map<string, Op>()
  links = new Map<string, Link>()
  published: PublishArgs[] = []
  deleted: string[] = []
  due: string[] = []
  claimOverride: ClaimOutcome | null = null
  rateAllowed = true

  getEstimate(owner: string, id: string) {
    const e = this.estimates.get(id)
    return Promise.resolve(e && e.owner === owner ? e.row : null)
  }
  getBusiness(owner: string) {
    return Promise.resolve(this.businesses.get(owner) ?? null)
  }
  claimAi(owner: string, estimateId: string, operationId: string): Promise<ClaimOutcome> {
    if (this.claimOverride) return Promise.resolve(this.claimOverride)
    const e = this.estimates.get(estimateId)
    if (!e || e.owner !== owner) return Promise.resolve({ outcome: 'not_found' })
    const op = this.ops.get(operationId)
    if (op?.status === 'succeeded') return Promise.resolve({ outcome: 'replay', result: op.result })
    this.ops.set(operationId, { owner, status: 'pending', usage: {} })
    return Promise.resolve({ outcome: 'claimed', freeDraftsRemaining: 2 })
  }
  completeAi(operationId: string, usage: Usage, result: unknown) {
    const op = this.ops.get(operationId)
    if (op) Object.assign(op, { status: 'succeeded', usage, result })
    return Promise.resolve()
  }
  failAi(operationId: string, error: string, usage: Usage) {
    const op = this.ops.get(operationId)
    if (op) Object.assign(op, { status: 'failed', usage, error })
    return Promise.resolve()
  }
  freeDraftsRemaining() {
    return Promise.resolve(2)
  }
  audioDue() {
    return Promise.resolve(this.due)
  }
  markAudioDeleted(paths: string[]) {
    this.deleted.push(...paths)
    return Promise.resolve()
  }
  publishOverride: PublishOutcome | null = null
  publish(args: PublishArgs): Promise<PublishOutcome> {
    if (this.publishOverride) return Promise.resolve(this.publishOverride)
    const e = this.estimates.get(args.estimateId)
    if (!e || e.owner !== args.owner) return Promise.resolve({ outcome: 'not_found' as const })
    this.published.push(args)
    this.links.set(args.tokenHash, { ...args, revoked: false, views: 0 })
    return Promise.resolve({
      outcome: 'published' as const,
      versionId: 'v1',
      versionNumber: this.published.length,
      expiresAt: '2026-12-30T12:00:00.000Z',
      reservedMicros: 0,
    })
  }
  revoke(owner: string, estimateId: string) {
    const e = this.estimates.get(estimateId)
    if (!e || e.owner !== owner) return Promise.resolve(null)
    let n = 0
    for (const l of this.links.values())
      if (l.estimateId === estimateId && !l.revoked) {
        l.revoked = true
        n += 1
      }
    return Promise.resolve(n)
  }
  resolveLink(tokenHash: string): Promise<ResolvedLink | null> {
    const l = this.links.get(tokenHash)
    return Promise.resolve(
      l && !l.revoked ? { snapshot: l.snapshot, logoPath: l.logoPath, linkId: l.estimateId } : null,
    )
  }
  /** Links whose expiry has passed: peekLink answers null for them, as the SQL does. */
  expired = new Set<string>()
  peeks = 0
  peekLink(tokenHash: string): Promise<ResolvedLink | null> {
    this.peeks += 1
    if (this.expired.has(tokenHash)) return Promise.resolve(null)
    return this.resolveLink(tokenHash)
  }
  async recordView(tokenHash: string) {
    const r = await this.resolveLink(tokenHash)
    const l = this.links.get(tokenHash)
    if (r && l) l.views += 1
    return r
  }
  rateLimitTake() {
    return Promise.resolve(this.rateAllowed)
  }
  orders: { id: string; owner: string; session?: string }[] = []
  credits: { eventId: string; sessionId: string; eventType: string; paymentStatus: string }[] = []
  createOrder(owner: string) {
    if (this.orders.length >= 10) return Promise.resolve({ outcome: 'rate_limited' as const })
    const id = crypto.randomUUID()
    this.orders.push({ id, owner })
    return Promise.resolve({ outcome: 'created' as const, orderId: id, priceCents: 1000 })
  }
  attachCheckoutSession(orderId: string, sessionId: string) {
    const o = this.orders.find((x) => x.id === orderId)
    if (o) o.session = sessionId
    return Promise.resolve()
  }
  creditCheckout(e: {
    eventId: string
    sessionId: string
    eventType: string
    paymentStatus: string
  }) {
    if (this.credits.some((c) => c.eventId === e.eventId)) return Promise.resolve('duplicate')
    this.credits.push(e)
    return Promise.resolve('credited')
  }
  houses = new Map<string, HouseMembership>()
  nextSteps = new Map<string, { label: string; url: string }>()
  outbox: (OutboxRow & { delivered: boolean; attempts: number; error?: string })[] = []
  houseMember(owner: string) {
    return Promise.resolve(this.houses.get(owner) ?? null)
  }
  recordHouseCheck(owner: string, house: HouseMembership['house'] | null, isAdmin = false) {
    const now = new Date().toISOString()
    if (house) this.houses.set(owner, { house, isAdmin, checkedAt: now, confirmedAt: now })
    else this.houses.delete(owner)
    return Promise.resolve()
  }
  touchHouseCheck(owner: string) {
    const h = this.houses.get(owner)
    if (h) h.checkedAt = new Date().toISOString()
    return Promise.resolve()
  }
  setNextStep(versionId: string, label: string, url: string) {
    if (!this.nextSteps.has(versionId)) this.nextSteps.set(versionId, { label, url })
    return Promise.resolve()
  }
  /** Round 13: answers by link (the fake's linkId is the estimate id), views by link. */
  responses = new Map<
    string,
    {
      id: string
      estimateId: string
      answer: string
      message: string | null
      answeredAt: string
      emailed: boolean
    }
  >()
  respondCalls = 0
  emailBusiness: { to: string; name: string; house?: boolean } | null = {
    to: 'office@example.com',
    name: 'Doyle Plumbing',
  }
  async respondToLink(
    tokenHash: string,
    answer: string,
    message: string | null,
  ): Promise<RespondOutcome> {
    this.respondCalls += 1
    const l = this.links.get(tokenHash)
    if (!l || l.revoked || this.expired.has(tokenHash)) return { outcome: 'not_available' }
    if (l.views === 0) return { outcome: 'not_viewed' }
    let r = this.responses.get(l.estimateId)
    let created = false
    if (!r) {
      r = {
        id: crypto.randomUUID(),
        estimateId: l.estimateId,
        answer,
        message,
        answeredAt: '2026-12-08T12:00:00.000Z',
        emailed: false,
      }
      this.responses.set(l.estimateId, r)
      created = true
    }
    const stored = { answer: r.answer, message: r.message, answeredAt: r.answeredAt }
    if (r.answer !== answer) return { outcome: 'conflict', ...stored }
    return { outcome: 'answered', created, responseId: r.id, estimateId: r.estimateId, ...stored }
  }
  linkResponse(linkId: string) {
    const r = this.responses.get(linkId)
    return Promise.resolve(
      r ? { answer: r.answer, message: r.message, answeredAt: r.answeredAt } : null,
    )
  }
  /** Round 13d: set by tests; the SQL behind them is proven in supabase/tests/responses.sql. */
  earlier = new Map<string, { answer: string; answeredAt: string }>()
  deadAnswers = new Map<
    string,
    {
      answer: string
      answeredAt: string
      business: { name: string; phone: string | null; email: string | null }
    }
  >()
  earlierResponse(linkId: string) {
    return Promise.resolve(this.earlier.get(linkId) ?? null)
  }
  answeredDeadLink(tokenHash: string) {
    return Promise.resolve(this.deadAnswers.get(tokenHash) ?? null)
  }
  emailErrors = new Map<string, string>()
  noteResponseEmailError(responseId: string, error: string) {
    this.emailErrors.set(responseId, error)
    return Promise.resolve()
  }
  claimResponseEmail(responseId: string) {
    const r = [...this.responses.values()].find((x) => x.id === responseId)
    if (!r || r.emailed || !this.emailBusiness || this.emailBusiness.house)
      return Promise.resolve(null)
    r.emailed = true
    return Promise.resolve({
      to: this.emailBusiness.to,
      businessName: this.emailBusiness.name,
      customerName: 'Aoife Byrne',
      jobTitle: 'Bathroom refit',
      estimateId: r.estimateId,
      answer: r.answer,
      message: r.message,
    })
  }
  nextStepForLink(linkId: string) {
    return Promise.resolve(this.nextSteps.get(linkId) ?? null)
  }
  outboxClaim(limit: number, estimateId: string | null) {
    const due = this.outbox
      .filter((r) => !r.delivered && (estimateId === null || r.estimateId === estimateId))
      .slice(0, limit)
    for (const r of due) r.attempts += 1
    return Promise.resolve(
      due.map(({ id, estimateId, versionId, kind, payload }) => ({
        id,
        estimateId,
        versionId,
        kind,
        payload,
      })),
    )
  }
  outboxDelivered(id: number) {
    const r = this.outbox.find((x) => x.id === id)
    if (r) r.delivered = true
    return Promise.resolve()
  }
  outboxGiveUp(id: number, error: string) {
    const r = this.outbox.find((x) => x.id === id)
    if (r) Object.assign(r, { error, delivered: true, gaveUp: true })
    return Promise.resolve()
  }
  outboxFailed(id: number, error: string) {
    const r = this.outbox.find((x) => x.id === id)
    if (r) r.error = error
    return Promise.resolve()
  }
  salesFlag: boolean | null = null
  setSalesFlag(open: boolean) {
    this.salesFlag = open
    return Promise.resolve()
  }
  cronSecretValue: string | null = 'cron-secret'
  cronSecret() {
    return Promise.resolve(this.cronSecretValue)
  }
}

export class FakeStorage implements Storage {
  audio = new Map<string, { bytes: Uint8Array; contentType: string }>()
  removed: string[] = []
  getAudio(path: string) {
    return Promise.resolve(this.audio.get(path) ?? null)
  }
  removeAudio(paths: string[]) {
    this.removed.push(...paths)
    for (const p of paths) this.audio.delete(p)
    return Promise.resolve()
  }
  signLogo(path: string) {
    return Promise.resolve(`https://api.example.com/storage/v1/object/sign/logos/${path}?token=t`)
  }
  logos = new Map<string, { bytes: Uint8Array; contentType: string }>()
  getLogo(path: string, maxBytes: number) {
    const logo = this.logos.get(path)
    return Promise.resolve(logo && logo.bytes.length <= maxBytes ? logo : null)
  }
}

export function fakeExtractor(output: unknown, fail = false): Extractor & { calls: string[] } {
  const calls: string[] = []
  return {
    provider: 'fake',
    model: 'fake-1',
    calls,
    extract(notes) {
      calls.push(notes)
      if (fail) return Promise.reject(new Error('boom'))
      return Promise.resolve({ output, inputTokens: 900, outputTokens: 200 })
    },
  }
}

export function fakeTranscriber(text: string, durationSeconds = 60): Transcriber {
  return {
    provider: 'fake-stt',
    model: 'fake-stt-1',
    transcribe: () => Promise.resolve({ text, durationSeconds }),
  }
}
