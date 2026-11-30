// House mode against a faked bridge (the real estates-bridge is not merged in q3-interiors yet).
import { assert, assertEquals } from '@std/assert'
import { BridgeError, createBridge, readPrefill, readStaffCheck, type Bridge } from './bridge.ts'
import { deliverOutbox, handleEnquiryPrefill, handleHouseStatus } from './house.ts'
import { handlePublicView } from './public.ts'
import { handlePublish } from './publish.ts'
import { FakeDb, FakeStorage, ESTIMATE, OTHER, OWNER } from './testing/fakes.ts'
import type { EstimateRow } from './types.ts'

const HOUSE = { name: 'Q3 Interiors', phone: '01 555 0100', email: 'office@example.com' }
const STAFF = { id: OWNER, email: 'staff@example.com' }
const ENQUIRY = '7a000000-0000-4000-8000-000000000001'
const QUOTE_URL = 'https://book.q3interiors.ie/#/enquiry/abc?step=quote'

type Calls = { action: string; args: unknown[] }[]

function fakeBridge(opts: { staff?: boolean; down?: boolean; quoteUrl?: string | null } = {}) {
  const calls: Calls = []
  const bridge: Bridge = {
    staffCheck(email) {
      calls.push({ action: 'staff_check', args: [email] })
      if (opts.down) return Promise.reject(new BridgeError('unreachable'))
      return Promise.resolve(
        opts.staff === false ? { staff: false } : { staff: true, house: HOUSE },
      )
    },
    enquiryPrefill(enquiryId, email) {
      calls.push({ action: 'enquiry_prefill', args: [enquiryId, email] })
      if (opts.down) return Promise.reject(new BridgeError('unreachable'))
      if (enquiryId !== ENQUIRY) return Promise.resolve(null)
      return Promise.resolve({
        customerName: 'Mrs Doyle',
        area: 'Dublin 7',
        projectType: 'bathroom',
        description: 'New bathroom',
        phone: '087 123 4567',
        email: 'doyle@example.com',
        quoteRequestUrl: opts.quoteUrl === undefined ? QUOTE_URL : opts.quoteUrl,
      })
    },
    estimateEvent(event) {
      calls.push({ action: 'estimate_event', args: [event] })
      if (opts.down) return Promise.reject(new BridgeError('status_503'))
      return Promise.resolve()
    },
  }
  return { bridge, calls }
}

const now = () => new Date('2026-11-30T20:00:00Z')

Deno.test('staff: the bridge is asked with the verified email and the answer kept', async () => {
  const db = new FakeDb()
  const { bridge, calls } = fakeBridge()
  const res = await handleHouseStatus(STAFF, { db, bridge, now })
  assertEquals((res.body as { status: string }).status, 'house')
  assertEquals(calls, [{ action: 'staff_check', args: ['staff@example.com'] }])
  assertEquals(db.houses.get(OWNER)?.house, HOUSE)
})

Deno.test('not staff: the row is removed', async () => {
  const db = new FakeDb()
  db.houses.set(OWNER, {
    house: HOUSE,
    checkedAt: '2026-11-29T00:00:00Z',
    confirmedAt: '2026-11-29T00:00:00Z',
  })
  const res = await handleHouseStatus(STAFF, {
    db,
    bridge: fakeBridge({ staff: false }).bridge,
    now,
  })
  assertEquals(res.body, { status: 'not_house' })
  assertEquals(db.houses.has(OWNER), false)
})

Deno.test(
  'bridge down: the last answer stands (marked stale); no answer means not staff',
  async () => {
    const db = new FakeDb()
    db.houses.set(OWNER, {
      house: HOUSE,
      checkedAt: '2026-11-30T10:00:00Z',
      confirmedAt: '2026-11-30T10:00:00Z',
    })
    const res = await handleHouseStatus(STAFF, {
      db,
      bridge: fakeBridge({ down: true }).bridge,
      now,
    })
    assertEquals((res.body as { status: string; stale: boolean }).status, 'house')
    assertEquals((res.body as { stale: boolean }).stale, true)
    const nobody = await handleHouseStatus(
      { id: OTHER, email: 'x@example.com' },
      { db, bridge: fakeBridge({ down: true }).bridge, now },
    )
    assertEquals(nobody.body, { status: 'not_house' })
  },
)

Deno.test('a recent answer is reused without calling the bridge; no email, no check', async () => {
  const db = new FakeDb()
  db.houses.set(OWNER, {
    house: HOUSE,
    checkedAt: '2026-11-30T19:30:00Z',
    confirmedAt: '2026-11-30T19:30:00Z',
  })
  const { bridge, calls } = fakeBridge()
  await handleHouseStatus(STAFF, { db, bridge, now })
  assertEquals(calls.length, 0)
  const unverified = await handleHouseStatus({ id: OTHER, email: null }, { db, bridge, now })
  assertEquals(unverified.body, { status: 'not_house' })
  assertEquals(calls.length, 0)
})

