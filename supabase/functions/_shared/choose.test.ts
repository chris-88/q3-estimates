import { assert, assertEquals } from '@std/assert'
import { buildEstimateOptions, defaultOptionWords } from '../_lib/estimate/index.ts'
import { handlePublicChoose } from './choose.ts'
import { randomToken, sha256Hex } from './crypto.ts'
import { notifyAnswer } from './notify.ts'
import { handlePublicEstimate, handlePublicRespond, handlePublicView } from './public.ts'
import { handlePublish } from './publish.ts'
import { responseEmail } from './response-email.ts'
import type { Mail } from './smtp.ts'
import { ESTIMATE, FakeDb, OWNER } from './testing/fakes.ts'
import type { EstimateRow } from './types.ts'

const row = (over: Partial<EstimateRow> = {}): EstimateRow => ({
  id: ESTIMATE,
  state: 'draft',
  customerEmail: null,
  customerPhone: '087 123 4567',
  draft: {
    title: 'Bathroom refit',
    jobAddress: null,
    inclusions: [{ id: '1', text: 'Strip out', confirmed: true, source: 'trader' }],
    exclusions: [],
    exclusionsNoneSpecified: true,
    assumptions: [],
    customerSupplied: [],
    reviewFlags: [],
  },
  priceMode: 'detailed',
  detailedInputs: {
    materialsCents: 120_000,
    labour: { kind: 'days', days: 5, dailyRateCents: 30_000 },
    companyCostPct: 10,
    profitPct: 20,
  },
  singleInputs: { centralCents: 400_000 },
  rangePct: null,
  taxMode: 'included',
  taxRatePct: null,
  ...over,
})

function setup() {
  const db = new FakeDb()
  db.estimates.set(ESTIMATE, { owner: OWNER, row: row() })
  db.businesses.set(OWNER, {
    name: 'Doyle Tiling',
    logoPath: null,
    initials: 'DT',
    phone: '01 555 0100',
    email: 'office@example.com',
    taxMode: 'included',
    taxRatePct: null,
  })
  db.trades.set(OWNER, 'tiler')
  return db
}

const now = () => new Date('2026-12-08T12:00:00Z')
const publish = (db: FakeDb, over: Record<string, unknown> = {}) =>
  handlePublish(
    OWNER,
    {
      estimateId: ESTIMATE,
      idempotencyKey: crypto.randomUUID(),
      // 3,712.50 + 13.5% VAT = 4,213.69: 4,200 / 4,400 / 4,650
      confirmedLowerCents: 420_000,
      confirmedUpperCents: 465_000,
      channel: 'whatsapp',
      presentation: 'options',
      ...over,
    },
    { db, now },
  )
const req = () => new Request('http://functions:9000/x', { method: 'POST' })
const tokenOf = (body: unknown) =>
  String((body as { url: string }).url)
    .split('/')
    .pop()!

Deno.test(
  'publish with options: prices from the basic, the tiler copy, a range kept for older pages',
  async () => {
    const db = setup()
    const res = await publish(db)
    assertEquals(res.status, 200)
    const stored = db.published[0]!
    const options = stored.options as ReturnType<typeof buildEstimateOptions>
    assertEquals(
      options.items.map((i) => [i.key, i.name, i.exactCents, i.priceCents, i.stepCents]),
      [
        ['basic', 'Standard', 421_369, 420_000, 0],
        ['middle', 'Upgraded', 442_437, 440_000, 20_000],
        ['top', 'Premium', 463_506, 465_000, 45_000],
      ],
    )
    assertEquals(options.trade, 'tiler')
    assertEquals(options.copyVersion, 'options-copy-v1')
    assertEquals(
      [stored.lowerCents, stored.centralCents, stored.upperCents],
      [420_000, 421_369, 465_000],
    )
    assertEquals((stored.snapshot as { range: unknown }).range, {
      lowerCents: 420_000,
      upperCents: 465_000,
    })
  },
)

Deno.test(
  'publish with options: the words sent win; a stale confirm gets the option figures; house refused',
  async () => {
    const db = setup()
    const words = defaultOptionWords('painter').map((w) => ({ ...w, name: `${w.name} plus` }))
    await publish(db, { options: { trade: 'painter', words } })
    const options = db.published[0]!.options as ReturnType<typeof buildEstimateOptions>
    assertEquals(options.trade, 'painter')
    assertEquals(options.items[1]!.name, 'Upgraded plus')
    const stale = await publish(setup(), { confirmedLowerCents: 1, confirmedUpperCents: 2 })
    assertEquals(stale.body, { lowerCents: 420_000, upperCents: 465_000, error: 'price_changed' })
    const house = setup()
    house.houses.set(OWNER, {
      house: { name: 'Q3 Interiors', phone: null, email: null },
      checkedAt: now().toISOString(),
      confirmedAt: now().toISOString(),
    })
    assertEquals((await publish(house)).body, { error: 'not_for_house' })
    // Without presentation (an older app) the estimate is a range estimate as before.
    const older = setup()
    older.estimates.set(ESTIMATE, { owner: OWNER, row: row({ rangePct: 10 }) })
    const r = await publish(older, {
      presentation: undefined,
      confirmedLowerCents: 380_000,
      confirmedUpperCents: 465_000,
    })
    assertEquals(r.status, 200)
    assertEquals(older.published[0]!.options, null)
  },
)

