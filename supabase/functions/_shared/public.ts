// The customer's side, reachable with the anon key only: public-estimate (the landing before the
// tap: the sender's name and logo, nothing else) and public-estimate-view (the explicit "View
// estimate" tap: records delivery evidence once and returns the allowlisted snapshot). Invalid,
// expired and revoked tokens all get the same `not_available` answer. Tokens travel in the POST
// body, never the URL, so no gateway or proxy log holds one.
import {
  depositRuleRead,
  EstimateOptionsSchema,
  readDepositRule,
  formatQuoteNumber,
  isNextStepUrl,
  PublicRequestSchema,
  PublicRespondRequestSchema,
  PublicSnapshotSchema,
  TokenSchema,
} from '../_lib/estimate/index.ts'
import { depositFor } from '../_lib/pricing/index.ts'
import { clientAddress, hmacHex, sha256Hex } from './crypto.ts'
import { fail, ok, type HandlerResult } from './http.ts'
import type { Db, ResolvedLink, Storage, StoredResponse } from './types.ts'

export type PublicDeps = {
  db: Db
  storage: Storage | null
  /** Keys the address hash for the rate limiter. */
  addressSecret: string
  /** Round 3: after a view of a link, deliver any bridge event it queued (never awaited). */
  afterView?: () => void
  /** Round 17: after any view (push_claim sends only for a first view, once; never awaited). */
  afterAnyView?: (linkId: string) => void
  /** Round 13: after a new answer is stored: the email and the bridge (never awaited). */
  afterAnswer?: (answer: { responseId: string; estimateId: string }) => void
}

/** Per address per hour. Generous for a customer, tight for anyone guessing tokens. */
export const PUBLIC_LIMITS = { public_read: 120, public_view: 30, public_respond: 30 } as const
const LOGO_URL_SECONDS = 600

const NOT_AVAILABLE = { status: 'not_available' } as const

async function limited(req: Request, deps: PublicDeps, bucket: keyof typeof PUBLIC_LIMITS) {
  const hash = await hmacHex(clientAddress(req.headers), deps.addressSecret)
  return !(await deps.db.rateLimitTake(bucket, hash, PUBLIC_LIMITS[bucket]))
}

async function logoUrl(link: ResolvedLink, deps: PublicDeps): Promise<string | null> {
  if (!link.logoPath || !deps.storage) return null
  try {
    return await deps.storage.signLogo(link.logoPath, LOGO_URL_SECONDS)
  } catch {
    return null
  }
}

/** The stored answer for a link, or null (also when it cannot be read: the page still shows). */
async function storedResponse(
  link: ResolvedLink,
  deps: PublicDeps,
): Promise<StoredResponse | null> {
  if (!link.linkId) return null
  return await deps.db.linkResponse(link.linkId).catch(() => null)
}

/** Round 14: the job's live quote, for the "There's a quote for this job now" block. */
async function quoteNotice(link: ResolvedLink, deps: PublicDeps) {
  if (!link.linkId) return {}
  const q = await deps.db.quoteForEstimateLink(link.linkId).catch(() => null)
  return q ? { quote: { quoteNumber: formatQuoteNumber(q.quoteNumber), sentAt: q.sentAt } } : {}
}

/** Round 15: an options estimate's three options for the customer (no exact figures). */
async function optionsFor(link: ResolvedLink, deps: PublicDeps) {
  if (!link.linkId) return {}
  const stored = await deps.db.versionOptions(link.linkId).catch(() => null)
  const parsed = stored ? EstimateOptionsSchema.safeParse(stored) : null
  if (!parsed?.success) return {}
  return {
    presentation: 'options',
    options: parsed.data.items.map((i) => ({
      key: i.key,
      name: i.name,
      summary: i.summary,
      points: i.points,
      priceCents: i.priceCents,
      // Round 16: as stored with the option; versions from before carry none and read as 10%.
      deposit: i.deposit ?? depositFor(i.priceCents),
      // Round 17: the payment plan as stored (null on versions from before).
      plan: i.plan ?? null,
    })),
    depositRule: depositRuleRead(readDepositRule(parsed.data.depositRule)),
  }
}

/** The stored snapshot, re-checked against the strict allowlist before it leaves. */
function allowlisted(snapshot: unknown, logo: string | null) {
  const parsed = PublicSnapshotSchema.safeParse(snapshot)
  if (!parsed.success) return null
  return { ...parsed.data, business: { ...parsed.data.business, logoUrl: logo } }
}

