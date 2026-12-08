import { assert, assertEquals, assertMatch } from '@std/assert'
import { handlePublicEstimate, handlePublicView } from './public.ts'
import { handlePublish } from './publish.ts'
import { handleRevoke } from './revoke.ts'
import { sha256Hex } from './crypto.ts'
import { ESTIMATE, FakeDb, FakeStorage, OTHER, OWNER } from './testing/fakes.ts'
import type { EstimateRow } from './types.ts'

const KEY = '22222222-2222-4222-8222-222222222222'

function row(overrides: Partial<EstimateRow> = {}): EstimateRow {
  return {
    id: ESTIMATE,
    state: 'draft',
    customerEmail: 'customer@example.com',
    customerPhone: '087 123 4567',
    draft: {
      title: 'Bathroom renovation',
      jobAddress: '1 Private Road',
      inclusions: [{ id: '1', text: 'Strip to plaster', confirmed: true, source: 'ai' }],
      exclusions: [],
      exclusionsNoneSpecified: true,
      assumptions: [],
      customerSupplied: [],
      reviewFlags: ['PRIVATE FLAG'],
    },
    priceMode: 'detailed',
    detailedInputs: {
      materialsCents: 120_000,
      labour: { kind: 'days', days: 5, dailyRateCents: 30_000 },
      companyCostPct: 10,
      profitPct: 20,
    },
    singleInputs: { centralCents: 400_000 },
    rangePct: 10,
    taxMode: null,
    taxRatePct: null,
    ...overrides,
  }
}

function setup(r: EstimateRow = row()) {
  const db = new FakeDb()
  db.estimates.set(ESTIMATE, { owner: OWNER, row: r })
  db.businesses.set(OWNER, {
    name: 'Doyle Plumbing',
    logoPath: `${OWNER}/logo.png`,
    initials: null,
    phone: '01 234 5678',
    email: 'office@example.com',
    taxMode: 'plus',
    taxRatePct: 13.5,
  })
  return db
}

const deps = (db: FakeDb) => ({
  db,
  now: () => new Date('2026-11-30T20:00:00Z'),
})

const request = (over: Record<string, unknown> = {}) => ({
  estimateId: ESTIMATE,
  idempotencyKey: KEY,
  confirmedLowerCents: 335_000,
  confirmedUpperCents: 410_000,
  channel: 'whatsapp',
  ...over,
})

async function publish(db: FakeDb) {
  const res = await handlePublish(OWNER, request(), deps(db))
  assertEquals(res.status, 200)
  const body = res.body as { url: string; versionNumber: number; expiresAt: string }
  return { ...body, token: body.url.split('/').pop() ?? '' }
}

Deno.test('publish prices on the server and returns a 256-bit link once', async () => {
  const db = setup()
  const { url, token, versionNumber } = await publish(db)
  assertMatch(url, /^https:\/\/e\.q3interiors\.ie\/[A-Za-z0-9_-]{43}$/)
  assertEquals(versionNumber, 1)
  const stored = db.published[0]
  assert(stored)
  assertEquals(stored.tokenHash, await sha256Hex(token))
  assert(!JSON.stringify(stored).includes(token), 'the token itself is never stored')
  assertEquals(
    [stored.lowerCents, stored.centralCents, stored.upperCents],
    [335_000, 371_250, 410_000],
  )
  assertEquals(stored.formulaVersion, 'margin-v1')
})

Deno.test('the stored snapshot is the allowlist only', async () => {
  const db = setup()
  await publish(db)
  const snapshot = db.published[0]?.snapshot as Record<string, unknown>
  const text = JSON.stringify(snapshot)
  for (const secret of [
    '371250',
    '120000',
    '30000',
    'PRIVATE FLAG',
    '1 Private Road',
    'customer@example.com',
    '087 123 4567',
    'profit',
    'margin',
  ]) {
    assert(!text.includes(secret), `snapshot leaks ${secret}`)
  }
  assertEquals(snapshot.taxLabel, 'plus VAT at 13.5%')
  assertEquals(snapshot.range, { lowerCents: 335_000, upperCents: 410_000 })
  assertEquals(snapshot.estimateDate, '2026-11-30')
})

Deno.test('client totals are compared, never trusted', async () => {
  const db = setup()
  const res = await handlePublish(
    OWNER,
    request({ confirmedLowerCents: 1, confirmedUpperCents: 2 }),
    deps(db),
  )
  assertEquals(res, {
    status: 409,
    body: { lowerCents: 335_000, upperCents: 410_000, error: 'price_changed' },
  })
  assertEquals(db.published.length, 0)
})

Deno.test(
  'VAT included adds 13.5% before the range; the version keeps the VAT figures',
  async () => {
    const db = setup(row({ taxMode: 'included' }))
    // A phone on the bundle from before VAT confirms the before-VAT range: told the new one.
    const old = await handlePublish(OWNER, request(), deps(db))
    assertEquals(old, {
      status: 409,
      body: { lowerCents: 380_000, upperCents: 465_000, error: 'price_changed' },
    })
    const res = await handlePublish(
      OWNER,
      request({ confirmedLowerCents: 380_000, confirmedUpperCents: 465_000 }),
      deps(db),
    )
    assertEquals(res.status, 200)
    const stored = db.published[0]
    assert(stored)
    // 3,712.50 + 13.5% (501.19) = 4,213.69; ± 10% = 3,792.32 – 4,635.06 -> €3,800 – €4,650
    assertEquals(
      [stored.lowerCents, stored.centralCents, stored.upperCents],
      [380_000, 421_369, 465_000],
    )
    const quote = stored.quote as Record<string, unknown>
    assertEquals(
      [quote.beforeVatCents, quote.vatCents, quote.vatRatePct, quote.vatRuleVersion],
      [371_250, 50_119, 13.5, 'included-adds-vat-to-detailed-v1'],
    )
    assertEquals([quote.exactLowerCents, quote.exactUpperCents], [379_232, 463_506])
    assertEquals((stored.snapshot as Record<string, unknown>).taxLabel, 'VAT included')
  },
)