async function viewed() {
  const db = setup()
  const token = tokenOf((await publish(db)).body)
  db.storedOptions.set(ESTIMATE, db.published[0]!.options)
  await handlePublicView(req(), { token }, { db, storage: null, addressSecret: 's' })
  const answered: string[] = []
  const deps = {
    db,
    addressSecret: 's',
    now,
    afterAnswer: (a: { responseId: string }) => void answered.push(a.responseId),
  }
  return { db, token, deps, answered }
}

Deno.test('the view offers the three options without exact figures', async () => {
  const { db, token } = await viewed()
  const view = (await handlePublicView(req(), { token }, { db, storage: null, addressSecret: 's' }))
    .body as Record<string, unknown>
  assertEquals(view.presentation, 'options')
  const options = view.options as Record<string, unknown>[]
  assertEquals(
    options.map((o) => [o.key, o.name, o.priceCents]),
    [
      ['basic', 'Standard', 420_000],
      ['middle', 'Upgraded', 440_000],
      ['top', 'Premium', 465_000],
    ],
  )
  assert(!JSON.stringify(options).includes('exactCents'))
  assertEquals(
    options.map((o) => o.deposit),
    [
      { pct: 10, cents: 42_000 },
      { pct: 10, cents: 44_000 },
      { pct: 10, cents: 46_500 },
    ],
  )
  const landing = (
    await handlePublicEstimate(req(), { token }, { db, storage: null, addressSecret: 's' })
  ).body as Record<string, unknown>
  assert(!('options' in landing), 'not on the landing (before the €1 view)')
})

Deno.test(
  'choose the middle: the quote at €4,400, deposit €440, once; a different choice is a conflict',
  async () => {
    const { db, token, deps, answered } = await viewed()
    const res = await handlePublicChoose(
      req(),
      { token, choice: 'middle', message: ' Next month ' },
      deps,
    )
    assertEquals(res.status, 200)
    const body = res.body as {
      status: string
      response: Record<string, unknown>
      quote: Record<string, unknown>
    }
    assertEquals(body.status, 'chose')
    assertEquals(body.response.optionKey, 'middle')
    assertEquals(body.response.message, 'Next month')
    assertEquals(body.quote.quoteNumber, 'Q-0001')
    assertEquals(body.quote.priceCents, 440_000)
    assertEquals(body.quote.deposit, { pct: 10, cents: 44_000 })
    assertEquals((body.quote.option as { name: string }).name, 'Upgraded')
    assertEquals(body.quote.validUntil, '2027-01-07')
    const snap = db.chooseCalls[0]!.quoteSnapshot as Record<string, unknown>
    assertEquals(
      [snap.priceCents, snap.jobTitle, snap.taxLabel],
      [440_000, 'Bathroom refit', 'VAT included'],
    )
    assert(!JSON.stringify(body).includes('url'), 'no quote token or URL in the answer')
    assertEquals((await handlePublicChoose(req(), { token, choice: 'middle' }, deps)).status, 200)
    const other = await handlePublicChoose(req(), { token, choice: 'top' }, deps)
    assertEquals(other.status, 409)
    assertEquals((other.body as { response: { optionKey: string } }).response.optionKey, 'middle')
    assertEquals(answered.length, 1)
  },
)

