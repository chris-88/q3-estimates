// The customer's side, reachable with the anon key only: public-estimate (the landing before the
// tap: the sender's name and logo, nothing else) and public-estimate-view (the explicit "View
// estimate" tap: records delivery evidence once and returns the allowlisted snapshot). Invalid,
// expired and revoked tokens all get the same `not_available` answer. Tokens travel in the POST
// body, never the URL, so no gateway or proxy log holds one.
import { isNextStepUrl, PublicRequestSchema, PublicSnapshotSchema } from '../_lib/estimate/index.ts'
import { clientAddress, hmacHex, sha256Hex } from './crypto.ts'
import { fail, ok, type HandlerResult } from './http.ts'
import type { Db, ResolvedLink, Storage } from './types.ts'

export type PublicDeps = {
  db: Db
  storage: Storage | null
  /** Keys the address hash for the rate limiter. */
  addressSecret: string
  /** Round 3: after a view of a link, deliver any bridge event it queued (never awaited). */
  afterView?: () => void
}

/** Per address per hour. Generous for a customer, tight for anyone guessing tokens. */
export const PUBLIC_LIMITS = { public_read: 120, public_view: 30 } as const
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
  const link = await deps.db.resolveLink(await sha256Hex(parsed.data.token))
  if (!link) return ok(NOT_AVAILABLE)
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
  // The next step lives beside the immutable snapshot; its host is checked again on the way out.
  const next = link.linkId ? await deps.db.nextStepForLink(link.linkId).catch(() => null) : null
  if (next && isNextStepUrl(next.url) && next.label.length <= 60)
    return ok({ status: 'viewed', estimate: { ...estimate, nextStep: next } })
  return ok({ status: 'viewed', estimate })
}
