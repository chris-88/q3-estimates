import { assert, assertEquals, assertRejects } from '@std/assert'
import { createBridge } from './bridge.ts'
import { randomToken, sha256Hex } from './crypto.ts'
import { deliverOutbox } from './house.ts'
import { notifyAnswer } from './notify.ts'
import { handlePublicEstimate, handlePublicRespond, handlePublicView } from './public.ts'
import { COPY, responseEmail } from './response-email.ts'
import {
  buildMessage,
  encodeWord,
  maskReply,
  sendMail,
  SmtpError,
  type Conn,
  type Mail,
  type Mailer,
} from './smtp.ts'
import { ESTIMATE, FakeDb, OWNER } from './testing/fakes.ts'

const SNAPSHOT = {
  schemaVersion: 1,
  business: {
    name: 'Doyle Plumbing',
    logoUrl: null,
    initials: 'DP',
    phone: null,
    email: 'office@example.com',
  },
  jobTitle: 'Bathroom refit',
  inclusions: ['Strip out'],
  exclusions: [],
  exclusionsNoneSpecified: true,
  assumptions: [],
  customerSupplied: [],
  range: { lowerCents: 360_000, upperCents: 440_000 },
  taxLabel: 'No VAT',
  estimateDate: '2026-12-08',
  notice: 'This is an estimate, not a quote.',
}

async function setup(viewed = true) {
  const db = new FakeDb()
  const token = randomToken()
  const tokenHash = await sha256Hex(token)
  db.links.set(tokenHash, {
    owner: OWNER,
    estimateId: ESTIMATE,
    publishKey: crypto.randomUUID(),
    tokenHash,
    formulaVersion: 'margin-v1',
    priceInput: {},
    quote: {},
    lowerCents: 360_000,
    centralCents: 400_000,
    upperCents: 440_000,
    snapshot: SNAPSHOT,
    logoPath: null,
    channel: 'whatsapp',
    revoked: false,
    views: viewed ? 1 : 0,
  })
  const answered: { responseId: string; estimateId: string }[] = []
  const deps = {
    db,
    storage: null,
    addressSecret: 's',
    afterAnswer: (a: (typeof answered)[0]) => void answered.push(a),
  }
  return { db, token, tokenHash, deps, answered }
}

const req = () => new Request('http://functions:9000/public-estimate-respond', { method: 'POST' })

Deno.test(
  'an answer is stored once; the same answer again returns it; another is a conflict',
  async () => {
    const { token, deps, answered } = await setup()
    const first = await handlePublicRespond(
      req(),
      { token, answer: 'wants_quote', message: ' Evenings\r\nbest ' },
      deps,
    )
    assertEquals(first.status, 200)
    assertEquals(first.body, {
      status: 'answered',
      response: {
        answer: 'wants_quote',
        message: 'Evenings\nbest',
        answeredAt: '2026-12-08T12:00:00.000Z',
      },
    })
    assertEquals(answered.length, 1)
    const again = await handlePublicRespond(
      req(),
      { token, answer: 'wants_quote', message: 'other' },
      deps,
    )
    assertEquals(again, first)
    assertEquals(answered.length, 1, 'no second email or bridge event')
    const other = await handlePublicRespond(req(), { token, answer: 'declined' }, deps)
    assertEquals(other.status, 409)
    assertEquals(other.body, {
      error: 'conflict',
      response: {
        answer: 'wants_quote',
        message: 'Evenings\nbest',
        answeredAt: '2026-12-08T12:00:00.000Z',
      },
    })
  },
)

Deno.test(
  'not before the view; unknown, withdrawn and expired links are not available',
  async () => {
    const unviewed = await setup(false)
    assertEquals(
      await handlePublicRespond(
        req(),
        { token: unviewed.token, answer: 'declined' },
        unviewed.deps,
      ),
      {
        status: 409,
        body: { error: 'not_viewed' },
      },
    )
    const { token, tokenHash, db, deps } = await setup()
    const notAvailable = { status: 200, body: { status: 'not_available' } }
    assertEquals(
      await handlePublicRespond(req(), { token: randomToken(), answer: 'declined' }, deps),
      notAvailable,
    )
    assertEquals(
      await handlePublicRespond(req(), { token: 'short', answer: 'declined' }, deps),
      notAvailable,
    )
    db.expired.add(tokenHash)
    assertEquals(
      await handlePublicRespond(req(), { token, answer: 'declined' }, deps),
      notAvailable,
    )
    db.expired.clear()
    db.links.get(tokenHash)!.revoked = true
    assertEquals(
      await handlePublicRespond(req(), { token, answer: 'declined' }, deps),
      notAvailable,
    )
  },
)