Deno.test(
  'a no, before the view, on a range estimate, bad input, rate limit; the estimate yes refused',
  async () => {
    const { db, token, deps } = await viewed()
    const no = await handlePublicChoose(
      req(),
      { token, choice: 'declined', message: 'Too dear' },
      deps,
    )
    assertEquals(no.body, {
      status: 'answered',
      response: {
        answer: 'declined',
        optionKey: null,
        message: 'Too dear',
        answeredAt: '2026-12-08T14:00:00.000Z',
      },
    })
    const fresh = setup()
    const t2 = tokenOf((await publish(fresh)).body)
    fresh.storedOptions.set(ESTIMATE, fresh.published[0]!.options)
    assertEquals(
      (await handlePublicChoose(req(), { token: t2, choice: 'basic' }, { ...deps, db: fresh }))
        .body,
      { error: 'not_viewed' },
    )
    const range = setup()
    range.estimates.set(ESTIMATE, { owner: OWNER, row: row({ rangePct: 10 }) })
    const t3 = tokenOf(
      (
        await publish(range, {
          presentation: undefined,
          confirmedLowerCents: 380_000,
          confirmedUpperCents: 465_000,
        })
      ).body,
    )
    assertEquals(
      (await handlePublicChoose(req(), { token: t3, choice: 'basic' }, { ...deps, db: range }))
        .body,
      { error: 'not_options' },
    )
    assertEquals(
      (await handlePublicChoose(req(), { token: 'short', choice: 'basic' }, deps)).body,
      { status: 'not_available' },
    )
    assertEquals(
      (await handlePublicChoose(req(), { token: randomToken(), choice: 'basic' }, deps)).body,
      { status: 'not_available' },
    )
    assertEquals((await handlePublicChoose(req(), { token, choice: 'cheapest' }, deps)).status, 400)
    assertEquals(
      (
        await handlePublicChoose(
          req(),
          { token, choice: 'declined', message: 'x'.repeat(501) },
          deps,
        )
      ).body,
      { reason: 'message_too_long', error: 'bad_request' },
    )
    db.respondToLink = () => Promise.resolve({ outcome: 'options_estimate' as const })
    assertEquals(
      (
        await handlePublicRespond(
          req(),
          { token, answer: 'wants_quote' },
          { db, storage: null, addressSecret: 's' },
        )
      ).body,
      { error: 'options_estimate' },
    )
    db.rateAllowed = false
    assertEquals((await handlePublicChoose(req(), { token, choice: 'basic' }, deps)).status, 429)
    assertEquals((await sha256Hex(token)) !== '', true)
  },
)

Deno.test(
  'the choice email: option, price, quote number, deposit and the next step, once',
  async () => {
    const mail = responseEmail({
      to: 'office@example.com',
      businessName: 'Doyle Tiling',
      customerName: 'Aoife Byrne',
      jobTitle: 'Bathroom refit',
      estimateId: ESTIMATE,
      answer: 'chose',
      message: 'Next month',
      optionName: 'Upgraded',
      priceCents: 440_000,
      taxLabel: 'VAT included',
      quoteNumber: 1,
      depositCents: 44_000,
    })
    assertEquals(mail.subject, 'Aoife Byrne chose Upgraded: Bathroom refit')
    assert(
      mail.text.startsWith(
        'Aoife Byrne chose Upgraded: €4,400.00, VAT included. Quote Q-0001 has been sent.',
      ),
    )
    assert(mail.text.includes('Next: take the 10% deposit (€440.00) and agree a start date.'))
    assert(!mail.subject.includes('Next month'))
    const { db, token, deps, answered } = await viewed()
    await handlePublicChoose(req(), { token, choice: 'top' }, deps)
    const sent: Mail[] = []
    const mailer = { send: (m: Mail) => (sent.push(m), Promise.resolve()) }
    assertEquals(
      await notifyAnswer(db, mailer, answered[0]!),
      'not_sent',
      'the fake email claim is for round 13 answers',
    )
  },
)

Deno.test(
  'round 16: 25% stored with the options, returned on the view and the choice',
  async () => {
    const db = setup()
    const token = tokenOf((await publish(db, { deposit: { mode: 'percent', pct: 25 } })).body)
    const stored = db.published[0]!.options as ReturnType<typeof buildEstimateOptions>
    assertEquals(stored.depositRule, { mode: 'percent', pct: 25 })
    assertEquals(
      stored.items.map((i) => i.deposit.cents),
      [105_000, 110_000, 116_250],
    )
    db.storedOptions.set(ESTIMATE, stored)
    const view = (
      await handlePublicView(req(), { token }, { db, storage: null, addressSecret: 's' })
    ).body as Record<string, unknown>
    assertEquals(view.depositRule, { mode: 'percent', pct: 25 })
    assertEquals((view.options as { deposit: unknown }[])[0]!.deposit, { pct: 25, cents: 105_000 })
    const chose = (
      await handlePublicChoose(req(), { token, choice: 'basic' }, { db, addressSecret: 's', now })
    ).body as {
      quote: { deposit: unknown; depositRule: unknown }
    }
    assertEquals(chose.quote.deposit, { pct: 25, cents: 105_000 })
    assertEquals(chose.quote.depositRule, { mode: 'percent', pct: 25 })
  },
)

