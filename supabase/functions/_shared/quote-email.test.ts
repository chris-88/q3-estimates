import { assert, assertEquals, assertFalse } from '@std/assert'
import { buildPublicSnapshot, emptyScope, maskEmail } from '../_lib/estimate/index.ts'
import { sha256Hex } from './crypto.ts'
import { handlePublicQuote, handleQuotePublish } from './quote.ts'
import { quoteCopyEmail, type QuoteCopy } from './quote-copy-email.ts'
import { handlePublicQuoteEmail } from './quote-email.ts'
import { buildMessage, SmtpError, type Mail } from './smtp.ts'
import { ESTIMATE, FakeDb, OWNER } from './testing/fakes.ts'

const CONFIG = {
  host: 'h',
  port: 587,
  user: 'u',
  pass: 'p',
  from: 'quotes@example.com',
  fromName: 'Q3',
}
const VERSION = '7a000000-0000-4000-8000-000000000001'
const TO = 'aoife.byrne@gmail.example.com'

function setup(business: { name?: string; email?: string | null; title?: string } = {}) {
  const db = new FakeDb()
  db.quoteEstimates.set(ESTIMATE, {
    owner: OWNER,
    currentVersionId: VERSION,
    snapshot: buildPublicSnapshot({
      scope: {
        ...emptyScope(),
        title: business.title ?? 'Bathroom refit',
        inclusions: [
          { id: '1', text: 'Strip out the old suite', confirmed: true, source: 'trader' },
        ],
        exclusions: [{ id: '2', text: 'Painting', confirmed: true, source: 'trader' }],
      },
      business: {
        name: business.name ?? 'Pat Sample Plumbing',
        email: business.email === undefined ? 'pat@example.com' : business.email,
        phone: '087 765 4321',
        taxMode: 'included',
        taxRatePct: null,
        initials: 'PS',
      },
      range: { lowerCents: 900_000, upperCents: 1_100_000 },
      taxLabel: 'VAT included',
      publishedAt: new Date('2026-12-08T10:00:00Z'),
    }),
    priceInput: { tax: { mode: 'included', ratePct: null } },
    logoPath: null,
  })
  return db
}

const now = () => new Date('2026-12-09T12:00:00Z')
async function sent(db: FakeDb) {
  const res = await handleQuotePublish(
    OWNER,
    {
      estimateId: ESTIMATE,
      estimateVersionId: VERSION,
      idempotencyKey: crypto.randomUUID(),
      priceCents: 1_000_000,
      note: null,
      channel: 'whatsapp',
    },
    { db, now },
  )
  return String((res.body as { url: string }).url)
    .split('/')
    .pop()!
}

const req = () => new Request('http://functions:9000/x', { method: 'POST' })
function mailer(fail?: Error) {
  const out: Mail[] = []
  return {
    out,
    send: (m: Mail) => (fail ? Promise.reject(fail) : (out.push(m), Promise.resolve())),
  }
}
const ask = (db: FakeDb, m: ReturnType<typeof mailer> | null, body: unknown) =>
  handlePublicQuoteEmail(req(), body, { db, mailer: m, addressSecret: 's' })

Deno.test('a hand-sent quote: sent once to the address typed, masked in the answer', async () => {
  const db = setup()
  const token = await sent(db)
  const m = mailer()
  const res = await ask(db, m, { token, email: `  ${TO} ` })
  assertEquals(res.status, 200)
  assertEquals(res.body, { status: 'sent', maskedEmail: 'a••••@gmail.example.com' })
  assertEquals(m.out.length, 1)
  const mail = m.out[0]!
  assertEquals(mail.to, TO)
  assertEquals(mail.fromName, 'Pat Sample Plumbing via Q3')
  assertEquals(mail.replyTo, 'pat@example.com')
  assertEquals(mail.subject, 'Your quote from Pat Sample Plumbing: Bathroom refit')
  assertEquals(
    mail.text,
    [
      'Here is your quote Q-0001 from Pat Sample Plumbing.',
      '',
      'Bathroom refit',
      '€10,000, VAT included',
      'Good until Fri 8 Jan 2027',
      '',
      "What's included",
      '- Strip out the old suite',
      '',
      'Not included',
      '- Painting',
      '',
      `See it online: https://e.q3interiors.ie/${token}`,
      '',
      'Pat Sample Plumbing',
      '087 765 4321 · pat@example.com',
      '',
    ].join('\n'),
  )
  assert(mail.html.includes('<li>Strip out the old suite</li>'))
})