Deno.test(
  'the message is cleaned and must fit in 500 characters; the answer must be known',
  async () => {
    const { token, db, deps } = await setup()
    const long = await handlePublicRespond(
      req(),
      { token, answer: 'declined', message: 'x'.repeat(501) },
      deps,
    )
    assertEquals(long, { status: 400, body: { reason: 'message_too_long', error: 'bad_request' } })
    const unknown = await handlePublicRespond(req(), { token, answer: 'accepted' }, deps)
    assertEquals(unknown.status, 400)
    assertEquals(db.respondCalls, 0, 'nothing reached the database')
    const blank = await handlePublicRespond(
      req(),
      { token, answer: 'declined', message: ' \u0007‮ ' },
      deps,
    )
    assertEquals((blank.body as { response: { message: unknown } }).response.message, null)
  },
)

Deno.test('rate limited like the view', async () => {
  const { token, db, deps } = await setup()
  db.rateAllowed = false
  assertEquals(await handlePublicRespond(req(), { token, answer: 'declined' }, deps), {
    status: 429,
    body: { error: 'rate_limited' },
  })
})

Deno.test('the landing and the view carry the stored answer', async () => {
  const { token, deps } = await setup()
  const before = await handlePublicView(req(), { token }, deps)
  assertEquals((before.body as { response: unknown }).response, null)
  await handlePublicRespond(req(), { token, answer: 'declined', message: 'Gone elsewhere' }, deps)
  const landing = await handlePublicEstimate(req(), { token }, deps)
  assertEquals((landing.body as { response: unknown }).response, {
    answer: 'declined',
    message: 'Gone elsewhere',
    answeredAt: '2026-12-08T12:00:00.000Z',
  })
  const view = await handlePublicView(req(), { token }, deps)
  assertEquals((view.body as { response: { answer: string } }).response.answer, 'declined')
})

function fakeMailer(fail = false) {
  const sent: Mail[] = []
  const mailer: Mailer = {
    send(mail) {
      if (fail) return Promise.reject(new Error('down'))
      sent.push(mail)
      return Promise.resolve()
    },
  }
  return { mailer, sent }
}

Deno.test(
  'the email goes once per answer; a failure is swallowed; house and no email send none',
  async () => {
    const { token, db, deps, answered } = await setup()
    await handlePublicRespond(
      req(),
      { token, answer: 'wants_quote', message: '<b>Call</b> after 6' },
      deps,
    )
    const id = answered[0]!.responseId
    const { mailer, sent } = fakeMailer()
    assertEquals(await notifyAnswer(db, mailer, id), 'sent')
    assertEquals(await notifyAnswer(db, mailer, id), 'not_sent')
    assertEquals(sent.length, 1)
    const mail = sent[0]!
    assertEquals(mail.to, 'office@example.com')
    assertEquals(mail.subject, 'Aoife Byrne would like a quote: Bathroom refit')
    assert(mail.text.includes('<b>Call</b> after 6'), 'plain text keeps the words')
    assert(mail.html.includes('&lt;b&gt;Call&lt;/b&gt; after 6'), 'html escapes the message')
    assert(mail.text.includes(`https://est.q3interiors.ie/#/estimates/${ESTIMATE}`))
    assert(!mail.text.includes(token) && !mail.html.includes(token), 'never the token')

    const failing = await setup()
    await handlePublicRespond(req(), { token: failing.token, answer: 'declined' }, failing.deps)
    assertEquals(
      await notifyAnswer(failing.db, fakeMailer(true).mailer, failing.answered[0]!.responseId),
      'failed',
    )
    assertEquals(
      await notifyAnswer(failing.db, fakeMailer().mailer, failing.answered[0]!.responseId),
      'not_sent',
    )

    const house = await setup()
    house.db.emailBusiness = { to: 'x@example.com', name: 'Q3', house: true }
    await handlePublicRespond(req(), { token: house.token, answer: 'declined' }, house.deps)
    assertEquals(
      await notifyAnswer(house.db, fakeMailer().mailer, house.answered[0]!.responseId),
      'not_sent',
    )
    assertEquals(
      await notifyAnswer(house.db, null, house.answered[0]!.responseId),
      'not_configured',
    )
  },
)

