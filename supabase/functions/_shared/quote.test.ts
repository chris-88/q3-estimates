import { assert, assertEquals, assertMatch } from '@std/assert'
import { buildPublicSnapshot, emptyScope } from '../_lib/estimate/index.ts'
import { sha256Hex } from './crypto.ts'
import { handleLink } from './link.ts'
import { notifyQuoteAnswer } from './notify.ts'
import { handlePublicEstimate, handlePublicRespond } from './public.ts'
import { handlePublicQuote, handlePublicQuoteRespond, handleQuotePublish } from './quote.ts'
import { quoteResponseEmail } from './response-email.ts'
import type { Mail, Mailer } from './smtp.ts'
import { ESTIMATE, FakeDb, FakeStorage, OWNER } from './testing/fakes.ts'

const VERSION = '7a000000-0000-4000-8000-000000000001'
const SENT = buildPublicSnapshot({
  scope: {
    ...emptyScope(),
    title: 'Bathroom refit',
    inclusions: [
      { id: '1', text: 'Strip out', confirmed: true, source: 'trader' },
      { id: '2', text: 'Tile walls', confirmed: true, source: 'trader' },
    ],
    exclusionsNoneSpecified: true,
  },
  business: {
    name: 'Doyle Plumbing',
    email: 'office@example.com',
    phone: '01 555 0100',
    taxMode: 'included',
    taxRatePct: null,
    initials: 'DP',
  },
  range: { lowerCents: 855_000, upperCents: 1_045_000 },
  taxLabel: 'VAT included',
  publishedAt: new Date('2026-12-08T10:00:00Z'),
})

function setup(opts: { house?: boolean } = {}) {
  const db = new FakeDb()
  db.quoteEstimates.set(ESTIMATE, {
    owner: OWNER,
    currentVersionId: VERSION,
    snapshot: opts.house ? { ...SENT, house: true } : SENT,
    priceInput: { tax: { mode: 'included', ratePct: null } },
    logoPath: null,
  })
  db.businesses.set(OWNER, {
    name: 'Doyle Plumbing',
    logoPath: null,
    initials: 'DP',
    phone: '01 555 0100',
    email: 'office@example.com',
    taxMode: 'included',
    taxRatePct: null,
  })
  return db
}

const now = () => new Date('2026-12-08T12:00:00Z')
const send = (db: FakeDb, over: Record<string, unknown> = {}) =>
  handleQuotePublish(
    OWNER,
    {
      estimateId: ESTIMATE,
      estimateVersionId: VERSION,
      idempotencyKey: crypto.randomUUID(),
      priceCents: 980_000,
      note: '  Price holds for\r\nmaterials in stock ',
      channel: 'whatsapp',
      ...over,
    },
    { db, now },
  )
const tokenOf = (body: unknown) =>
  String((body as { url: string }).url)
    .split('/')
    .pop()!
const req = () => new Request('http://functions:9000/x', { method: 'POST' })
const pub = (
  db: FakeDb,
  answersEnabled = true,
  afterAnswer?: (a: { responseId: string }) => void,
) => ({
  db,
  storage: new FakeStorage(),
  addressSecret: 's',
  answersEnabled,
  afterAnswer,
})

Deno.test(
  'quote-publish: Q-0001, the link at e.q3interiors.ie, defaults from the estimate as sent',
  async () => {
    const db = setup()
    const res = await send(db)
    assertEquals(res.status, 200)
    const body = res.body as Record<string, unknown>
    assertEquals(body.quoteNumber, 'Q-0001')
    assertEquals(body.versionNumber, 1)
    assertEquals(body.validUntil, '2027-01-07', '30 days, Dublin calendar')
    assertMatch(String(body.url), /^https:\/\/e\.q3interiors\.ie\/[A-Za-z0-9_-]{43}$/)
    const stored = db.quotePublishCalls[0]!
    assertEquals(stored.taxLabel, 'VAT included')
    assertEquals(stored.taxMode, 'included')
    assertEquals(stored.note, 'Price holds for\nmaterials in stock')
    const snap = stored.snapshot as Record<string, unknown>
    assertEquals(snap.inclusions, ['Strip out', 'Tile walls'])
    assertEquals(snap.priceCents, 980_000)
    assertEquals(snap.quotedOn, '2026-12-08')
    assert(!JSON.stringify(stored).includes(tokenOf(body)), 'the token is never stored')
  },
)