Deno.test('the address appears in no stored row and no log line', async () => {
  const db = setup()
  const token = await sent(db)
  const logged: unknown[] = []
  const original = console.error
  console.error = (...a: unknown[]) => void logged.push(a)
  try {
    await ask(db, mailer(), { token, email: TO })
    const refused = await ask(db, mailer(new SmtpError('550', `Invalid 'to' field <${TO}>`)), {
      token,
      email: TO,
    })
    assertEquals(refused.status, 422)
    assertEquals(refused.body, { error: 'email_not_sent' })
  } finally {
    console.error = original
  }
  const everything = JSON.stringify(db, (_k, v) =>
    v instanceof Map ? [...v.entries()] : v,
  ) as string
  assertFalse(everything.includes('aoife'), 'not in any table of the fake')
  assertFalse(everything.includes('gmail'))
  assertEquals(logged.length, 1)
  assertFalse(JSON.stringify(logged).includes('aoife'), 'the log has the domain at most')
  assertEquals(
    [...db.quoteEmailSends.values()],
    [2],
    'the count is per link, and a refused send counts',
  )
})

Deno.test('3 sends per link, then email_limit; the limit is not per address', async () => {
  const db = setup()
  const token = await sent(db)
  const m = mailer()
  for (const email of ['a@example.com', 'b@example.com', 'c@example.com'])
    assertEquals((await ask(db, m, { token, email })).status, 200)
  const fourth = await ask(db, m, { token, email: 'd@example.com' })
  assertEquals([fourth.status, fourth.body], [409, { error: 'email_limit' }])
  assertEquals(m.out.length, 3)
})

Deno.test('bad addresses: bad_email, nothing sent, nothing counted', async () => {
  const db = setup()
  const token = await sent(db)
  const m = mailer()
  for (const email of [
    'no-at-sign',
    'a@b',
    'two@at@example.com',
    'a b@example.com',
    'a@example.com\r\nBcc: x@example.com',
    'a@example.com>, <x@example.com',
    '"a"@example.com',
    `${'a'.repeat(250)}@example.com`,
    '',
  ]) {
    const r = await ask(db, m, { token, email })
    assertEquals([email, r.status, r.body], [email, 400, { error: 'bad_email' }])
  }
  assertEquals((await ask(db, m, { token, email: 5 })).body, { error: 'bad_request' })
  assertEquals((await ask(db, m, { email: TO })).body, { error: 'bad_request' })
  assertEquals(m.out.length, 0)
  assertEquals(db.quoteEmailSends.size, 0)
})

Deno.test(
  'refused: unknown, withdrawn and expired links; no mailer is email_not_sent',
  async () => {
    const db = setup()
    const token = await sent(db)
    const m = mailer()
    const unknown = 'A'.repeat(43)
    assertEquals((await ask(db, m, { token: unknown, email: TO })).body, {
      status: 'not_available',
    })
    const link = db.quoteLinks.get(await sha256Hex(token))!
    link.expired = true
    assertEquals((await ask(db, m, { token, email: TO })).body, { status: 'not_available' })
    link.expired = false
    assertEquals((await ask(db, null, { token, email: TO })).body, { error: 'email_not_sent' })
    link.revoked = true
    assertEquals((await ask(db, m, { token, email: TO })).body, { status: 'not_available' })
    assertEquals(m.out.length, 0)
    assertEquals(db.quoteEmailSends.size, 0, 'nothing counted for a refusal before sending')
  },
)