Deno.test(
  'enquiry-prefill: members only, nothing stored, the quote link not passed on',
  async () => {
    const db = new FakeDb()
    const { bridge } = fakeBridge()
    const body = { enquiryId: ENQUIRY }
    assertEquals((await handleEnquiryPrefill(STAFF, body, { db, bridge })).status, 403)
    db.houses.set(OWNER, {
      house: HOUSE,
      checkedAt: now().toISOString(),
      confirmedAt: now().toISOString(),
    })
    const res = await handleEnquiryPrefill(STAFF, body, { db, bridge })
    assertEquals(res.status, 200)
    const enquiry = (res.body as { enquiry: Record<string, unknown> }).enquiry
    assertEquals(enquiry.customerName, 'Mrs Doyle')
    assert(!('quoteRequestUrl' in enquiry))
    assertEquals(
      (await handleEnquiryPrefill(STAFF, { enquiryId: crypto.randomUUID() }, { db, bridge }))
        .status,
      404,
    )
    assertEquals(
      (await handleEnquiryPrefill(STAFF, { enquiryId: 'x' }, { db, bridge })).status,
      400,
    )
    assertEquals(
      (await handleEnquiryPrefill(STAFF, body, { db, bridge: fakeBridge({ down: true }).bridge }))
        .status,
      503,
    )
    assertEquals((await handleEnquiryPrefill(STAFF, body, { db, bridge: null })).status, 503)
  },
)

function houseRow(over: Partial<EstimateRow> = {}): EstimateRow {
  return {
    id: ESTIMATE,
    state: 'draft',
    customerEmail: null,
    customerPhone: '087 123 4567',
    draft: {
      title: 'Bathroom',
      jobAddress: null,
      inclusions: [{ id: '1', text: 'Strip out', confirmed: true, source: 'trader' }],
      exclusions: [],
      exclusionsNoneSpecified: true,
      assumptions: [],
      customerSupplied: [],
      reviewFlags: [],
    },
    priceMode: 'single',
    detailedInputs: {},
    singleInputs: { centralCents: 400_000 },
    rangePct: 10,
    taxMode: 'plus',
    taxRatePct: 23,
    enquiryRef: ENQUIRY,
    ...over,
  }
}

const publishBody = {
  estimateId: ESTIMATE,
  idempotencyKey: crypto.randomUUID(),
  confirmedLowerCents: 360_000,
  confirmedUpperCents: 440_000,
  channel: 'whatsapp',
}

Deno.test(
  'a house member publishes without a businesses row, as Q3 Interiors, VAT included',
  async () => {
    const db = new FakeDb()
    db.estimates.set(ESTIMATE, { owner: OWNER, row: houseRow() })
    db.houses.set(OWNER, {
      house: HOUSE,
      checkedAt: now().toISOString(),
      confirmedAt: now().toISOString(),
    })
    let kicked = ''
    const res = await handlePublish(OWNER, publishBody, {
      db,
      now,
      afterEnquiryPublish: (id) => (kicked = id),
    })
    assertEquals(res.status, 200)
    const snapshot = db.published[0]?.snapshot as Record<string, unknown>
    assertEquals(snapshot.house, true)
    assertEquals(snapshot.taxLabel, 'VAT included')
    assertEquals(snapshot.business, {
      name: 'Q3 Interiors',
      logoUrl: null,
      initials: 'Q3',
      phone: '01 555 0100',
      email: 'office@example.com',
    })
    assertEquals(db.published[0]?.logoPath, null)
    assertEquals(kicked, ESTIMATE)
  },
)

Deno.test('without membership the same estimate needs a business', async () => {
  const db = new FakeDb()
  db.estimates.set(ESTIMATE, { owner: OWNER, row: houseRow() })
  const res = await handlePublish(OWNER, publishBody, { db, now })
  assertEquals(res.status, 422)
  const codes = (res.body as { missing: { code: string }[] }).missing.map((m) => m.code)
  assertEquals(codes, ['business_name', 'business_contact'])
})

Deno.test(
  'outbox: events delivered; an outage keeps them for retry; next step stored',
  async () => {
    const db = new FakeDb()
    const payload = (kind: string) => ({
      enquiryId: ENQUIRY,
      staffEmail: 'staff@example.com',
      kind,
      estimateId: ESTIMATE,
      version: 1,
      rangeLowCents: 360_000,
      rangeHighCents: 440_000,
      vatLabel: 'VAT included',
      statusUrl: `https://est.q3interiors.ie/#/estimates/${ESTIMATE}`,
      at: '2026-11-30T20:00:00Z',
    })
    db.outbox.push(
      {
        id: 1,
        estimateId: ESTIMATE,
        versionId: 'v1',
        kind: 'sent',
        payload: payload('sent'),
        delivered: false,
        attempts: 0,
      },
      {
        id: 2,
        estimateId: ESTIMATE,
        versionId: 'v1',
        kind: 'next_step',
        payload: payload('sent'),
        delivered: false,
        attempts: 0,
      },
    )
    const down = await deliverOutbox(db, fakeBridge({ down: true }).bridge)
    assertEquals(down, { delivered: 0, failed: 2 })
    assertEquals(
      db.outbox.map((r) => r.delivered),
      [false, false],
    )
    assertEquals(db.outbox[0]?.error, 'status_503')

    const { bridge, calls } = fakeBridge()
    const up = await deliverOutbox(db, bridge)
    assertEquals(up, { delivered: 2, failed: 0 })
    const event = calls.find((c) => c.action === 'estimate_event')?.args[0] as Record<
      string,
      unknown
    >
    assertEquals(event.kind, 'sent')
    assertEquals(event.rangeLowCents, 360_000)
    assertEquals(db.nextSteps.get('v1'), { label: 'Get my quote', url: QUOTE_URL })
    assertEquals(await deliverOutbox(db, bridge), { delivered: 0, failed: 0 })
    assertEquals(await deliverOutbox(db, null), { delivered: 0, failed: 0 })
  },
)