Deno.test('the email copy: declined, no name, no message', () => {
  const mail = responseEmail({
    to: 'office@example.com',
    businessName: 'Doyle Plumbing',
    customerName: null,
    jobTitle: null,
    estimateId: ESTIMATE,
    answer: 'declined',
    message: null,
  })
  assertEquals(mail.subject, `${COPY.someone} does not want to go ahead: ${COPY.untitled}`)
  assert(mail.text.includes(COPY.noMessage))
  const other = responseEmail({
    ...{
      to: 'a@example.com',
      businessName: '',
      customerName: 'A',
      jobTitle: 'J',
      estimateId: 'e',
      message: null,
    },
    answer: 'maybe_later',
  })
  assertEquals(other.subject, 'A answered your estimate: J')
})

Deno.test('the bridge carries the answer as an `answered` estimate_event', async () => {
  const db = new FakeDb()
  db.outbox.push({
    id: 7,
    estimateId: ESTIMATE,
    versionId: 'v1',
    kind: 'answered',
    payload: {
      enquiryId: 'e1000000-0000-4000-8000-000000000001',
      staffEmail: 'staff@example.com',
      kind: 'answered',
      estimateId: ESTIMATE,
      version: 1,
      rangeLowCents: 360_000,
      rangeHighCents: 440_000,
      vatLabel: 'VAT included',
      at: '2026-12-08T11:00:00Z',
      answer: 'wants_quote',
      message: 'Evenings',
      answeredAt: '2026-12-08T12:00:00Z',
    },
    delivered: false,
    attempts: 0,
  })
  const posted: Record<string, unknown>[] = []
  let status = 400
  const fetcher = (_url: string | URL | Request, init?: RequestInit) => {
    posted.push(JSON.parse(String(init?.body)))
    return Promise.resolve(
      new Response(JSON.stringify(status === 200 ? { ok: true } : { error: 'bad_request' }), {
        status,
      }),
    )
  }
  const bridge = createBridge(
    { url: 'https://bridge.example.com', anonKey: 'k', secret: 's' },
    fetcher as typeof fetch,
  )
  // The booking side does not know `answered` yet: a 400 is retried later, never given up.
  await deliverOutbox(db, bridge)
  assertEquals(db.outbox[0]?.delivered, false)
  assertEquals(db.outbox[0]?.error, 'status_400')
  assert(!(db.outbox[0] as { gaveUp?: boolean }).gaveUp)
  status = 200
  await deliverOutbox(db, bridge)
  assertEquals(db.outbox[0]?.delivered, true)
  assertEquals(posted[1], {
    action: 'estimate_event',
    enquiry_id: 'e1000000-0000-4000-8000-000000000001',
    staff_email: 'staff@example.com',
    kind: 'answered',
    estimate_id: ESTIMATE,
    version: 1,
    vat_label: 'VAT included',
    answer: 'wants_quote',
    message: 'Evenings',
    at: '2026-12-08T12:00:00Z',
  })
})

// A scripted SMTP server: answers each command in turn and records what the client wrote.
function fakeSmtp(script: string[]) {
  const written: string[] = []
  const pending = [...script]
  let out = new TextEncoder().encode(pending.shift() ?? '')
  const conn: Conn = {
    read(p) {
      if (out.length === 0) {
        const next = pending.shift()
        if (next === undefined) return Promise.resolve(null)
        out = new TextEncoder().encode(next)
      }
      const n = Math.min(p.length, out.length)
      p.set(out.subarray(0, n))
      out = out.subarray(n)
      return Promise.resolve(n)
    },
    write(p) {
      written.push(new TextDecoder().decode(p))
      return Promise.resolve(p.length)
    },
    close() {},
  }
  let upgraded = false
  const transport = {
    open: () => Promise.resolve(conn),
    startTls: (c: Conn) => {
      upgraded = true
      return Promise.resolve(c)
    },
  }
  return { transport, written, upgraded: () => upgraded }
}