Deno.test(
  'round 16: materials on a detailed job: €1,200 on every option, no percentage, no word "materials" in a label',
  async () => {
    const db = setup()
    const token = tokenOf((await publish(db, { deposit: { mode: 'materials' } })).body)
    const stored = db.published[0]!.options as ReturnType<typeof buildEstimateOptions>
    assertEquals(
      stored.items.map((i) => i.deposit),
      [
        { pct: null, cents: 120_000 },
        { pct: null, cents: 120_000 },
        { pct: null, cents: 120_000 },
      ],
    )
    db.storedOptions.set(ESTIMATE, stored)
    const view = (
      await handlePublicView(req(), { token }, { db, storage: null, addressSecret: 's' })
    ).body as Record<string, unknown>
    assertEquals(view.depositRule, { mode: 'materials', pct: null })
    const chose = (
      await handlePublicChoose(req(), { token, choice: 'top' }, { db, addressSecret: 's', now })
    ).body as {
      quote: { deposit: unknown; depositRule: unknown }
    }
    assertEquals(chose.quote.deposit, { pct: null, cents: 120_000 })
    assertEquals(chose.quote.depositRule, { mode: 'materials', pct: null })
  },
)

Deno.test(
  'round 16: materials refused without a materials figure (a single typed price)',
  async () => {
    const single = setup()
    single.estimates.set(ESTIMATE, {
      owner: OWNER,
      row: row({ priceMode: 'single', singleInputs: { centralCents: 400_000 } }),
    })
    const r = await publish(single, {
      deposit: { mode: 'materials' },
      confirmedLowerCents: 400_000,
      confirmedUpperCents: 440_000,
    })
    assertEquals(r.body, { reason: 'no_materials', error: 'bad_request' })
    const none = setup()
    none.estimates.set(ESTIMATE, {
      owner: OWNER,
      row: row({
        detailedInputs: {
          materialsCents: 0,
          labour: { kind: 'days', days: 5, dailyRateCents: 30_000 },
          companyCostPct: 10,
          profitPct: 20,
        },
      }),
    })
    assertEquals((await publish(none, { deposit: { mode: 'materials' } })).status, 400)
    assertEquals((await publish(setup(), { deposit: { mode: 'percent', pct: 12 } })).status, 400)
  },
)

Deno.test('round 16: the email states the deposit as the rule does; none at zero', () => {
  const base = {
    to: 'office@example.com',
    businessName: 'Doyle',
    customerName: 'Aoife Byrne',
    jobTitle: 'Hall',
    estimateId: ESTIMATE,
    answer: 'chose',
    message: null,
    optionName: 'Standard',
    priceCents: 950_000,
    taxLabel: 'VAT included',
    quoteNumber: 1,
  }
  assert(
    responseEmail({
      ...base,
      depositCents: 237_500,
      depositPct: 25,
      depositMode: 'percent',
    }).text.includes('Next: take the 25% deposit (€2,375.00) and agree a start date.'),
  )
  const materials = responseEmail({
    ...base,
    depositCents: 120_000,
    depositPct: null,
    depositMode: 'materials',
  }).text
  assert(materials.includes('Next: take the deposit (€1,200.00) and agree a start date.'))
  assert(!materials.toLowerCase().includes('materials'))
  const zero = responseEmail({
    ...base,
    depositCents: 0,
    depositPct: 0,
    depositMode: 'percent',
  }).text
  assert(zero.includes('Next: agree a start date.'))
  assert(!zero.includes('deposit'))
})

Deno.test(
  'round 17: a 6-week job stores each option plan, and the view and the choice return it',
  async () => {
    const db = setup()
    const token = tokenOf((await publish(db, { jobWeeks: 6 })).body)
    const stored = db.published[0]!.options as ReturnType<typeof buildEstimateOptions>
    assertEquals(stored.jobWeeks, 6)
    // €4,200 at 10%: 420 / (4,200 - 420 - 210) / 2 = 1,785 / 1,995
    assertEquals(stored.items[0]!.plan.lines, [
      { key: 'deposit', cents: 42_000 },
      { key: 'halfway', cents: 178_500 },
      { key: 'completion', cents: 199_500 },
    ])
    db.storedOptions.set(ESTIMATE, stored)
    const view = (
      await handlePublicView(req(), { token }, { db, storage: null, addressSecret: 's' })
    ).body as {
      options: { plan: unknown }[]
    }
    assertEquals(view.options[0]!.plan, stored.items[0]!.plan)
    const chose = (
      await handlePublicChoose(req(), { token, choice: 'basic' }, { db, addressSecret: 's', now })
    ).body as {
      quote: { plan: unknown }
    }
    assertEquals(chose.quote.plan, stored.items[0]!.plan)
    assertEquals((await publish(setup(), { jobWeeks: 6.3 })).status, 400)
  },
)