Deno.test('next step: only book.q3interiors.ie over https', () => {
  for (const bad of [
    'https://evil.example/q',
    'http://book.q3interiors.ie/q',
    'https://book.q3interiors.ie.evil.example/q',
    'https://user@book.q3interiors.ie/q',
    'https://book.q3interiors.ie:8443/q',
    'javascript:alert(1)',
    42,
  ]) {
    assertEquals(
      readPrefill({ enquiry: { quote_request_url: bad } }).quoteRequestUrl,
      null,
      String(bad),
    )
  }
  assertEquals(readPrefill({ enquiry: { quoteRequestUrl: QUOTE_URL } }).quoteRequestUrl, QUOTE_URL)
})

Deno.test('the customer view carries a stored next step; a bad stored url is dropped', async () => {
  const db = new FakeDb()
  db.estimates.set(ESTIMATE, { owner: OWNER, row: houseRow() })
  db.houses.set(OWNER, {
    house: HOUSE,
    checkedAt: now().toISOString(),
    confirmedAt: now().toISOString(),
  })
  const published = await handlePublish(OWNER, publishBody, { db, now })
  const token = (published.body as { url: string }).url.split('#/e/')[1] ?? ''
  const req = new Request('https://x/', { headers: { 'cf-connecting-ip': '203.0.113.1' } })
  let kicked = 0
  const deps = {
    db,
    storage: new FakeStorage(),
    addressSecret: 's',
    afterView: () => (kicked += 1),
  }
  db.nextSteps.set(ESTIMATE, { label: 'Get my quote', url: QUOTE_URL })
  const view = await handlePublicView(req, { token }, deps)
  const estimate = (view.body as { estimate: Record<string, unknown> }).estimate
  assertEquals(estimate.nextStep, { label: 'Get my quote', url: QUOTE_URL })
  assertEquals(estimate.house, true)
  assertEquals(kicked, 1)
  db.nextSteps.set(ESTIMATE, { label: 'Get my quote', url: 'https://evil.example/' })
  const again = await handlePublicView(req, { token }, deps)
  assert(!('nextStep' in (again.body as { estimate: Record<string, unknown> }).estimate))
})

Deno.test('bridge answers are read defensively', () => {
  assertEquals(readStaffCheck({ staff: false }), { staff: false })
  assertEquals(
    readStaffCheck({ is_staff: true, house: { name: 'Q3 Interiors', phone: '1', email: 'e' } }),
    {
      staff: true,
      house: { name: 'Q3 Interiors', phone: '1', email: 'e' },
    },
  )
  for (const bad of [null, {}, { staff: 'yes' }, []]) {
    let threw = false
    try {
      readStaffCheck(bad)
    } catch {
      threw = true
    }
    assertEquals(threw, true, JSON.stringify(bad))
  }
})

Deno.test(
  'the bridge request: secret header, anon key, no Origin, action in the body',
  async () => {
    let init: RequestInit | undefined
    let url = ''
    const bridge = createBridge(
      { url: 'https://bridge.example/fn', secret: 's3', anonKey: 'anon' },
      ((u: string, i?: RequestInit) => {
        url = u
        init = i
        return Promise.resolve(new Response(JSON.stringify({ staff: false })))
      }) as typeof fetch,
    )
    assertEquals(await bridge.staffCheck('a@example.com'), { staff: false })
    const h = new Headers(init?.headers)
    assertEquals(url, 'https://bridge.example/fn')
    assertEquals(h.get('x-q3-bridge-secret'), 's3')
    assertEquals(h.get('apikey'), 'anon')
    assertEquals(h.get('authorization'), 'Bearer anon')
    assertEquals(h.get('origin'), null)
    assertEquals(JSON.parse(String(init?.body)), { action: 'staff_check', email: 'a@example.com' })
    const failing = createBridge(
      { url: 'https://bridge.example/fn', secret: 's3', anonKey: 'anon' },
      (() => Promise.resolve(new Response('{}', { status: 500 }))) as unknown as typeof fetch,
    )
    let code = ''
    try {
      await failing.staffCheck('a@example.com')
    } catch (e) {
      code = e instanceof BridgeError ? e.code : 'other'
    }
    assertEquals(code, 'status_500')
  },
)
