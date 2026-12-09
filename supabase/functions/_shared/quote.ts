// Quotes (round 14): the tradesman sends one exact price for a job; the customer reads it and
// accepts it or says no. Free: nothing here touches the ledger or a hold. Not for house members.
//   quote-publish         (signed in)  send a quote version, mint its link (e.q3interiors.ie)
//   public-quote          (anon key)   read it by its token, or by the estimate's own token
//   public-quote-respond  (anon key)   the customer's answer, one per link, final
// Tokens travel in the POST body only; nothing here logs.
import {
  dublinDate,
  formatQuoteNumber,
  PublicQuoteRequestSchema,
  PublicQuoteRespondRequestSchema,
  PublicSnapshotSchema,
  QUOTE_DEFAULT_VALID_DAYS,
  QuotePublishRequestSchema,
  QuoteSnapshotSchema,
} from '../_lib/estimate/index.ts'
import { clientAddress, hmacHex, randomToken, sha256Hex } from './crypto.ts'
import { fail, ok, type HandlerResult } from './http.ts'
import { LINK_ORIGIN } from './link.ts'
import type { Db, QuoteRead, Storage } from './types.ts'

export type QuotePublishDeps = { db: Db; now: () => Date }

const DAY = 24 * 60 * 60 * 1000

/** Today's date in Dublin plus `days`, as YYYY-MM-DD. */
export function dublinDatePlus(now: Date, days: number): string {
  return dublinDate(new Date(now.getTime() + days * DAY))
}

export async function handleQuotePublish(
  owner: string,
  body: unknown,
  deps: QuotePublishDeps,
): Promise<HandlerResult> {
  const parsed = QuotePublishRequestSchema.safeParse(body)
  if (!parsed.success) {
    const tooLong = parsed.error.issues.some((i) => i.message === 'too_long')
    return fail('bad_request', 400, tooLong ? { reason: 'note_too_long' } : {})
  }
  const req = parsed.data
  if (await deps.db.houseMember(owner)) return fail('not_for_house', 403)
  const [estimate, business] = await Promise.all([
    deps.db.estimateForQuote(owner, req.estimateId),
    deps.db.getBusiness(owner),
  ])
  if (!estimate) return fail('not_found', 404)
  if (!estimate.currentVersionId) return fail('not_sent', 409)
  const sent = PublicSnapshotSchema.safeParse(estimate.snapshot)
  if (!sent.success) return fail('not_sent', 409)
  if (sent.data.house) return fail('not_for_house', 403)
  if (estimate.currentVersionId !== req.estimateVersionId) return fail('version_changed', 409)

  const now = deps.now()
  const validUntil = req.validUntil ?? dublinDatePlus(now, QUOTE_DEFAULT_VALID_DAYS)
  const scope = req.scope ?? {
    inclusions: sent.data.inclusions,
    exclusions: sent.data.exclusions,
    exclusionsNoneSpecified: sent.data.exclusionsNoneSpecified,
  }
  const contact = business ?? null
  const snapshot = QuoteSnapshotSchema.safeParse({
    schemaVersion: 1,
    business: {
      name: contact?.name?.trim() || sent.data.business.name,
      logoUrl: null,
      initials: contact?.initials?.trim() || sent.data.business.initials,
      phone: contact ? contact.phone : sent.data.business.phone,
      email: contact ? contact.email : sent.data.business.email,
    },
    jobTitle: sent.data.jobTitle,
    priceCents: req.priceCents,
    taxLabel: sent.data.taxLabel,
    inclusions: scope.inclusions,
    exclusions: scope.exclusions,
    exclusionsNoneSpecified: scope.exclusions.length === 0 && scope.exclusionsNoneSpecified,
    note: req.note,
    validUntil,
    quotedOn: dublinDate(now),
    estimateDate: sent.data.estimateDate,
  })
  if (!snapshot.success) return fail('bad_request', 400)
  const taxMode = (estimate.priceInput as { tax?: { mode?: unknown } } | null)?.tax?.mode

  const token = randomToken()
  const r = await deps.db.publishQuote({
    owner,
    estimateId: req.estimateId,
    estimateVersionId: req.estimateVersionId,
    publishKey: req.idempotencyKey,
    tokenHash: await sha256Hex(token),
    priceCents: req.priceCents,
    taxMode: typeof taxMode === 'string' ? taxMode : null,
    taxLabel: sent.data.taxLabel,
    validUntil,
    note: req.note,
    snapshot: snapshot.data,
    logoPath: business?.logoPath ?? estimate.logoPath,
    channel: req.channel,
  })
  switch (r.outcome) {
    case 'published':
      return ok({
        status: 'published',
        quoteNumber: formatQuoteNumber(r.quoteNumber),
        versionNumber: r.versionNumber,
        url: `${LINK_ORIGIN}/${token}`,
        validUntil: r.validUntil,
      })
    case 'house':
      return fail('not_for_house', 403)
    case 'not_sent':
      return fail('not_sent', 409)
    case 'version_changed':
      return fail('version_changed', 409)
    case 'bad_valid_until':
      return fail('bad_request', 400, { reason: 'valid_until' })
    default:
      return fail('not_found', 404)
  }
}

export type PublicQuoteDeps = {
  db: Db
  storage: Storage | null
  addressSecret: string
  /** Q3E_QUOTE_ACCEPT_ENABLED: when false the page shows no answers and answers are refused. */
  answersEnabled: boolean
  afterAnswer?: (answer: { responseId: string; estimateId: string }) => void
}

