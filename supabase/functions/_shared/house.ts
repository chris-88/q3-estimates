// House mode: who is Q3 staff (house-status), the enquiry prefill for staff (enquiry-prefill),
// and delivering the bridge outbox (events back to the staff console, and the customer's next
// step). The caller's email always comes from GoTrue, never from a request body.
import { EnquiryPrefillRequestSchema, isNextStepUrl } from '../_lib/estimate/index.ts'
import { BridgeError, type Bridge, type EstimateEvent } from './bridge.ts'
import { fail, ok, type HandlerResult } from './http.ts'
import type { Db, OutboxRow } from './types.ts'

export type Trader = { id: string; email: string | null }

/** How long an answer is trusted before the bridge is asked again. */
export const RECHECK_AFTER_MS = 60 * 60 * 1000

export const NEXT_STEP_LABEL = 'Get my quote'

export async function handleHouseStatus(
  trader: Trader,
  deps: { db: Db; bridge: Bridge | null; now: () => Date },
): Promise<HandlerResult> {
  const current = await deps.db.houseMember(trader.id)
  const fresh =
    current && deps.now().getTime() - new Date(current.checkedAt).getTime() < RECHECK_AFTER_MS
  if (!fresh && deps.bridge && trader.email) {
    try {
      const answer = await deps.bridge.staffCheck(trader.email)
      if (answer.staff) {
        await deps.db.recordHouseCheck(trader.id, answer.house)
        return ok({
          status: 'house',
          house: answer.house,
          confirmedAt: deps.now().toISOString(),
          stale: false,
        })
      }
      await deps.db.recordHouseCheck(trader.id, null)
      return ok({ status: 'not_house' })
    } catch (e) {
      console.error('house-status: bridge failed:', e instanceof BridgeError ? e.code : 'error')
      if (current) await deps.db.touchHouseCheck(trader.id)
    }
  }
  // The last known answer, while it is under 24 hours old (houseMember returns active rows only).
  if (!current) return ok({ status: 'not_house' })
  return ok({
    status: 'house',
    house: current.house,
    confirmedAt: current.confirmedAt,
    stale: !fresh,
  })
}

export async function handleEnquiryPrefill(
  trader: Trader,
  body: unknown,
  deps: { db: Db; bridge: Bridge | null },
): Promise<HandlerResult> {
  const parsed = EnquiryPrefillRequestSchema.safeParse(body)
  if (!parsed.success) return fail('bad_request', 400)
  if (!(await deps.db.houseMember(trader.id)) || !trader.email) return fail('not_house_member', 403)
  if (!deps.bridge) return fail('bridge_unavailable', 503)
  try {
    const prefill = await deps.bridge.enquiryPrefill(parsed.data.enquiryId, trader.email)
    if (!prefill) return fail('not_found', 404)
    const { quoteRequestUrl: _url, ...enquiry } = prefill
    return ok({ status: 'prefill', enquiry })
  } catch (e) {
    console.error('enquiry-prefill: bridge failed:', e instanceof BridgeError ? e.code : 'error')
    return fail('bridge_unavailable', 503)
  }
}

/** Fetch and store the customer's next step for a version; true when there is nothing left to do. */
export async function fetchNextStep(
  db: Db,
  bridge: Bridge,
  row: { versionId: string; enquiryId: string; staffEmail: string },
): Promise<boolean> {
  const prefill = await bridge.enquiryPrefill(row.enquiryId, row.staffEmail)
  const url = prefill?.quoteRequestUrl
  if (url && isNextStepUrl(url)) {
    await db.setNextStep(row.versionId, NEXT_STEP_LABEL, url)
    return true
  }
  // No link for this enquiry (or not a booking-site link): nothing to offer, nothing to retry.
  return true
}

function eventFrom(row: OutboxRow): EstimateEvent | null {
  const p = row.payload as Partial<EstimateEvent> & { kind?: string }
  if (!p.enquiryId || !p.staffEmail || !p.estimateId || typeof p.version !== 'number') return null
  if (p.kind !== 'sent' && p.kind !== 'viewed' && p.kind !== 'withdrawn') return null
  return {
    enquiryId: p.enquiryId,
    staffEmail: p.staffEmail,
    kind: p.kind,
    estimateId: p.estimateId,
    version: p.version,
    rangeLowCents: Number(p.rangeLowCents),
    rangeHighCents: Number(p.rangeHighCents),
    vatLabel: p.vatLabel ?? null,
    statusUrl: String(p.statusUrl),
    at: String(p.at),
  }
}

/**
 * Deliver due outbox rows (all, or one estimate's). Each claimed row is leased first, so a crash
 * or an outage only delays it; a failure is recorded and retried with back-off. Never throws.
 */
export async function deliverOutbox(
  db: Db,
  bridge: Bridge | null,
  opts: { limit?: number; estimateId?: string } = {},
): Promise<{ delivered: number; failed: number }> {
  if (!bridge) return { delivered: 0, failed: 0 }
  let delivered = 0
  let failed = 0
  let rows: OutboxRow[]
  try {
    rows = await db.outboxClaim(opts.limit ?? 50, opts.estimateId ?? null)
  } catch {
    return { delivered, failed }
  }
  for (const row of rows) {
    try {
      if (row.kind === 'next_step') {
        const p = row.payload as { enquiryId?: string; staffEmail?: string }
        if (p.enquiryId && p.staffEmail)
          await fetchNextStep(db, bridge, {
            versionId: row.versionId,
            enquiryId: p.enquiryId,
            staffEmail: p.staffEmail,
          })
      } else {
        const event = eventFrom(row)
        if (event) await bridge.estimateEvent(event)
      }
      await db.outboxDelivered(row.id)
      delivered += 1
    } catch (e) {
      failed += 1
      await db
        .outboxFailed(row.id, e instanceof BridgeError ? e.code : 'error')
        .catch(() => undefined)
    }
  }
  return { delivered, failed }
}
