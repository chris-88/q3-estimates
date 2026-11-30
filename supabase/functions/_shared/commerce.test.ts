// Checkout and webhook handling with recorded-shape Stripe payloads (no Stripe account exists
// yet, so nothing here has met the real API). Signatures are made with a test secret exactly as
// Stripe documents: HMAC-SHA256 of `${t}.${body}`, hex.
import { assert, assertEquals } from '@std/assert'
import { handleCheckout, handleStripeWebhook, type CommerceConfig } from './commerce.ts'
import { createCheckoutSession, hmacSha256Hex, verifyStripeSignature } from './stripe.ts'
import { FakeDb, OWNER } from './testing/fakes.ts'

const SECRET = 'whsec_test_secret'
const NOW = 1_798_765_432
const on: CommerceConfig = { salesEnabled: true, secretKey: 'sk_test_x', webhookSecret: SECRET }

function event(id: string, type: string, payment_status = 'paid') {
  return JSON.stringify({
    id,
    object: 'event',
    type,
    data: {
      object: {
        id: 'cs_test_a1',
        object: 'checkout.session',
        amount_total: 1000,
        currency: 'eur',
        livemode: false,
        payment_status,
        metadata: { order_id: 'o1' },
      },
    },
  })
}

async function signed(body: string, t = NOW, secret = SECRET) {
  return `t=${t},v1=${await hmacSha256Hex(secret, `${t}.${body}`)},v0=deadbeef`
}

const deps = (db: FakeDb, config: CommerceConfig = on) => ({ db, config, nowSeconds: () => NOW })

Deno.test('checkout is off until sales are enabled and both keys exist, and says so', async () => {
  for (const config of [
    { ...on, salesEnabled: false },
    { ...on, secretKey: null },
    { ...on, webhookSecret: null },
  ]) {
    const db = new FakeDb()
    const res = await handleCheckout(OWNER, {}, { ...deps(db, config) })
    assertEquals(res, { status: 200, body: { status: 'payments_not_configured' } })
    assertEquals(db.orders.length, 0)
    assertEquals(db.salesFlag, false)
  }
  const db = new FakeDb()
  await handleStripeWebhook('{}', null, deps(db))
  assertEquals(db.salesFlag, true)
})

Deno.test('checkout opens a session at the server price, never the client amount', async () => {
  const db = new FakeDb()
  let seen: { priceCents: number; orderId: string } | null = null
  const res = await handleCheckout(
    OWNER,
    { product: 'founding_pack', amount: 1 },
    {
      ...deps(db),
      createSession: (o) => {
        seen = { priceCents: o.priceCents, orderId: o.orderId }
        return Promise.resolve({
          id: 'cs_test_a1',
          url: 'https://checkout.stripe.com/c/pay/cs_test_a1',
          livemode: false,
        })
      },
    },
  )
  assertEquals(res.status, 200)
  assertEquals(
    (res.body as { status: string; url: string }).url,
    'https://checkout.stripe.com/c/pay/cs_test_a1',
  )
  assertEquals(seen, { priceCents: 1000, orderId: db.orders[0]?.id ?? '' })
  assertEquals(db.orders[0]?.session, 'cs_test_a1')
  assertEquals((await handleCheckout(OWNER, { product: 'gold' }, deps(db))).status, 400)
})

Deno.test('checkout is rate limited', async () => {
  const db = new FakeDb()
  for (let i = 0; i < 10; i += 1) db.orders.push({ id: String(i), owner: OWNER })
  assertEquals((await handleCheckout(OWNER, {}, deps(db))).status, 429)
})