/** Per address per hour, as public-estimate (reads) and public-estimate-view (answers). */
export const QUOTE_LIMITS = { public_quote: 120, public_quote_respond: 30 } as const
const NOT_AVAILABLE = { status: 'not_available' } as const
const LOGO_URL_SECONDS = 600

async function limited(req: Request, deps: PublicQuoteDeps, bucket: keyof typeof QUOTE_LIMITS) {
  const hash = await hmacHex(clientAddress(req.headers), deps.addressSecret)
  return !(await deps.db.rateLimitTake(bucket, hash, QUOTE_LIMITS[bucket]))
}

/** The quote link a request names: by its own token, or by the estimate's live token. */
async function linkFor(body: { token?: string; estimateToken?: string }, deps: PublicQuoteDeps) {
  const token = body.token ?? body.estimateToken
  if (!token) return null
  return await deps.db.resolveQuoteLink(await sha256Hex(token), !body.token)
}

async function logoUrl(path: string | null, deps: PublicQuoteDeps) {
  if (!path || !deps.storage) return null
  return await deps.storage.signLogo(path, LOGO_URL_SECONDS).catch(() => null)
}

async function present(read: QuoteRead, deps: PublicQuoteDeps) {
  const parsed = QuoteSnapshotSchema.safeParse(read.snapshot)
  if (!parsed.success) return NOT_AVAILABLE
  const q = parsed.data
  const quoteNumber = formatQuoteNumber(read.quoteNumber)
  if (read.state === 'dead') {
    if (!read.response) return NOT_AVAILABLE
    return {
      ...NOT_AVAILABLE,
      answered: {
        answer: read.response.answer,
        answeredAt: read.response.answeredAt,
        business: { name: q.business.name, phone: q.business.phone, email: q.business.email },
      },
    }
  }
  const logo = await logoUrl(read.logoPath, deps)
  if (read.state === 'expired')
    return {
      status: 'expired',
      quoteNumber,
      validUntil: q.validUntil,
      business: { ...q.business, logoUrl: logo },
      response: read.response,
    }
  return {
    status: 'quote',
    quote: {
      ...q,
      business: { ...q.business, logoUrl: logo },
      quoteNumber,
      versionNumber: read.versionNumber,
      sentAt: read.sentAt,
    },
    response: read.response,
    answersEnabled: deps.answersEnabled,
    origin: read.origin ?? 'trader',
    option: read.option ?? null,
    deposit: read.deposit ?? null,
    paymentPlan: read.paymentPlan ?? null,
    depositTakenOn: read.depositTakenOn ?? null,
    startDate: read.startDate ?? null,
    depositRule: read.deposit
      ? {
          mode: read.depositMode ?? 'percent',
          pct: read.depositMode === 'materials' ? null : read.deposit.pct,
        }
      : null,
  }
}

/** POST public-quote. The first read of a live quote is its view. */
export async function handlePublicQuote(
  req: Request,
  body: unknown,
  deps: PublicQuoteDeps,
): Promise<HandlerResult> {
  if (await limited(req, deps, 'public_quote')) return fail('rate_limited', 429)
  const parsed = PublicQuoteRequestSchema.safeParse(body)
  if (!parsed.success) return ok(NOT_AVAILABLE)
  const linkId = await linkFor(parsed.data, deps)
  if (!linkId) return ok(NOT_AVAILABLE)
  const read = await deps.db.readQuoteLink(linkId, true)
  if (!read) return ok(NOT_AVAILABLE)
  return ok(await present(read, deps))
}

/** POST public-quote-respond: `accepted` or `declined`, one per quote link, final. */
export async function handlePublicQuoteRespond(
  req: Request,
  body: unknown,
  deps: PublicQuoteDeps,
): Promise<HandlerResult> {
  if (await limited(req, deps, 'public_quote_respond')) return fail('rate_limited', 429)
  const parsed = PublicQuoteRespondRequestSchema.safeParse(body)
  if (!parsed.success) {
    const issues = parsed.error.issues
    if (
      issues.some(
        (i) => i.path[0] === 'token' || i.path[0] === 'estimateToken' || i.message === 'one_token',
      )
    )
      return ok(NOT_AVAILABLE)
    const tooLong = issues.some((i) => i.message === 'too_long')
    return fail('bad_request', 400, tooLong ? { reason: 'message_too_long' } : {})
  }
  if (!deps.answersEnabled) return fail('quote_answers_off', 409)
  const linkId = await linkFor(parsed.data, deps)
  if (!linkId) return ok(NOT_AVAILABLE)
  const r = await deps.db.respondToQuote(linkId, parsed.data.answer, parsed.data.message)
  switch (r.outcome) {
    case 'not_viewed':
      return fail('not_viewed', 409)
    case 'expired':
      return fail('quote_expired', 409)
    case 'conflict':
      return fail('conflict', 409, {
        response: { answer: r.answer, message: r.message, answeredAt: r.answeredAt },
      })
    case 'answered':
      if (r.created) deps.afterAnswer?.({ responseId: r.responseId, estimateId: r.estimateId })
      return ok({
        status: 'answered',
        response: { answer: r.answer, message: r.message, answeredAt: r.answeredAt },
      })
    default:
      return ok(NOT_AVAILABLE)
  }
}