Deno.test(
  'quote-publish: a second job is Q-0002; a revision keeps the number and replaces the link',
  async () => {
    const db = setup()
    const first = await send(db)
    const second = await send(db, {
      scope: {
        inclusions: ['Strip out only'],
        exclusions: ['Tiles'],
        exclusionsNoneSpecified: false,
      },
      priceCents: 1_020_000,
    })
    assertEquals((second.body as { quoteNumber: string; versionNumber: number }).versionNumber, 2)
    assertEquals((second.body as { quoteNumber: string }).quoteNumber, 'Q-0001')
    const old = await handlePublicQuote(req(), { token: tokenOf(first.body) }, pub(db))
    assertEquals(old.body, { status: 'not_available' })
    db.quoteEstimates.set('other', { ...db.quoteEstimates.get(ESTIMATE)!, owner: OWNER })
    const other = await send(db, { estimateId: 'b2000000-0000-4000-8000-000000000002' })
    assertEquals(other.status, 404)
  },
)

Deno.test(
  'quote-publish: idempotent per attempt; refused for house, unsent and stale estimates',
  async () => {
    const db = setup()
    const key = crypto.randomUUID()
    const a = await send(db, { idempotencyKey: key })
    const b = await send(db, { idempotencyKey: key })
    assertEquals(
      (b.body as { quoteNumber: string }).quoteNumber,
      (a.body as { quoteNumber: string }).quoteNumber,
    )
    assertEquals(db.quoteVersions.length, 1)

    assertEquals((await send(setup({ house: true }))).body, { error: 'not_for_house' })
    const member = setup()
    member.houses.set(OWNER, {
      house: { name: 'Q3', phone: null, email: null },
      checkedAt: now().toISOString(),
      confirmedAt: now().toISOString(),
    })
    assertEquals((await send(member)).status, 403)
    assertEquals((await send(setup(), { estimateVersionId: crypto.randomUUID() })).body, {
      error: 'version_changed',
    })
    const unsent = setup()
    unsent.quoteEstimates.set(ESTIMATE, {
      owner: OWNER,
      currentVersionId: null,
      snapshot: null,
      priceInput: null,
      logoPath: null,
    })
    assertEquals((await send(unsent)).body, { error: 'not_sent' })
    assertEquals(
      (await send(setup(), { validUntil: '2026-12-08' })).status,
      200,
      'the date is checked in SQL',
    )
    assertEquals((await send(setup(), { priceCents: 0 })).status, 400)
    assertEquals((await send(setup(), { note: 'x'.repeat(601) })).body, {
      reason: 'note_too_long',
      error: 'bad_request',
    })
  },
)

Deno.test(
  'public-quote: the price and scope as sent; the first read is the view; answers by flag',
  async () => {
    const db = setup()
    const token = tokenOf((await send(db)).body)
    const res = await handlePublicQuote(req(), { token }, pub(db))
    const body = res.body as {
      status: string
      quote: Record<string, unknown>
      answersEnabled: boolean
      response: unknown
    }
    assertEquals(body.status, 'quote')
    assertEquals(body.quote.quoteNumber, 'Q-0001')
    assertEquals(body.quote.priceCents, 980_000)
    assertEquals(body.quote.taxLabel, 'VAT included')
    assertEquals(body.response, null)
    assertEquals(body.answersEnabled, true)
    const top = res.body as Record<string, unknown>
    assertEquals(
      [top.origin, top.option, top.deposit, top.depositRule, top.paymentPlan],
      ['trader', null, null, null, null],
    )
    assertEquals(db.quoteLinks.get(await sha256Hex(token))?.views, 1)
    const off = await handlePublicQuote(req(), { token }, pub(db, false))
    assertEquals((off.body as { answersEnabled: boolean }).answersEnabled, false)
  },
)

Deno.test(
  'public-quote-respond: accept once, same again, conflict, email once with the price',
  async () => {
    const db = setup()
    const token = tokenOf((await send(db)).body)
    const after: string[] = []
    const deps = pub(db, true, (a) => void after.push(a.responseId))
    assertEquals(
      (await handlePublicQuoteRespond(req(), { token, answer: 'accepted' }, deps)).body,
      { error: 'not_viewed' },
    )
    await handlePublicQuote(req(), { token }, deps)
    const yes = await handlePublicQuoteRespond(
      req(),
      { token, answer: 'accepted', message: 'January please' },
      deps,
    )
    assertEquals(yes.status, 200)
    assertEquals((yes.body as { response: { answer: string } }).response.answer, 'accepted')
    assertEquals(
      (await handlePublicQuoteRespond(req(), { token, answer: 'accepted' }, deps)).status,
      200,
    )
    const no = await handlePublicQuoteRespond(req(), { token, answer: 'declined' }, deps)
    assertEquals(no.status, 409)
    assertEquals(
      (no.body as { error: string; response: { answer: string } }).response.answer,
      'accepted',
    )
    assertEquals(after.length, 1)

    const sent: Mail[] = []
    const mailer: Mailer = { send: (m) => void sent.push(m) as unknown as Promise<void> }
    assertEquals(
      await notifyQuoteAnswer(db, { send: (m) => (sent.push(m), Promise.resolve()) }, after[0]!),
      'sent',
    )
    assertEquals(await notifyQuoteAnswer(db, mailer, after[0]!), 'not_sent')
    assertEquals(sent.length, 1)
    assertEquals(sent[0]!.subject, 'Aoife Byrne accepted your quote for Bathroom refit')
    assert(sent[0]!.text.includes('€9,800.00, VAT included · Q-0001'))
    assert(sent[0]!.text.includes('Your next step: agree a start date with them.'))
    assert(!sent[0]!.subject.includes('January'), 'the message never in the subject')
    assert(!sent[0]!.text.includes(token))
  },
)