Deno.test('the Stripe request is fixed and idempotent per order', async () => {
  let url = ''
  let init: RequestInit | undefined
  const session = await createCheckoutSession({
    secretKey: 'sk_test_x',
    orderId: 'o1',
    ownerId: OWNER,
    priceCents: 1000,
    nowSeconds: NOW,
    fetcher: ((u: string, i?: RequestInit) => {
      url = u
      init = i
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: 'cs_test_a1',
            url: 'https://checkout.stripe.com/x',
            livemode: false,
          }),
        ),
      )
    }) as typeof fetch,
  })
  assertEquals(session.id, 'cs_test_a1')
  assertEquals(url, 'https://api.stripe.com/v1/checkout/sessions')
  const h = new Headers(init?.headers)
  assertEquals(h.get('authorization'), 'Bearer sk_test_x')
  assertEquals(h.get('idempotency-key'), 'checkout-o1')
  const form = new URLSearchParams(String(init?.body))
  assertEquals(form.get('mode'), 'payment')
  assertEquals(form.getAll('allowed_payment_method_types[0]'), ['card'])
  assertEquals(
    [...form.keys()].filter((k) => k.includes('payment_method_types')),
    ['allowed_payment_method_types[0]'],
  )
  assertEquals(form.get('line_items[0][price_data][unit_amount]'), '1000')
  assertEquals(form.get('line_items[0][price_data][currency]'), 'eur')
  assertEquals(form.get('client_reference_id'), 'o1')
  assertEquals(form.get('expires_at'), String(NOW + 3600))
  assert(form.get('success_url')?.startsWith('https://est.q3interiors.ie/#/'))
})

Deno.test('signature: valid, wrong secret, altered body, stale, missing, v0 only', async () => {
  const body = event('evt_1', 'checkout.session.completed')
  assertEquals(await verifyStripeSignature(body, await signed(body), SECRET, NOW), true)
  assertEquals(
    await verifyStripeSignature(body, await signed(body, NOW, 'whsec_other'), SECRET, NOW),
    false,
  )
  assertEquals(await verifyStripeSignature(body + ' ', await signed(body), SECRET, NOW), false)
  assertEquals(await verifyStripeSignature(body, await signed(body, NOW - 301), SECRET, NOW), false)
  assertEquals(await verifyStripeSignature(body, null, SECRET, NOW), false)
  const v0only = (await signed(body)).replace('v1=', 'v0=')
  assertEquals(await verifyStripeSignature(body, v0only, SECRET, NOW), false)
  // Unknown entries and a second (rolled) v1 are accepted.
  const rolled = `secret=whsec_***,t=${NOW},v1=00,v1=${await hmacSha256Hex(SECRET, `${NOW}.${body}`)}`
  assertEquals(await verifyStripeSignature(body, rolled, SECRET, NOW), true)
})

Deno.test('a forged webhook is refused and changes nothing', async () => {
  const db = new FakeDb()
  const body = event('evt_1', 'checkout.session.completed')
  const forged = await handleStripeWebhook(body, await signed(body, NOW, 'whsec_guess'), deps(db))
  assertEquals(forged.status, 400)
  assertEquals(db.credits.length, 0)
  const noSecret = await handleStripeWebhook(
    body,
    await signed(body),
    deps(db, { ...on, webhookSecret: null }),
  )
  assertEquals(noSecret.status, 400)
  assertEquals(db.credits.length, 0)
})

Deno.test('a verified paid session is credited; a replay is a duplicate', async () => {
  const db = new FakeDb()
  const body = event('evt_1', 'checkout.session.completed')
  const first = await handleStripeWebhook(body, await signed(body), deps(db))
  assertEquals(first, { status: 200, body: { received: true, outcome: 'credited' } })
  assertEquals(db.credits[0], {
    eventId: 'evt_1',
    eventType: 'checkout.session.completed',
    sessionId: 'cs_test_a1',
    paymentStatus: 'paid',
    amountTotal: 1000,
    currency: 'eur',
    livemode: false,
  } as unknown as (typeof db.credits)[number])
  const replay = await handleStripeWebhook(body, await signed(body), deps(db))
  assertEquals(replay.body, { received: true, outcome: 'duplicate' })
})

Deno.test(
  'other events are acknowledged and ignored; unpaid status is passed through',
  async () => {
    const db = new FakeDb()
    const other = event('evt_2', 'payment_intent.succeeded')
    assertEquals((await handleStripeWebhook(other, await signed(other), deps(db))).body, {
      received: true,
      outcome: 'ignored',
    })
    const unpaid = event('evt_3', 'checkout.session.completed', 'unpaid')
    await handleStripeWebhook(unpaid, await signed(unpaid), deps(db))
    assertEquals(db.credits[0]?.paymentStatus, 'unpaid')
    const junk = 'not json'
    assertEquals((await handleStripeWebhook(junk, await signed(junk), deps(db))).status, 400)
  },
)