Deno.test('an incomplete estimate is refused with what is missing', async () => {
  const db = setup(row({ draft: {}, singleInputs: 'junk', detailedInputs: null }))
  const res = await handlePublish(OWNER, request({ channel: 'email' }), deps(db))
  assertEquals(res.status, 422)
  const codes = (res.body as { missing: { code: string }[] }).missing.map((m) => m.code)
  assertEquals(codes, ['title', 'inclusion', 'exclusions', 'price'])
})

Deno.test('single-price mode publishes without a breakdown', async () => {
  const db = setup(row({ priceMode: 'single', rangePct: 15, detailedInputs: {} }))
  const res = await handlePublish(
    OWNER,
    request({ confirmedLowerCents: 340_000, confirmedUpperCents: 460_000 }),
    deps(db),
  )
  assertEquals(res.status, 200)
  assertEquals(db.published[0]?.centralCents, 400_000)
})

Deno.test('the daily send cap is a 429 with its reason', async () => {
  const db = setup()
  db.publishOverride = { outcome: 'rate_limited', reason: 'daily_sends' }
  assertEquals(await handlePublish(OWNER, request(), deps(db)), {
    status: 429,
    body: { reason: 'daily_sends', error: 'rate_limited' },
  })
})

Deno.test('another trader cannot publish, and a short balance is a typed 402', async () => {
  const db = setup()
  assertEquals((await handlePublish(OTHER, request(), deps(db))).status, 404)
  assertEquals((await handlePublish(OWNER, { estimateId: 'x' }, deps(db))).status, 400)
  db.publishOverride = {
    outcome: 'insufficient_balance',
    requiredMicros: 44_600,
    availableMicros: 10_000,
    shortfallMicros: 34_600,
  }
  assertEquals(await handlePublish(OWNER, request(), deps(db)), {
    status: 402,
    body: {
      requiredMicros: 44_600,
      availableMicros: 10_000,
      shortfallMicros: 34_600,
      error: 'insufficient_balance',
    },
  })
})

const req = (ip = '203.0.113.9') =>
  new Request('https://x/', { headers: { 'cf-connecting-ip': ip } })
const pub = (db: FakeDb) => ({ db, storage: new FakeStorage(), addressSecret: 's' })

Deno.test('the landing shows the sender only; the tap shows the estimate', async () => {
  const db = setup()
  const { token } = await publish(db)
  const landing = await handlePublicEstimate(req(), { token }, pub(db))
  assertEquals(landing.status, 200)
  assertEquals(Object.keys(landing.body as object).sort(), ['business', 'response', 'status'])
  assertEquals(
    (landing.body as { business: Record<string, unknown> }).business.name,
    'Doyle Plumbing',
  )
  assertMatch(
    String((landing.body as { business: { logoUrl: string } }).business.logoUrl),
    /sign\/logos/,
  )
  assertEquals(db.links.get(await sha256Hex(token))?.views, 0, 'opening the link is not a view')

  const view = await handlePublicView(req(), { token }, pub(db))
  const body = view.body as {
    status: string
    estimate: { inclusions: string[]; business: { logoUrl: string | null } }
  }
  assertEquals(body.status, 'viewed')
  assertEquals(body.estimate.inclusions, ['Strip to plaster'])
  assert(body.estimate.business.logoUrl)
  assertEquals(db.links.get(await sha256Hex(token))?.views, 1)
})

Deno.test('invalid, unknown and revoked tokens all look the same', async () => {
  const db = setup()
  const { token } = await publish(db)
  const answers = [
    await handlePublicEstimate(req(), { token: 'short' }, pub(db)),
    await handlePublicEstimate(req(), { token: 'A'.repeat(43) }, pub(db)),
    await handlePublicView(req(), {}, pub(db)),
  ]
  assertEquals(await handleRevoke(OTHER, { estimateId: ESTIMATE }, db), {
    status: 404,
    body: { error: 'not_found' },
  })
  assertEquals(await handleRevoke(OWNER, { estimateId: ESTIMATE }, db), {
    status: 200,
    body: { status: 'revoked', revokedLinks: 1 },
  })
  answers.push(await handlePublicEstimate(req(), { token }, pub(db)))
  answers.push(await handlePublicView(req(), { token }, pub(db)))
  for (const a of answers) assertEquals(a, { status: 200, body: { status: 'not_available' } })
})

Deno.test('the public functions are rate limited per address', async () => {
  const db = setup()
  db.rateAllowed = false
  assertEquals((await handlePublicEstimate(req(), { token: 'x' }, pub(db))).status, 429)
  assertEquals((await handlePublicView(req(), { token: 'x' }, pub(db))).status, 429)
})

Deno.test('a stored snapshot that breaks the allowlist is never served', async () => {
  const db = setup()
  const { token } = await publish(db)
  const link = db.links.get(await sha256Hex(token))
  assert(link)
  link.snapshot = { ...(link.snapshot as object), centralCents: 371_250 }
  assertEquals((await handlePublicView(req(), { token }, pub(db))).body, {
    status: 'not_available',
  })
})