const config = {
  host: 'smtp.example.com',
  port: 587,
  user: 'u',
  pass: 'p',
  from: 'noreply@example.com',
  fromName: 'Q3 Estimates',
}
const mail = {
  to: 'office@example.com',
  subject: 'Aoife would like a quote: Hall',
  text: '.leading dot\nline',
  html: '<p>x</p>',
}

Deno.test('smtp: STARTTLS, AUTH PLAIN, one message, QUIT', async () => {
  const s = fakeSmtp([
    '220 ready\r\n',
    '250-smtp.example.com\r\n250-STARTTLS\r\n250 AUTH PLAIN\r\n',
    '220 go ahead\r\n',
    '250-smtp.example.com\r\n250 AUTH PLAIN\r\n',
    '235 ok\r\n',
    '250 ok\r\n',
    '250 ok\r\n',
    '354 send\r\n',
    '250 queued\r\n',
  ])
  await sendMail(config, mail, s.transport)
  assert(s.upgraded())
  const commands = s.written.map((w) => w.split('\r\n')[0])
  assertEquals(commands.slice(0, 4), [
    'EHLO q3-estimates',
    'STARTTLS',
    'EHLO q3-estimates',
    `AUTH PLAIN ${btoa('\u0000u\u0000p')}`,
  ])
  assertEquals(commands.slice(4, 7), [
    'MAIL FROM:<noreply@example.com>',
    'RCPT TO:<office@example.com>',
    'DATA',
  ])
  assert(s.written[7]!.endsWith('\r\n.\r\n'))
  assertEquals(s.written[8], 'QUIT\r\n')
})

Deno.test(
  'smtp: no password without TLS; a refused recipient fails; bad addresses never sent',
  async () => {
    const plain = fakeSmtp(['220 ready\r\n', '250 smtp.example.com\r\n'])
    await assertRejects(() => sendMail(config, mail, plain.transport), Error, 'smtp_no_tls')
    assert(!plain.written.some((w) => w.startsWith('AUTH')))
    const refused = fakeSmtp(['220 ready\r\n', '250 x\r\n', '250 ok\r\n', '550 no such user\r\n'])
    await assertRejects(
      () => sendMail({ ...config, user: null }, mail, refused.transport),
      Error,
      'smtp_rcpt_550',
    )
    await assertRejects(
      () => sendMail(config, { ...mail, to: 'a@b.ie\r\nRCPT TO:<x@y.ie>' }),
      Error,
      'smtp_bad_address',
    )
  },
)

Deno.test('the message: encoded headers, both parts, no header injection', () => {
  const text = buildMessage(
    { ...mail, subject: 'Áine\r\nBcc: x@y.ie' },
    config,
    new Date('2026-12-08T12:00:00Z'),
  )
  assert(text.includes(`Subject: ${encodeWord('Áine Bcc: x@y.ie')}`))
  assert(!/^Bcc:/m.test(text))
  assert(text.includes('Content-Type: text/plain; charset=utf-8'))
  assert(text.includes('Content-Type: text/html; charset=utf-8'))
  assert(text.includes('Date: Tue, 08 Dec 2026 12:00:00 +0000'))
})

Deno.test(
  'a refusal is kept masked: addresses to their domain, settings hidden, 200 at most',
  () => {
    const settings = ['smtp.relay.example.net', 'relay-user', 'p4ssw0rd!', 'noreply@q3.example.com']
    const masked = maskReply(
      [
        '550-5.7.1 <office@example.com>: Recipient address rejected by smtp.relay.example.net',
        '550 5.7.1 sender noreply@q3.example.com user relay-user pass p4ssw0rd!\u0007 see https://x.example.org',
      ],
      settings,
    )
    assertEquals(
      masked,
      '550-5.7.1 <…@example.com>: Recipient address rejected by [setting] 550 5.7.1 sender [setting] user [setting] pass [setting] see https://x.example.org',
    )
    for (const v of [...settings, 'office@']) assert(!masked.includes(v), v)
    assertEquals([...maskReply(['550 ' + 'é'.repeat(400)], [])].length, 200)
  },
)