Deno.test(
  'a chosen quote by the estimate token: option, deposit and plan, never a view',
  async () => {
    const db = setup()
    const token = await sent(db)
    const link = db.quoteLinks.get(await sha256Hex(token))!
    const version = db.quoteVersions[0]!
    db.quoteExtras.set(version.id, {
      origin: 'customer_choice',
      option: {
        key: 'middle',
        name: 'Upgraded',
        summary: 'A step up in taps, shower fittings and tiles',
        points: ['Thermostatic shower'],
      },
      deposit: { pct: 10, cents: 100_000 },
      depositMode: 'percent',
      paymentPlan: {
        lines: [
          { key: 'deposit', cents: 100_000 },
          { key: 'halfway', cents: 425_000 },
          { key: 'completion', cents: 475_000 },
        ],
      },
    })
    const estimateToken = 'E'.repeat(43)
    db.estimateTokens.set(await sha256Hex(estimateToken), ESTIMATE)
    const m = mailer()
    const res = await ask(db, m, { estimateToken, email: TO })
    assertEquals(res.body, { status: 'sent', maskedEmail: 'a••••@gmail.example.com' })
    assertEquals(link.views, 0, 'asking for a copy is not a view')
    const text = m.out[0]!.text
    assert(text.includes('Bathroom refit, Upgraded\n€10,000, VAT included'))
    assert(
      text.includes(
        'A 10% deposit of €1,000 is required to get a start date. Pat Sample Plumbing will be in touch to arrange it.',
      ),
    )
    assert(
      text.includes(
        "How you'd pay\n- Deposit to get a start date: €1,000\n- Halfway through the job: €4,250\n- When the job is finished: €4,750",
      ),
    )
    assert(
      text.includes(
        'Upgraded means\n- A step up in taps, shower fittings and tiles\n- Thermostatic shower',
      ),
    )
    assert(text.includes(`See it online: https://e.q3interiors.ie/${estimateToken}`))
  },
)

const copy = (over: Partial<QuoteCopy> = {}): QuoteCopy => ({
  snapshot: {
    schemaVersion: 1,
    business: {
      name: 'Pat Sample Plumbing',
      logoUrl: null,
      initials: 'PS',
      phone: '087 765 4321',
      email: null,
    },
    jobTitle: 'Bathroom refit',
    priceCents: 1_000_000,
    taxLabel: 'VAT included',
    inclusions: ['Strip out'],
    exclusions: [],
    exclusionsNoneSpecified: true,
    note: null,
    validUntil: '2027-01-08',
    quotedOn: '2026-12-09',
    estimateDate: '2026-12-08',
  },
  quoteNumber: 'Q-0001',
  option: null,
  deposit: null,
  paymentPlan: null,
  link: 'https://e.q3interiors.ie/x',
  ...over,
})

Deno.test('deposit wording: percent, materials (never the word), zero, none, cents', () => {
  const pct = quoteCopyEmail(TO, copy({ deposit: { pct: 25, cents: 250_000 } })).text
  assert(pct.includes('A 25% deposit of €2,500 is required to get a start date.'))
  const materials = quoteCopyEmail(TO, copy({ deposit: { pct: null, cents: 120_050 } })).text
  assert(
    materials.includes(
      'A deposit of €1,200.50 is required to get a start date. Pat Sample Plumbing will be in touch to arrange it.',
    ),
  )
  assertFalse(materials.toLowerCase().includes('materials'))
  const zero = quoteCopyEmail(TO, copy({ deposit: { pct: 0, cents: 0 } })).text
  assert(zero.includes('Pat Sample Plumbing will be in touch to agree a start date.'))
  assertFalse(zero.includes('deposit'))
  const none = quoteCopyEmail(TO, copy()).text
  assertFalse(none.includes('deposit'))
  assertFalse(none.includes("How you'd pay"), 'no plan, no plan heading')
  assert(none.includes('Not included\nNone specified'))
})

Deno.test('no business email: no Reply-To, the phone in the body', () => {
  const mail = quoteCopyEmail(TO, copy())
  assertEquals(mail.replyTo, null)
  assert(mail.text.endsWith('Pat Sample Plumbing\n087 765 4321\n'))
  const message = buildMessage(mail, CONFIG)
  assertFalse(/^Reply-To:/im.test(message))
  const replying = buildMessage({ ...mail, replyTo: 'pat@example.com' }, CONFIG)
  assert(replying.includes('Reply-To: <pat@example.com>'))
  const unsafe = buildMessage({ ...mail, replyTo: 'pat@example.com\r\nBcc: x@example.com' }, CONFIG)
  assertFalse(/^(Reply-To|Bcc):/im.test(unsafe), 'an unsafe Reply-To is left out')
})

