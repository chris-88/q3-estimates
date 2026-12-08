// POST /publish: check the estimate with canPublish, price it here with the shared engine (the
// client's figures are only compared, never trusted), write the immutable version and snapshot,
// and return the share link once. Only the token's SHA-256 is stored.
import {
  buildPublicSnapshot,
  canPublish,
  DetailedInputSchema,
  emptyDetailed,
  asHouseEstimate,
  houseIdentity,
  PriceModeSchema,
  PublishRequestSchema,
  readScope,
  SingleInputSchema,
  type EstimateForPublish,
} from '../_lib/estimate/index.ts'
import { randomToken, sha256Hex } from './crypto.ts'
import { fail, ok, type HandlerResult } from './http.ts'
import { LINK_ORIGIN } from './link.ts'
import type { BusinessRow, Db, EstimateRow } from './types.ts'

export type PublishDeps = {
  db: Db
  now: () => Date
  /** Round 3: after an enquiry-linked publish, deliver its bridge events (never awaited). */
  afterEnquiryPublish?: (estimateId: string) => void
}

/**
 * The address customers are sent (round 12): the `link` function answers it with the preview and
 * passes them on to the customer page. Links sent before keep the old `/#/e/<token>` address.
 */
export const shareUrl = (token: string) => `${LINK_ORIGIN}/${token}`

/** The stored row in the shape canPublish takes. Unreadable inputs read as empty. */
export function toPublishable(row: EstimateRow, channel: string): EstimateForPublish {
  const detailed = DetailedInputSchema.safeParse(row.detailedInputs)
  const single = SingleInputSchema.safeParse(row.singleInputs)
  const mode = PriceModeSchema.safeParse(row.priceMode)
  return {
    scope: readScope(row.draft),
    pricing: {
      mode: mode.success ? mode.data : 'detailed',
      detailed: detailed.success ? detailed.data : emptyDetailed(),
      single: single.success ? single.data : { centralCents: null },
      rangePct: row.rangePct,
    },
    delivery: { channel, customerEmail: row.customerEmail, customerPhone: row.customerPhone },
    taxMode: row.taxMode,
    taxRatePct: row.taxRatePct,
  }
}

const identity = (b: BusinessRow | null) => ({
  name: b?.name ?? null,
  email: b?.email ?? null,
  phone: b?.phone ?? null,
  taxMode: b?.taxMode ?? null,
  taxRatePct: b?.taxRatePct ?? null,
})

export async function handlePublish(
  owner: string,
  body: unknown,
  deps: PublishDeps,
): Promise<HandlerResult> {
  const parsed = PublishRequestSchema.safeParse(body)
  if (!parsed.success) return fail('bad_request', 400)
  const req = parsed.data

  const [row, business, membership] = await Promise.all([
    deps.db.getEstimate(owner, req.estimateId),
    deps.db.getBusiness(owner),
    deps.db.houseMember(owner),
  ])
  if (!row) return fail('not_found', 404)

  // A house member sends as Q3 Interiors: house details, VAT included, no businesses row needed.
  const house = membership?.house ?? null
  const own = toPublishable(row, req.channel)
  const publishable = house ? asHouseEstimate(own) : own
  const sender = house ? houseIdentity(house) : identity(business)
  const check = canPublish(publishable, sender)
  if (!check.ok) return fail('not_publishable', 422, { missing: check.missing })

  const { quote } = check
  if (
    quote.lowerCents !== req.confirmedLowerCents ||
    quote.upperCents !== req.confirmedUpperCents
  ) {
    return fail('price_changed', 409, {
      lowerCents: quote.lowerCents,
      upperCents: quote.upperCents,
    })
  }

  const scope = readScope(row.draft)
  const snapshot = buildPublicSnapshot({
    scope,
    business: { ...sender, initials: house ? 'Q3' : (business?.initials ?? null) },
    range: { lowerCents: quote.lowerCents, upperCents: quote.upperCents },
    taxLabel: check.taxLabel,
    publishedAt: deps.now(),
    house: house !== null,
  })

  const token = randomToken()
  const result = await deps.db.publish({
    owner,
    estimateId: req.estimateId,
    publishKey: req.idempotencyKey,
    tokenHash: await sha256Hex(token),
    formulaVersion: quote.formulaVersion,
    priceInput: quote.input,
    quote,
    lowerCents: quote.lowerCents,
    centralCents: quote.centralCents,
    upperCents: quote.upperCents,
    snapshot,
    logoPath: house ? null : (business?.logoPath ?? null),
    channel: req.channel,
  })
  if (result.outcome === 'not_found') return fail('not_found', 404)
  // 50 new estimates a day per account (revisions do not count).
  if (result.outcome === 'rate_limited') return fail('rate_limited', 429, { reason: result.reason })
  // The hold is taken in the same transaction as the version: nothing was published.
  if (result.outcome === 'insufficient_balance')
    return fail('insufficient_balance', 402, {
      requiredMicros: result.requiredMicros,
      availableMicros: result.availableMicros,
      shortfallMicros: result.shortfallMicros,
    })

  if (row.enquiryRef) deps.afterEnquiryPublish?.(req.estimateId)

  return ok({
    status: 'published',
    versionId: result.versionId,
    versionNumber: result.versionNumber,
    url: shareUrl(token),
    expiresAt: result.expiresAt,
    reservedMicros: result.reservedMicros,
  })
}