Deno.test('public-quote-respond: switched off, expired, withdrawn, bad input', async () => {
  const db = setup()
  const token = tokenOf((await send(db)).body)
  await handlePublicQuote(req(), { token }, pub(db))
  assertEquals(
    (await handlePublicQuoteRespond(req(), { token, answer: 'accepted' }, pub(db, false))).body,
    {
      error: 'quote_answers_off',
    },
  )
  const link = db.quoteLinks.get(await sha256Hex(token))!
  link.expired = true
  assertEquals(
    (await handlePublicQuoteRespond(req(), { token, answer: 'declined' }, pub(db))).body,
    {
      error: 'quote_expired',
    },
  )
  const expired = await handlePublicQuote(req(), { token }, pub(db))
  const e = expired.body as Record<string, unknown>
  assertEquals(e.status, 'expired')
  assertEquals(e.quoteNumber, 'Q-0001')
  assert(!JSON.stringify(e).includes('980000'), 'no price once expired')
  link.expired = false
  link.revoked = true
  assertEquals((await handlePublicQuote(req(), { token }, pub(db))).body, {
    status: 'not_available',
  })
  assertEquals(
    (await handlePublicQuoteRespond(req(), { token, answer: 'declined' }, pub(db))).body,
    { status: 'not_available' },
  )
  assertEquals(
    (await handlePublicQuoteRespond(req(), { token: 'short', answer: 'declined' }, pub(db))).body,
    { status: 'not_available' },
  )
  assertEquals(
    (await handlePublicQuoteRespond(req(), { token, answer: 'maybe' }, pub(db))).status,
    400,
  )
  assertEquals(
    (
      await handlePublicQuoteRespond(
        req(),
        { token, answer: 'declined', message: 'x'.repeat(501) },
        pub(db),
      )
    ).body,
    { reason: 'message_too_long', error: 'bad_request' },
  )
  db.rateAllowed = false
  assertEquals((await handlePublicQuote(req(), { token }, pub(db))).status, 429)
})

Deno.test(
  'the estimate link: says there is a quote, opens it by its own token, stops its own answers',
  async () => {
    const db = setup()
    const quoteToken = tokenOf((await send(db)).body)
    // An estimate link for the same job.
    const estimateToken = 'E'.repeat(43)
    const estimateHash = await sha256Hex(estimateToken)
    db.links.set(estimateHash, {
      owner: OWNER,
      estimateId: ESTIMATE,
      publishKey: crypto.randomUUID(),
      tokenHash: estimateHash,
      formulaVersion: 'margin-v1',
      priceInput: {},
      quote: {},
      lowerCents: 1,
      centralCents: 1,
      upperCents: 1,
      snapshot: SENT,
      logoPath: null,
      channel: 'share',
      revoked: false,
      views: 1,
    })
    db.estimateTokens.set(estimateHash, ESTIMATE)
    db.quoteNotices.set(ESTIMATE, { quoteNumber: 1, sentAt: '2026-12-08T12:00:00.000Z' })
    const landing = await handlePublicEstimate(
      req(),
      { token: estimateToken },
      { db, storage: null, addressSecret: 's' },
    )
    assertEquals((landing.body as { quote: unknown }).quote, {
      quoteNumber: 'Q-0001',
      sentAt: '2026-12-08T12:00:00.000Z',
    })
    const viaEstimate = await handlePublicQuote(req(), { estimateToken }, pub(db))
    assertEquals((viaEstimate.body as { status: string }).status, 'quote')
    assertEquals(
      db.quoteLinks.get(await sha256Hex(quoteToken))?.views,
      1,
      'the view lands on the quote link',
    )
    db.respondToLink = () => Promise.resolve({ outcome: 'quote_sent' as const })
    assertEquals(
      (
        await handlePublicRespond(
          req(),
          { token: estimateToken, answer: 'wants_quote' },
          { db, storage: null, addressSecret: 's' },
        )
      ).body,
      { error: 'quote_sent' },
    )
  },
)