Deno.test('header safe and escaped: breaks in the name and title never reach a header', () => {
  const s = copy().snapshot
  const mail = quoteCopyEmail(
    TO,
    copy({
      snapshot: {
        ...s,
        business: { ...s.business, name: 'Pat\r\nBcc: x@example.com <b>' },
        jobTitle: 'Bath\nroom & <script>',
        note: 'Line one\nLine <two>',
      },
    }),
  )
  assertEquals(mail.fromName, 'Pat Bcc: x@example.com <b> via Q3')
  assertEquals(mail.subject, 'Your quote from Pat Bcc: x@example.com <b>: Bath room & <script>')
  const message = buildMessage(mail, CONFIG)
  const headers = message.split('\r\n\r\n')[0]!
  assertFalse(/^Bcc:/im.test(headers))
  assertFalse(mail.html.includes('<script>'))
  assert(mail.html.includes('Bath room &amp; &lt;script&gt;'))
  assert(mail.html.includes('Line one\nLine &lt;two&gt;'))
  assertEquals(maskEmail('x@example.com'), 'x••••@example.com')
})

Deno.test('round 21: the deposit taken and start date lines, only when set', () => {
  const both = quoteCopyEmail(
    TO,
    copy({
      deposit: { pct: 10, cents: 100_000 },
      depositTakenOn: '2026-12-09',
      startDate: '2027-01-12',
    }),
  ).text
  assert(
    both.includes(
      'Pat Sample Plumbing will be in touch to arrange it.\n\nPat Sample Plumbing has marked your deposit of €1,000 as received on 9 Dec.\nStart date: Tue 12 Jan 2027.',
    ),
  )
  const neither = quoteCopyEmail(TO, copy({ deposit: { pct: 10, cents: 100_000 } })).text
  assertFalse(neither.includes('as received'))
  assertFalse(neither.includes('Start date'))
  const dateOnly = quoteCopyEmail(TO, copy({ startDate: '2027-01-11' })).text
  assert(dateOnly.includes('Start date: Mon 11 Jan 2027.'))
  const noDeposit = quoteCopyEmail(
    TO,
    copy({ deposit: { pct: 0, cents: 0 }, depositTakenOn: '2026-12-09' }),
  ).text
  assertFalse(noDeposit.includes('as received'), 'never a received line for a zero deposit')
})

const quoteDeps = (db: FakeDb) => ({ db, storage: null, addressSecret: 's', answersEnabled: true })

Deno.test('round 21: public-quote and the email carry the stored dates', async () => {
  const db = setup()
  const token = await sent(db)
  const version = db.quoteVersions[0]!
  db.quoteExtras.set(version.id, {
    origin: 'customer_choice',
    deposit: { pct: 10, cents: 100_000 },
    depositMode: 'percent',
    depositTakenOn: '2026-12-09',
    startDate: '2027-01-12',
  })
  const read = await handlePublicQuote(req(), { token }, quoteDeps(db))
  const body = read.body as { depositTakenOn: unknown; startDate: unknown }
  assertEquals([body.depositTakenOn, body.startDate], ['2026-12-09', '2027-01-12'])
  const plain = setup()
  const t2 = await sent(plain)
  const before = (await handlePublicQuote(req(), { token: t2 }, quoteDeps(plain))).body as {
    depositTakenOn: unknown
    startDate: unknown
  }
  assertEquals([before.depositTakenOn, before.startDate], [null, null])
  const m = mailer()
  await ask(db, m, { token, email: TO })
  assert(m.out[0]!.text.includes('has marked your deposit of €1,000 as received on 9 Dec.'))
  assert(m.out[0]!.text.includes('Start date: Tue 12 Jan 2027.'))
})