export async function handlePublicEstimate(
  req: Request,
  body: unknown,
  deps: PublicDeps,
): Promise<HandlerResult> {
  if (await limited(req, deps, 'public_read')) return fail('rate_limited', 429)
  const parsed = PublicRequestSchema.safeParse(body)
  if (!parsed.success) return ok(NOT_AVAILABLE)
  const tokenHash = await sha256Hex(parsed.data.token)
  const link = await deps.db.resolveLink(tokenHash)
  if (!link) {
    // Round 13d: a dead link that was answered says so, with the sender's contact. A dead link
    // with no answer, and any unknown token, read exactly as before.
    const answered = await deps.db.answeredDeadLink(tokenHash).catch(() => null)
    return ok(answered ? { ...NOT_AVAILABLE, answered } : NOT_AVAILABLE)
  }
  const snapshot = allowlisted(link.snapshot, null)
  if (!snapshot) return ok(NOT_AVAILABLE)
  return ok({
    status: 'available',
    business: {
      name: snapshot.business.name,
      logoUrl: await logoUrl(link, deps),
      initials: snapshot.business.initials,
    },
    ...(snapshot.house ? { house: true } : {}),
    response: await storedResponse(link, deps),
    ...(await quoteNotice(link, deps)),
  })
}

export async function handlePublicView(
  req: Request,
  body: unknown,
  deps: PublicDeps,
): Promise<HandlerResult> {
  if (await limited(req, deps, 'public_view')) return fail('rate_limited', 429)
  const parsed = PublicRequestSchema.safeParse(body)
  if (!parsed.success) return ok(NOT_AVAILABLE)
  const link = await deps.db.recordView(await sha256Hex(parsed.data.token))
  if (!link) return ok(NOT_AVAILABLE)
  const estimate = allowlisted(link.snapshot, await logoUrl(link, deps))
  if (!estimate) return ok(NOT_AVAILABLE)
  if (estimate.house) deps.afterView?.()
  if (link.linkId) deps.afterAnyView?.(link.linkId)
  // The next step lives beside the immutable snapshot; its host is checked again on the way out.
  const next = link.linkId ? await deps.db.nextStepForLink(link.linkId).catch(() => null) : null
  const response = await storedResponse(link, deps)
  // Round 13d: the latest answer on an earlier version, only when there is one.
  const earlier = link.linkId ? await deps.db.earlierResponse(link.linkId).catch(() => null) : null
  const offered = await optionsFor(link, deps)
  const extra = {
    ...offered,
    ...(earlier ? { earlierResponse: earlier } : {}),
    ...(await quoteNotice(link, deps)),
  }
  if (next && isNextStepUrl(next.url) && next.label.length <= 60)
    return ok({ status: 'viewed', estimate: { ...estimate, nextStep: next }, response, ...extra })
  return ok({ status: 'viewed', estimate, response, ...extra })
}

/**
 * POST public-estimate-respond (round 13): the customer's answer, after viewing. Idempotent: the
 * same answer again is 200 with the stored one; a different answer is 409 conflict with the stored
 * one. Not viewed yet is 409 not_viewed. Unknown, withdrawn, expired and superseded links read as
 * not_available, like the other public answers. No money effect.
 */
export async function handlePublicRespond(
  req: Request,
  body: unknown,
  deps: PublicDeps,
): Promise<HandlerResult> {
  if (await limited(req, deps, 'public_respond')) return fail('rate_limited', 429)
  const token = TokenSchema.safeParse((body as { token?: unknown } | null)?.token)
  if (!token.success) return ok(NOT_AVAILABLE)
  const parsed = PublicRespondRequestSchema.safeParse(body)
  if (!parsed.success) {
    const tooLong = parsed.error.issues.some((i) => i.message === 'too_long')
    return fail('bad_request', 400, tooLong ? { reason: 'message_too_long' } : {})
  }
  const { answer, message } = parsed.data
  const r = await deps.db.respondToLink(await sha256Hex(token.data), answer, message)
  if (r.outcome === 'not_available' || r.outcome === 'expired') return ok(NOT_AVAILABLE)
  if (r.outcome === 'not_viewed') return fail('not_viewed', 409)
  // Round 14: once a quote is sent, the customer answers the price, not the range.
  if (r.outcome === 'quote_sent') return fail('quote_sent', 409)
  // Round 15: an options estimate is answered by picking an option (public-estimate-choose).
  if (r.outcome === 'options_estimate') return fail('options_estimate', 409)
  const response = { answer: r.answer, message: r.message, answeredAt: r.answeredAt }
  if (r.outcome === 'conflict') return fail('conflict', 409, { response })
  if (r.created) deps.afterAnswer?.({ responseId: r.responseId, estimateId: r.estimateId })
  return ok({ status: 'answered', response })
}
