import type { Page, Route } from '@playwright/test'
import {
  RESPONSE_MESSAGE_MAX,
  buildPublicSnapshot,
  asHouseEstimate,
  canPublish,
  cleanResponseMessage,
  houseIdentity,
  readScope,
  type PricingState,
} from '../src/lib/estimate/index.ts'
import type { World } from './fake-backend'

/**
 * The estimating half of the fake backend: the `estimates`, `estimate_versions` and
 * `share_links` tables, `mark_estimate_shared`, and the five edge functions,
 * with publish checks done by the real `canPublish` from src/lib/estimate. In memory only.
 */
export type FakeEstimate = Record<string, unknown> & { id: string }

export type EstimatesWorld = {
  estimates: FakeEstimate[]
  versions: Record<string, unknown>[]
  links: (Record<string, unknown> & { token: string })[]
  /** Whether `process` reads notes (false: answers ai_not_configured, the live state today). */
  aiConfigured: boolean
  /** Set for a Q3 Interiors staff member (house-status answers 'house'). */
  house: { name: string; phone: string | null; email: string | null } | null
  /** What enquiry-prefill answers: the enquiry, or an error status. */
  prefill: Record<string, unknown> | 'unavailable' | 'not_found'
  prefillCalls: string[]
  /** The house member is an admin (house-status `admin`). */
  houseAdmin: boolean
  /** Milliseconds each estimate update takes, as on a slow connection. */
  slowWritesMs: number
  /** estimate_responses (round 13): one per link; `token` ties it to the link here only. */
  responses: (Record<string, unknown> & { token: string })[]
  /** public-estimate-respond answers 429 / goes offline, for the customer page's error states. */
  respondFails: 'rate_limited' | 'offline' | null
  /** Each public-estimate-respond request, as sent. */
  respondCalls: Record<string, unknown>[]
  /** Round 14: quote_versions, quote_links and quote_responses, with the token kept here only. */
  quotes: Record<string, unknown>[]
  quoteLinks: (Record<string, unknown> & { token: string })[]
  quoteResponses: (Record<string, unknown> & { token: string })[]
  quoteCalls: Record<string, unknown>[]
  /** Q3E_QUOTE_ACCEPT_ENABLED=false. */
  quoteAnswersOff: boolean
  /** quote-publish answers 409 version_changed once (the estimate revised meanwhile). */
  quoteVersionChangedOnce: boolean
  /** The trader's own trader_profiles row (null: an account from before the two questions). */
  profile: Record<string, unknown> | null
  attributionCalls: Record<string, unknown>[]
  /** What admin_traders returns (filtered here by trade, county, interest and paying). */
  adminRows: Record<string, unknown>[]
  credits: {
    availableMicros: number
    reservedMicros: number
    freeRemaining: number
    salesConfigured: boolean
    /** Publish answers 402 whatever the summary says (balance spent elsewhere meanwhile). */
    refusePublish: boolean
    /** credit_summary answers 500. */
    summaryFails: boolean
    /** Per-estimate charge (docs/backend.md): free, held, charged or not_held; absent = not sent. */
    charges: Map<string, string>
    ledger: {
      id: number
      event_type: string
      amount_micros: number
      version_id: string | null
      created_at: string
    }[]
  }
  processCalls: Record<string, unknown>[]
  publishCalls: Record<string, unknown>[]
  sharedCalls: number
}

export function newEstimatesWorld(): EstimatesWorld {
  return {
    estimates: [],
    versions: [],
    links: [],
    aiConfigured: false,
    house: null,
    prefill: 'not_found',
    prefillCalls: [],
    houseAdmin: false,
    slowWritesMs: 0,
    responses: [],
    respondFails: null,
    respondCalls: [],
    quotes: [],
    quoteLinks: [],
    quoteResponses: [],
    quoteCalls: [],
    quoteAnswersOff: false,
    quoteVersionChangedOnce: false,
    // An account that has answered the two questions; tests of the interstitial set null.
    profile: {
      trades: ['plasterer'],
      counties: ['dublin'],
      q3_work_interest: false,
      product_emails: false,
      profile_complete: true,
    },
    attributionCalls: [],
    adminRows: [],
    credits: {
      availableMicros: 0,
      reservedMicros: 0,
      freeRemaining: 3,
      salesConfigured: false,
      refusePublish: false,
      summaryFails: false,
      charges: new Map(),
      ledger: [],
    },
    processCalls: [],
    publishCalls: [],
    sharedCalls: 0,
  }
}

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