Deno.test(
  'the link preview of a quote: "Quote from", no price, never a view, sent to #/q/',
  async () => {
    const db = setup()
    const token = tokenOf((await send(db)).body)
    const page = await handleLink(
      new Request(`http://functions:9000/link`, { headers: { 'x-q3e-link-path': `/${token}` } }),
      { db, storage: new FakeStorage(), addressSecret: 's' },
    )
    const html = await page.text()
    assert(
      html.includes('<meta property="og:title" content="Estimate from Doyle Plumbing">') === false,
    )
    assert(html.includes('<meta property="og:title" content="Quote from Doyle Plumbing">'))
    assert(html.includes(`https://est.q3interiors.ie/#/q/${token}`))
    assert(html.includes('<meta property="og:description" content="Tap to open the quote.">'))
    for (const price of ['9,800', '980000', '9800'])
      assert(!html.includes(price), `price ${price} in the preview`)
    assertEquals(db.quoteLinks.get(await sha256Hex(token))?.views, 0, 'the preview is never a view')
    assertEquals(db.quotePeeks, 1)
  },
)

Deno.test('the quote email for a no has no next step; unknown answers read plainly', () => {
  const base = {
    to: 'office@example.com',
    businessName: 'Doyle',
    customerName: null,
    jobTitle: null,
    estimateId: ESTIMATE,
    message: 'Too dear',
    priceCents: 980_000,
    taxLabel: 'VAT included',
    quoteNumber: 7,
  }
  const no = quoteResponseEmail({ ...base, answer: 'declined' })
  assertEquals(no.subject, 'Your customer said no to your quote for your job')
  assert(!no.text.includes('next step'))
  assert(no.text.includes('Q-0007'))
  assertEquals(
    quoteResponseEmail({ ...base, answer: 'later' }).subject,
    'Your customer answered your quote for your job',
  )
})

Deno.test(
  '14c: a replaced, withdrawn or expired quote link lands on the quote page; unknown and malformed do not',
  async () => {
    const db = setup()
    const first = tokenOf((await send(db)).body)
    const second = tokenOf((await send(db)).body)
    const deps = { db, storage: new FakeStorage(), addressSecret: 's' }
    const open = async (token: string) =>
      await (
        await handleLink(
          new Request('http://functions:9000/link', {
            headers: { 'x-q3e-link-path': `/${token}` },
          }),
          deps,
        )
      ).text()
    // Replaced: neutral preview, quote route.
    const replaced = await open(first)
    assert(replaced.includes('<meta property="og:title" content="Estimate">'), 'neutral title')
    assert(replaced.includes(`https://est.q3interiors.ie/#/q/${first}`), 'to the quote page')
    for (const price of ['9,800', '980000']) assert(!replaced.includes(price))
    // Withdrawn: the same.
    db.quoteLinks.get(await sha256Hex(second))!.revoked = true
    const withdrawn = await open(second)
    assert(withdrawn.includes(`https://est.q3interiors.ie/#/q/${second}`))
    assert(withdrawn.includes('<meta property="og:title" content="Estimate">'))
    // Expired (still a live link): its own title, the quote page.
    const third = tokenOf((await send(db)).body)
    db.quoteLinks.get(await sha256Hex(third))!.expired = true
    const expired = await open(third)
    assert(expired.includes('<meta property="og:title" content="Quote from Doyle Plumbing">'))
    assert(expired.includes(`https://est.q3interiors.ie/#/q/${third}`))
    // Unknown and malformed: exactly as before, to the estimate route.
    const unknown = 'U'.repeat(43)
    const malformed = 'abcdefghijklmnopqrstuvwxyz'
    const u = (await open(unknown)).replaceAll(unknown, 'TOKEN')
    const m = (await open(malformed)).replaceAll(malformed, 'TOKEN')
    assertEquals(u, m)
    assert(u.includes('https://est.q3interiors.ie/#/e/TOKEN'))
  },
)

Deno.test('15c: a quote sent by a pick reads its origin, option and deposit', async () => {
  const db = setup()
  const token = tokenOf((await send(db)).body)
  db.quoteExtras.set(db.quoteVersions[0]!.id, {
    origin: 'customer_choice',
    option: { key: 'middle', name: 'Upgraded', summary: 'Better trims', points: ['Metal edging'] },
    deposit: { pct: null, cents: 120_000 },
    depositMode: 'materials',
    paymentPlan: {
      version: 'v1',
      lines: [
        { key: 'deposit', cents: 120_000 },
        { key: 'balance', cents: 860_000 },
      ],
    },
  })
  const body = (await handlePublicQuote(req(), { token }, pub(db))).body as Record<string, unknown>
  assertEquals(body.origin, 'customer_choice')
  assertEquals((body.option as { name: string }).name, 'Upgraded')
  assertEquals(body.deposit, { pct: null, cents: 120_000 })
  assertEquals(body.depositRule, { mode: 'materials', pct: null })
  assertEquals((body.paymentPlan as { lines: unknown[] }).lines.length, 2)
})