Deno.test(
  'a 550 after DATA carries the masked reply, and notifyAnswer stores and logs it',
  async () => {
    const s = fakeSmtp([
      '220 ready\r\n',
      '250-smtp.example.com\r\n250-STARTTLS\r\n250 AUTH PLAIN\r\n',
      '220 go ahead\r\n',
      '250-smtp.example.com\r\n250 AUTH PLAIN\r\n',
      '235 ok\r\n',
      '250 ok\r\n',
      '250 ok\r\n',
      '354 send\r\n',
      '550 5.1.1 <office@example.com> mailbox unavailable at smtp.example.com\r\n',
    ])
    const err = await assertRejects(() => sendMail(config, mail, s.transport), SmtpError)
    assertEquals(err.code, 'smtp_data_550')
    assertEquals(err.reason, '550 5.1.1 <…@example.com> mailbox unavailable at [setting]')

    const { token, db, deps, answered } = await setup()
    await handlePublicRespond(req(), { token, answer: 'declined' }, deps)
    const id = answered[0]!.responseId
    const refusing: Mailer = { send: () => Promise.reject(err) }
    assertEquals(await notifyAnswer(db, refusing, id), 'failed')
    assertEquals(
      db.emailErrors.get(id),
      'smtp_data_550: 550 5.1.1 <…@example.com> mailbox unavailable at [setting]',
    )
    assert(!db.emailErrors.get(id)!.includes(token))
  },
)

Deno.test(
  '13d: a dead link with an answer says so with the contact; unanswered and unknown read as before',
  async () => {
    const { token, tokenHash, db, deps } = await setup()
    const garbage = (await handlePublicEstimate(req(), { token: 'not-a-token' }, deps)).body
    const unknown = (await handlePublicEstimate(req(), { token: randomToken() }, deps)).body
    db.links.get(tokenHash)!.revoked = true
    const unanswered = (await handlePublicEstimate(req(), { token }, deps)).body
    assertEquals(JSON.stringify(unanswered), JSON.stringify({ status: 'not_available' }))
    assertEquals(JSON.stringify(unknown), JSON.stringify(unanswered))
    assertEquals(JSON.stringify(garbage), JSON.stringify(unanswered))
    const answered = {
      answer: 'wants_quote',
      answeredAt: '2026-12-08T12:00:00.000Z',
      business: { name: 'Doyle Plumbing', phone: '01 555 0100', email: 'office@example.com' },
    }
    db.deadAnswers.set(tokenHash, answered)
    assertEquals((await handlePublicEstimate(req(), { token }, deps)).body, {
      status: 'not_available',
      answered,
    })
    // The view never adds it: a dead link is not available there, as before.
    assertEquals((await handlePublicView(req(), { token }, deps)).body, { status: 'not_available' })
  },
)

Deno.test('13d: the view carries an earlier version answer only when there is one', async () => {
  const { token, db, deps } = await setup()
  const plain = (await handlePublicView(req(), { token }, deps)).body as Record<string, unknown>
  assert(!('earlierResponse' in plain))
  db.earlier.set(ESTIMATE, { answer: 'declined', answeredAt: '2026-12-07T09:00:00.000Z' })
  const view = (await handlePublicView(req(), { token }, deps)).body as Record<string, unknown>
  assertEquals(view.earlierResponse, { answer: 'declined', answeredAt: '2026-12-07T09:00:00.000Z' })
  const landing = (await handlePublicEstimate(req(), { token }, deps)).body as Record<
    string,
    unknown
  >
  assert(!('earlierResponse' in landing), 'not on the landing')
})

Deno.test(
  'round 17: every view hands the link to the push hook (the claim keeps only a first view)',
  async () => {
    const { token, deps } = await setup()
    const seen: string[] = []
    await handlePublicView(
      req(),
      { token },
      { ...deps, afterAnyView: (id: string) => void seen.push(id) },
    )
    assertEquals(seen, [ESTIMATE])
    await handlePublicView(
      req(),
      { token: randomToken() },
      { ...deps, afterAnyView: (id: string) => void seen.push(id) },
    )
    assertEquals(seen.length, 1, 'nothing for an unknown link')
  },
)