function filterRows<T extends Record<string, unknown>>(rows: T[], params: URLSearchParams): T[] {
  let out = rows
  for (const [key, raw] of params) {
    if (['select', 'order', 'limit', 'offset'].includes(key)) continue
    if (raw.startsWith('eq.')) out = out.filter((r) => String(r[key]) === raw.slice(3))
    if (raw.startsWith('in.(')) {
      const values = raw.slice(4, -1).split(',')
      out = out.filter((r) => values.includes(String(r[key])))
    }
  }
  const limit = params.get('limit')
  return limit ? out.slice(0, Number(limit)) : out
}

const PRICE = 1_000_000

const PORT = Number(process.env.E2E_PORT ?? 4173)

function token(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return Buffer.from(bytes).toString('base64url')
}

function pricingOf(e: FakeEstimate): PricingState {
  return {
    mode: e.price_mode === 'single' ? 'single' : 'detailed',
    detailed: e.detailed_inputs as PricingState['detailed'],
    single: e.single_inputs as PricingState['single'],
    rangePct: (e.range_pct as number | null) ?? null,
  }
}

export async function fakeEstimates(page: Page, world: World, ew: EstimatesWorld) {
  const businessIdentity = () => {
    if (ew.house) return { ...houseIdentity(ew.house), initials: null }
    const b = world.business ?? {}
    return {
      name: (b.name as string) ?? null,
      email: (b.email as string) ?? null,
      phone: (b.phone as string) ?? null,
      taxMode: (b.tax_mode as string) ?? null,
      taxRatePct: (b.tax_rate_pct as number) ?? null,
      initials: (b.initials as string) ?? null,
    }
  }
  // As publish: a house member's estimate is priced "VAT included" at the default rate.
  const check = (e: FakeEstimate) => {
    const estimate = {
      scope: readScope(e.draft),
      pricing: pricingOf(e),
      delivery: {
        channel: (e.channel as string) ?? null,
        customerEmail: (e.customer_email as string) ?? null,
        customerPhone: (e.customer_phone as string) ?? null,
      },
      taxMode: (e.tax_mode as string) ?? null,
      taxRatePct: (e.tax_rate_pct as number) ?? null,
    }
    return canPublish(ew.house ? asHouseEstimate(estimate) : estimate, businessIdentity())
  }

  await page.route('**/rest/v1/estimates**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const single = (request.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    if (request.method() === 'GET') {
      const rows = filterRows(ew.estimates, url.searchParams)
      return json(route, 200, single ? rows[0] : rows)
    }
    if (request.method() === 'POST') {
      const body = request.postDataJSON() as Record<string, unknown>
      const now = new Date().toISOString()
      const row: FakeEstimate = {
        id: crypto.randomUUID(),
        state: 'draft',
        customer_name: null,
        customer_email: null,
        customer_phone: null,
        channel: null,
        tax_mode: null,
        tax_rate_pct: null,
        current_version_id: null,
        published_at: null,
        created_at: now,
        ...body,
        updated_at: now,
      }
      ew.estimates.unshift(row)
      return json(route, 201, single ? row : [row])
    }
    if (request.method() === 'PATCH') {
      const body = request.postDataJSON() as Record<string, unknown>
      const mode = body.tax_mode
      const rate = body.tax_rate_pct
      if (
        (mode != null && !['unset', 'none', 'included', 'plus'].includes(mode as string)) ||
        (rate != null && (typeof rate !== 'number' || rate <= 0 || rate > 100))
      )
        return json(route, 400, { code: '23514', message: 'violates check constraint (tax)' })
      if (ew.slowWritesMs) await new Promise((done) => setTimeout(done, ew.slowWritesMs))
      const rows = filterRows(ew.estimates, url.searchParams)
      for (const row of rows) {
        Object.assign(row, body, { updated_at: new Date().toISOString() })
      }
      // As PostgREST: the rows only when asked for them, one object when asked for one.
      if (!(request.headers()['prefer'] ?? '').includes('return=representation'))
        return route.fulfill({ status: 204 })
      if ((request.headers()['accept'] ?? '').includes('vnd.pgrst.object'))
        return rows.length === 1
          ? json(route, 200, rows[0])
          : json(route, 406, { code: 'PGRST116', message: 'not one row' })
      return json(route, 200, rows)
    }
    return json(route, 405, {})
  })

  await page.route('**/rest/v1/estimate_versions**', (route) => {
    const rows = filterRows(ew.versions, new URL(route.request().url()).searchParams)
    // As PostgREST: one object when one is asked for.
    if ((route.request().headers()['accept'] ?? '').includes('vnd.pgrst.object'))
      return rows.length === 1
        ? json(route, 200, rows[0])
        : json(route, 406, { code: 'PGRST116', message: 'not one row' })
    return json(route, 200, rows)
  })
  await page.route('**/rest/v1/share_links**', (route) => {
    const rows = filterRows(
      [...ew.links].reverse().map(({ token: _t, ...rest }) => rest),
      new URL(route.request().url()).searchParams,
    )
    return json(route, 200, rows)
  })
  await page.route('**/rest/v1/rpc/credit_summary', (route) => {
    const c = ew.credits
    if (c.summaryFails) return json(route, 500, { code: 'XX000', message: 'down' })
    return json(route, 200, {
      balanceMicros: c.availableMicros + c.reservedMicros,
      reservedMicros: c.reservedMicros,
      availableMicros: c.availableMicros,
      freeDraftLimit: 3,
      freeDraftsRemaining: c.freeRemaining,
      freeAllowanceApplies: c.freeRemaining > 0,
      tariffVersion: 'v1-flat-eur1',
      tariffApproved: true,
      salesEnabled: c.salesConfigured,
      pricePerEstimateMicros: PRICE,
      estimatesCovered: Math.floor(c.availableMicros / PRICE),
      estimates: ew.estimates.map((e) => {
        const charge = ew.house ? 'house' : (c.charges.get(e.id) ?? 'not_sent')
        return {
          estimateId: e.id,
          free: charge === 'free',
          billing: charge === 'free' ? 'free' : charge === 'house' ? 'house' : 'paid',
          charge,
          reservedMicros: charge === 'held' ? PRICE : 0,
          settledMicros: charge === 'charged' ? PRICE : 0,
          usageMicros: 0,
          unbilledMicros: 0,
          operations: 1,
        }
      }),
    })
  })
  await page.route('**/rest/v1/credit_ledger**', (route) =>
    json(route, 200, [...ew.credits.ledger].reverse()),
  )
  await page.route('**/rest/v1/trader_profiles**', async (route) => {
    const request = route.request()
    if (request.method() === 'GET') return json(route, 200, ew.profile ? [ew.profile] : [])
    // An update touches only an existing row, as PostgREST does.
    if (request.method() === 'PATCH' && !ew.profile) return json(route, 200, [])
    if (request.method() === 'POST' && ew.profile)
      return json(route, 409, { code: '23505', message: 'duplicate key' })
    const body = request.postDataJSON() as Record<string, unknown>
    // As the live checks: trades and counties are null or 1 to 40 keys, never an empty list.
    for (const list of ['trades', 'counties'])
      if (Array.isArray(body[list]) && (body[list] as unknown[]).length === 0)
        return json(route, 400, { code: '23514', message: `violates check constraint (${list})` })
    // Every column comes back, null when unset, as select=* does on the live table.
    const merged: Record<string, unknown> = {
      trades: null,
      trade_other: null,
      counties: null,
      q3_work_interest: false,
      product_emails: false,
      ...(ew.profile ?? {}),
      ...body,
    }
    const trades = merged.trades as unknown[] | undefined
    const counties = merged.counties as unknown[] | undefined
    ew.profile = {
      ...merged,
      profile_complete: (trades?.length ?? 0) > 0 && (counties?.length ?? 0) > 0,
    }
    const wantsRows = (request.headers()['prefer'] ?? '').includes('return=representation')
    if (request.method() === 'PATCH')
      return wantsRows ? json(route, 200, [ew.profile]) : route.fulfill({ status: 204 })
    return json(route, 201, [ew.profile])
  })
  await page.route('**/rest/v1/rpc/record_signup_attribution', (route) => {
    ew.attributionCalls.push(route.request().postDataJSON() as Record<string, unknown>)
    return json(route, 200, ew.attributionCalls.length === 1)
  })
  await page.route('**/rest/v1/rpc/admin_traders', (route) => {
    if (!ew.house || !ew.houseAdmin)
      return json(route, 403, { code: '42501', message: 'not an admin' })
    const b = route.request().postDataJSON() as Record<string, unknown>
    let rows = ew.adminRows
    if (b.p_trade) rows = rows.filter((r) => (r.trades as string[]).includes(String(b.p_trade)))
    if (b.p_county) rows = rows.filter((r) => (r.counties as string[]).includes(String(b.p_county)))
    if (b.p_interest === true) rows = rows.filter((r) => r.q3_work_interest === true)
    if (typeof b.p_paying === 'boolean') rows = rows.filter((r) => r.paying === b.p_paying)
    const offset = Number(b.p_offset ?? 0)
    const limit = Number(b.p_limit ?? 50)
    return json(
      route,
      200,
      rows.slice(offset, offset + limit).map((r) => ({ ...r, total_count: rows.length })),
    )
  })
  // estimate_responses: the owner reads; nobody writes but the function (round 13).
  await page.route('**/rest/v1/estimate_responses**', (route) => {
    if (route.request().method() !== 'GET') return json(route, 403, { code: '42501' })
    const url = new URL(route.request().url())
    const rows = filterRows(
      ew.responses.map(({ token: _token, ...row }) => row),
      url.searchParams,
    )
    return json(
      route,
      200,
      [...rows].sort((a, b) => String(b.answered_at).localeCompare(String(a.answered_at))),
    )
  })
  await page.route('**/rest/v1/rpc/mark_responses_seen', (route) => {
    const { p_estimate_id } = (route.request().postDataJSON() ?? {}) as { p_estimate_id?: string }
    let n = 0
    for (const row of ew.responses)
      if (row.seen_at == null && (!p_estimate_id || row.estimate_id === p_estimate_id)) {
        row.seen_at = new Date().toISOString()
        n += 1
      }
    return json(route, 200, n)
  })
  // Round 14: the job's latest quote, with the documented state precedence.
  const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Dublin' })
  const latestQuote = (estimateId: string) =>
    ew.quotes
      .filter((q) => q.estimate_id === estimateId)
      .sort((a, b) => Number(b.version_number) - Number(a.version_number))[0]
  const quoteSummary = (estimateId: string) => {
    const q = latestQuote(estimateId)
    if (!q) return null
    const links = ew.quoteLinks.filter((l) => l.quote_version_id === q.id)
    const response = ew.quoteResponses.find((x) => x.quote_version_id === q.id)
    const live = links.some((l) => l.revoked_at === null)
    const viewed = links.find((l) => l.first_viewed_at)?.first_viewed_at ?? null
    const state =
      !live && !response
        ? 'withdrawn'
        : response
          ? response.answer
          : String(q.valid_until) < today()
            ? 'expired'
            : viewed
              ? 'viewed'
              : 'sent'
    return {
      estimate_id: estimateId,
      quote_number: `Q-${String(q.quote_number).padStart(4, '0')}`,
      version_number: q.version_number,
      price_cents: q.price_cents,
      tax_label: q.tax_label,
      valid_until: q.valid_until,
      sent_at: q.created_at,
      viewed_at: viewed,
      state,
      response_id: response?.id ?? null,
      answer: response?.answer ?? null,
      message: response?.message ?? null,
      answered_at: response?.answered_at ?? null,
      seen_at: response?.seen_at ?? null,
      ...(q.extra as object | undefined),
    }
  }
  await page.route('**/rest/v1/rpc/quote_summaries', (route) => {
    const ids = [...new Set(ew.quotes.map((q) => String(q.estimate_id)))]
    return json(
      route,
      200,
      ids.flatMap((id) => quoteSummary(id) ?? []),
    )
  })
  await page.route('**/rest/v1/rpc/withdraw_quote', (route) => {
    const { p_estimate_id } = route.request().postDataJSON() as { p_estimate_id: string }
    let n = 0
    for (const l of ew.quoteLinks)
      if (l.estimate_id === p_estimate_id && l.revoked_at === null) {
        l.revoked_at = new Date().toISOString()
        n += 1
      }
    return json(route, 200, n)
  })
  await page.route('**/rest/v1/rpc/mark_quote_responses_seen', (route) => {
    const { p_estimate_id } = (route.request().postDataJSON() ?? {}) as { p_estimate_id?: string }
    let n = 0
    for (const row of ew.quoteResponses)
      if (row.seen_at == null && (!p_estimate_id || row.estimate_id === p_estimate_id)) {
        row.seen_at = new Date().toISOString()
        n += 1
      }
    return json(route, 200, n)
  })
  await page.route('**/rest/v1/rpc/mark_estimate_shared', (route) => {
    const { p_estimate_id } = route.request().postDataJSON() as { p_estimate_id: string }
    const e = ew.estimates.find((x) => x.id === p_estimate_id)
    ew.sharedCalls += 1
    if (e && ['published', 'reserved'].includes(String(e.state))) e.state = 'shared'
    return json(route, 200, e?.state ?? 'draft')
  })

  await page.route('**/functions/v1/**', async (route) => {
    const request = route.request()
    const name = new URL(request.url()).pathname.split('/functions/v1/')[1]
    const body = (request.postDataJSON() ?? {}) as Record<string, unknown>
    const link = (t: unknown) =>
      ew.links.find(
        (l) =>
          l.token === t &&
          l.revoked_at === null &&
          new Date(String(l.expires_at)).getTime() > Date.now(),
      )

    if (name === 'house-status') {
      return json(
        route,
        200,
        ew.house
          ? {
              status: 'house',
              house: ew.house,
              confirmedAt: new Date().toISOString(),
              stale: false,
              admin: ew.houseAdmin,
            }
          : { status: 'not_house' },
      )
    }

    if (name === 'enquiry-prefill') {
      ew.prefillCalls.push(String(body.enquiryId))
      if (!ew.house) return json(route, 403, { error: 'not_house_member' })
      if (ew.prefill === 'unavailable') return json(route, 503, { error: 'bridge_unavailable' })
      if (ew.prefill === 'not_found') return json(route, 404, { error: 'not_found' })
      return json(route, 200, { status: 'prefill', enquiry: ew.prefill })
    }

    if (name === 'checkout') {
      if (!ew.credits.salesConfigured)
        return json(route, 200, { status: 'payments_not_configured' })
      return json(route, 200, {
        status: 'checkout_created',
        orderId: crypto.randomUUID(),
        url: `http://127.0.0.1:${PORT}/#/credits?checkout=success`,
      })
    }

    if (name === 'process') {
      ew.processCalls.push(body)
      if (!ew.aiConfigured) return json(route, 200, { status: 'ai_not_configured' })
      return json(route, 200, {
        status: 'processed',
        operationId: body.operationId,
        freeDraftsRemaining: 2,
        suggestions: {
          title: 'Bathroom refit',
          customerName: 'Aoife Byrne',
          jobAddress: 'Phibsboro',
          inclusions: [
            { id: 'i1', text: 'Strip out the old suite', confirmed: false, source: 'ai' },
          ],
          exclusions: [{ id: 'x1', text: 'Supply of tiles', confirmed: false, source: 'ai' }],
          assumptions: [],
          customerSupplied: [],
          figures: { materialsCents: 120000, days: 5, labourCents: null, statedTotalCents: null },
          reviewFlags: ['Nothing said about the extractor fan'],
        },
      })
    }

    if (name === 'publish') {
      ew.publishCalls.push(body)
      const e = ew.estimates.find((x) => x.id === body.estimateId)
      if (!e) return json(route, 404, { error: 'not_found' })
      const result = check(e)
      if (!result.ok) return json(route, 422, { error: 'not_publishable', missing: result.missing })
      const c = ew.credits
      const charge = c.charges.get(e.id)
      let next = charge
      if (!ew.house && (charge === undefined || charge === 'not_held')) {
        if (charge === undefined && c.freeRemaining > 0) next = 'free'
        else if (c.refusePublish || c.availableMicros < PRICE) {
          return json(route, 402, {
            error: 'insufficient_balance',
            requiredMicros: PRICE,
            availableMicros: c.availableMicros,
            shortfallMicros: Math.max(0, PRICE - c.availableMicros),
          })
        } else next = 'held'
      }
      if (
        result.quote.lowerCents !== body.confirmedLowerCents ||
        result.quote.upperCents !== body.confirmedUpperCents
      ) {
        return json(route, 409, {
          error: 'price_changed',
          lowerCents: result.quote.lowerCents,
          upperCents: result.quote.upperCents,
        })
      }
      if (next !== charge && next !== undefined) {
        if (next === 'free') c.freeRemaining -= 1
        if (next === 'held') {
          c.availableMicros -= PRICE
          c.reservedMicros += PRICE
        }
        c.charges.set(e.id, next)
      }
      for (const l of ew.links)
        if (l.estimate_id === e.id && l.revoked_at === null) l.revoked_at = new Date().toISOString()
      const versionNumber = ew.versions.filter((v) => v.estimate_id === e.id).length + 1
      const version = {
        id: crypto.randomUUID(),
        estimate_id: e.id,
        version_number: versionNumber,
        lower_cents: result.quote.lowerCents,
        upper_cents: result.quote.upperCents,
        created_at: new Date().toISOString(),
        snapshot: buildPublicSnapshot({
          scope: readScope(e.draft),
          business: businessIdentity(),
          range: result.quote,
          taxLabel: result.taxLabel,
          publishedAt: new Date(),
          house: ew.house !== null,
        }),
      }
      ew.versions.push(version)
      const t = token()
      const expiresAt = new Date(Date.now() + 30 * 86_400_000).toISOString()
      ew.links.push({
        id: crypto.randomUUID(),
        token: t,
        estimate_id: e.id,
        version_id: version.id,
        created_at: new Date().toISOString(),
        expires_at: expiresAt,
        revoked_at: null,
        first_viewed_at: null,
        view_count: 0,
      })
      Object.assign(e, {
        state: 'published',
        current_version_id: version.id,
        published_at: version.created_at,
      })
      return json(route, 200, {
        status: 'published',
        versionId: version.id,
        versionNumber,
        url: `http://127.0.0.1:${PORT}/#/e/${t}`,
        expiresAt,
      })
    }

    if (name === 'revoke') {
      const e = ew.estimates.find((x) => x.id === body.estimateId)
      if (!e) return json(route, 404, { error: 'not_found' })
      let revokedLinks = 0
      for (const l of ew.links)
        if (l.estimate_id === e.id && l.revoked_at === null) {
          l.revoked_at = new Date().toISOString()
          revokedLinks += 1
        }
      if (!['evidenced', 'settled'].includes(String(e.state))) e.state = 'revoked'
      if (ew.credits.charges.get(e.id) === 'held') {
        ew.credits.charges.set(e.id, 'not_held')
        ew.credits.reservedMicros -= PRICE
        ew.credits.availableMicros += PRICE
      }
      return json(route, 200, { status: 'revoked', revokedLinks })
    }

    const stored = (token: unknown) => {
      const row = ew.responses.find((x) => x.token === token)
      return row
        ? {
            answer: row.answer,
            message: row.message,
            answeredAt: row.answered_at,
            // A newer release may add fields; the page must not mind.
            ...(row.extra as object | undefined),
          }
        : null
    }

    // A withdrawn, expired or replaced link that holds an answer (round 13d): the answer, when,
    // and the sender's contact; never for an unknown token or an unanswered link.
    const deadAnswered = (token: unknown) => {
      const known = ew.links.find((x) => x.token === token)
      const row = known && ew.responses.find((x) => x.token === token)
      if (!row) return {}
      const b = businessIdentity()
      return {
        answered: {
          answer: row.answer,
          answeredAt: row.answered_at,
          business: { name: b.name, phone: b.phone ?? null, email: b.email ?? null },
        },
      }
    }
    // A revised link: the latest answer to an earlier version of the same estimate.
    const earlier = (token: unknown) => {
      const l = ew.links.find((x) => x.token === token)
      if (!l || ew.responses.some((x) => x.token === token)) return {}
      const row = ew.responses
        .filter((x) => x.estimate_id === l.estimate_id && x.version_id !== l.version_id)
        .sort((a, b) => String(b.answered_at).localeCompare(String(a.answered_at)))[0]
      return row ? { earlierResponse: { answer: row.answer, answeredAt: row.answered_at } } : {}
    }

    // ---- Quotes (round 14) ----
    const liveQuoteLink = (estimateId: unknown) =>
      ew.quoteLinks.find((l) => l.estimate_id === estimateId && l.revoked_at === null)
    const quoteNotice = (estimateToken: unknown) => {
      const el = ew.links.find((x) => x.token === estimateToken)
      const ql = el && liveQuoteLink(el.estimate_id)
      const q = ql && ew.quotes.find((x) => x.id === ql.quote_version_id)
      return q
        ? {
            quote: {
              quoteNumber: `Q-${String(q.quote_number).padStart(4, '0')}`,
              sentAt: q.created_at,
            },
          }
        : {}
    }
    // The quote link a request names: its own token, or the estimate's (the job's live quote).
    const quoteLinkFor = (b: Record<string, unknown>) => {
      if (typeof b.token === 'string') return ew.quoteLinks.find((l) => l.token === b.token)
      const el = ew.links.find((x) => x.token === b.estimateToken)
      return el ? liveQuoteLink(el.estimate_id) : undefined
    }
    const storedQuoteAnswer = (ql: { token: string } | undefined) => {
      const row = ql && ew.quoteResponses.find((x) => x.token === ql.token)
      return row ? { answer: row.answer, message: row.message, answeredAt: row.answered_at } : null
    }

    if (name === 'quote-publish') {
      ew.quoteCalls.push(body)
      if (ew.house) return json(route, 403, { error: 'not_for_house' })
      const e = ew.estimates.find((x) => x.id === body.estimateId)
      if (!e) return json(route, 404, { error: 'not_found' })
      if (!e.current_version_id) return json(route, 409, { error: 'not_sent' })
      if (ew.quoteVersionChangedOnce) {
        ew.quoteVersionChangedOnce = false
        return json(route, 409, { error: 'version_changed' })
      }
      if (body.estimateVersionId !== e.current_version_id)
        return json(route, 409, { error: 'version_changed' })
      const until =
        (body.validUntil as string | undefined) ??
        (() => {
          const d = new Date(`${today()}T12:00:00Z`)
          d.setUTCDate(d.getUTCDate() + 30)
          return d.toISOString().slice(0, 10)
        })()
      const yearOut = new Date(`${today()}T12:00:00Z`)
      yearOut.setUTCDate(yearOut.getUTCDate() + 365)
      if (until <= today() || until > yearOut.toISOString().slice(0, 10))
        return json(route, 400, { error: 'bad_request', reason: 'valid_until' })
      const note = cleanResponseMessage(body.note)
      if (note !== null && [...note].length > 600)
        return json(route, 400, { error: 'bad_request', reason: 'note_too_long' })
      const version = ew.versions.find((v) => v.id === e.current_version_id)
      const snap = (version?.snapshot ?? {}) as Record<string, unknown>
      const scope = (body.scope ?? {
        inclusions: snap.inclusions,
        exclusions: snap.exclusions,
        exclusionsNoneSpecified: snap.exclusionsNoneSpecified,
      }) as Record<string, unknown>
      const earlier = latestQuote(e.id)
      const number =
        earlier?.quote_number ??
        ew.quotes.reduce((n, q) => Math.max(n, Number(q.quote_number)), 0) + 1
      const b = businessIdentity()
      const id = crypto.randomUUID()
      const created = new Date().toISOString()
      ew.quotes.push({
        id,
        estimate_id: e.id,
        estimate_version_id: e.current_version_id,
        quote_number: number,
        version_number: (earlier ? Number(earlier.version_number) : 0) + 1,
        price_cents: body.priceCents,
        tax_label: snap.taxLabel ?? 'VAT included',
        valid_until: until,
        note,
        created_at: created,
        snapshot: {
          schemaVersion: 1,
          business: {
            name: b.name,
            logoUrl: null,
            initials: b.initials ?? null,
            phone: b.phone ?? null,
            email: b.email ?? null,
          },
          jobTitle: (snap.jobTitle as string) ?? 'Job',
          priceCents: body.priceCents,
          taxLabel: snap.taxLabel ?? 'VAT included',
          inclusions: scope.inclusions,
          exclusions: scope.exclusions,
          exclusionsNoneSpecified: scope.exclusionsNoneSpecified,
          note,
          validUntil: until,
          quotedOn: today(),
          estimateDate: String(version?.created_at ?? created).slice(0, 10),
        },
      })
      // A new version replaces the job's earlier quote link at once; the number stays.
      for (const l of ew.quoteLinks)
        if (l.estimate_id === e.id && l.revoked_at === null) l.revoked_at = created
      const t = crypto.randomUUID().replace(/-/g, '').padEnd(43, 'q').slice(0, 43)
      ew.quoteLinks.push({
        token: t,
        id: crypto.randomUUID(),
        quote_version_id: id,
        estimate_id: e.id,
        revoked_at: null,
        first_viewed_at: null,
      })
      return json(route, 200, {
        status: 'published',
        quoteNumber: `Q-${String(number).padStart(4, '0')}`,
        versionNumber: (earlier ? Number(earlier.version_number) : 0) + 1,
        url: `http://127.0.0.1:${PORT}/#/q/${t}`,
        validUntil: until,
      })
    }

    if (name === 'public-quote') {
      const ql = quoteLinkFor(body)
      const q = ql && ew.quotes.find((x) => x.id === ql.quote_version_id)
      if (!ql || !q || ql.revoked_at !== null) {
        const row = ql && ew.quoteResponses.find((x) => x.token === ql.token)
        const b = businessIdentity()
        return json(route, 200, {
          status: 'not_available',
          ...(row
            ? {
                answered: {
                  answer: row.answer,
                  answeredAt: row.answered_at,
                  business: { name: b.name, phone: b.phone ?? null, email: b.email ?? null },
                },
              }
            : {}),
        })
      }
      const snap = q.snapshot as Record<string, unknown>
      if (String(q.valid_until) < today())
        return json(route, 200, {
          status: 'expired',
          quoteNumber: `Q-${String(q.quote_number).padStart(4, '0')}`,
          validUntil: q.valid_until,
          business: { ...(snap.business as object) },
          response: storedQuoteAnswer(ql),
        })
      ql.first_viewed_at ??= new Date().toISOString()
      return json(route, 200, {
        status: 'quote',
        quote: {
          ...snap,
          quoteNumber: `Q-${String(q.quote_number).padStart(4, '0')}`,
          versionNumber: q.version_number,
          sentAt: q.created_at,
          ...(q.extraPublic as object | undefined),
        },
        response: storedQuoteAnswer(ql),
        answersEnabled: !ew.quoteAnswersOff,
      })
    }

    if (name === 'public-quote-respond') {
      ew.quoteCalls.push(body)
      if (ew.respondFails === 'rate_limited') return json(route, 429, { error: 'rate_limited' })
      const ql = quoteLinkFor(body)
      const q = ql && ew.quotes.find((x) => x.id === ql.quote_version_id)
      if (!ql || !q || ql.revoked_at !== null) return json(route, 200, { status: 'not_available' })
      if (!ql.first_viewed_at) return json(route, 409, { error: 'not_viewed' })
      const existing = ew.quoteResponses.find((x) => x.token === ql.token)
      if (!existing && String(q.valid_until) < today())
        return json(route, 409, { error: 'quote_expired' })
      if (!existing && ew.quoteAnswersOff) return json(route, 409, { error: 'quote_answers_off' })
      const answer = body.answer
      if (answer !== 'accepted' && answer !== 'declined')
        return json(route, 400, { error: 'bad_request' })
      const message = cleanResponseMessage(body.message)
      if (message !== null && [...message].length > RESPONSE_MESSAGE_MAX)
        return json(route, 400, { error: 'bad_request', reason: 'message_too_long' })
      if (existing) {
        if (existing.answer !== answer)
          return json(route, 409, { error: 'conflict', response: storedQuoteAnswer(ql) })
        return json(route, 200, { status: 'answered', response: storedQuoteAnswer(ql) })
      }
      ew.quoteResponses.push({
        token: ql.token,
        id: crypto.randomUUID(),
        estimate_id: ql.estimate_id,
        quote_version_id: q.id,
        answer,
        message,
        answered_at: new Date().toISOString(),
        seen_at: null,
      })
      return json(route, 200, { status: 'answered', response: storedQuoteAnswer(ql) })
    }

    if (name === 'public-estimate') {
      const l = link(body.token)
      if (!l) return json(route, 200, { status: 'not_available', ...deadAnswered(body.token) })
      const b = businessIdentity()
      return json(route, 200, {
        status: 'available',
        business: { name: b.name, logoUrl: null, initials: b.initials },
        ...(ew.house ? { house: true } : {}),
        response: stored(body.token),
        ...quoteNotice(body.token),
      })
    }

    if (name === 'public-estimate-respond') {
      ew.respondCalls.push(body)
      if (ew.respondFails === 'rate_limited') return json(route, 429, { error: 'rate_limited' })
      if (ew.respondFails === 'offline') return route.abort('internetdisconnected')
      const l = link(body.token)
      const e = l && ew.estimates.find((x) => x.id === l.estimate_id)
      // Superseded (not the estimate's current version) reads like any unavailable link.
      if (!l || !e || e.current_version_id !== l.version_id)
        return json(route, 200, { status: 'not_available' })
      if (!l.first_viewed_at) return json(route, 409, { error: 'not_viewed' })
      // Once a quote is out, the estimate's own answers stop (an answer already given still reads).
      if (liveQuoteLink(e.id) && !ew.responses.some((x) => x.token === body.token))
        return json(route, 409, { error: 'quote_sent' })
      const answer = body.answer
      if (answer !== 'wants_quote' && answer !== 'declined')
        return json(route, 400, { error: 'bad_request' })
      const message = cleanResponseMessage(body.message)
      if (message !== null && [...message].length > RESPONSE_MESSAGE_MAX)
        return json(route, 400, { error: 'bad_request', reason: 'message_too_long' })
      const existing = ew.responses.find((x) => x.token === body.token)
      if (existing) {
        if (existing.answer !== answer)
          return json(route, 409, { error: 'conflict', response: stored(body.token) })
        return json(route, 200, { status: 'answered', response: stored(body.token) })
      }
      ew.responses.push({
        token: String(body.token),
        id: crypto.randomUUID(),
        estimate_id: e.id,
        version_id: l.version_id,
        answer,
        message,
        answered_at: new Date().toISOString(),
        seen_at: null,
      })
      return json(route, 200, { status: 'answered', response: stored(body.token) })
    }

    if (name === 'public-estimate-view') {
      const l = link(body.token)
      if (!l) return json(route, 200, { status: 'not_available' })
      const version = ew.versions.find((v) => v.id === l.version_id)
      const e = ew.estimates.find((x) => x.id === l.estimate_id)
      l.first_viewed_at ??= new Date().toISOString()
      l.view_count = Number(l.view_count) + 1
      if (e && ['published', 'reserved', 'shared'].includes(String(e.state))) e.state = 'evidenced'
      if (e && ew.credits.charges.get(e.id) === 'held') {
        ew.credits.charges.set(e.id, 'charged')
        ew.credits.reservedMicros -= PRICE
      }
      const nextStep =
        e?.enquiry_ref && ew.house
          ? {
              label: 'Get my quote',
              url: `https://book.q3interiors.ie/#/quote/${String(e.enquiry_ref)}`,
            }
          : undefined
      return json(route, 200, {
        status: 'viewed',
        estimate: { ...(version?.snapshot as object), ...(nextStep ? { nextStep } : {}) },
        response: stored(body.token),
        ...earlier(body.token),
        ...quoteNotice(body.token),
      })
    }

    return json(route, 404, { error: 'not_found' })
  })
}
