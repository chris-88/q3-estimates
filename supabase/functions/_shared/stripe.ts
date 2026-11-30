// Stripe over plain HTTPS (no SDK): Checkout Session creation and webhook signature checks, as
// documented at docs.stripe.com/api/checkout/sessions/create and docs.stripe.com/webhooks
// ("Verify webhook signatures manually"), read 2026-11-30.
import { APP_ORIGIN } from './http.ts'
import { sameText } from './cron.ts'

export const STRIPE_API = 'https://api.stripe.com/v1'
/** Stripe's own libraries default to five minutes. */
export const SIGNATURE_TOLERANCE_SECONDS = 300

const hex = (buffer: ArrayBuffer) =>
  Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('')

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message)))
}

/**
 * Checks a `Stripe-Signature` header against the raw body: the `t` timestamp and every `v1`
 * signature are taken (other entries, including `v0` and debug metadata, are ignored); the
 * expected value is HMAC-SHA256 of `${t}.${rawBody}` with the endpoint secret, compared in
 * constant time; the timestamp must be within the tolerance.
 */
export async function verifyStripeSignature(
  rawBody: string,
  header: string | null,
  secret: string,
  nowSeconds: number,
): Promise<boolean> {
  if (!header) return false
  let timestamp: string | null = null
  const signatures: string[] = []
  for (const part of header.split(',')) {
    const at = part.indexOf('=')
    if (at < 0) continue
    const key = part.slice(0, at).trim()
    const value = part.slice(at + 1).trim()
    if (key === 't') timestamp = value
    else if (key === 'v1') signatures.push(value)
  }
  if (!timestamp || !/^\d+$/.test(timestamp) || signatures.length === 0) return false
  if (Math.abs(nowSeconds - Number(timestamp)) > SIGNATURE_TOLERANCE_SECONDS) return false
  const expected = await hmacSha256Hex(secret, `${timestamp}.${rawBody}`)
  return signatures.some((s) => sameText(s, expected))
}

export type CheckoutSession = { id: string; url: string; livemode: boolean }

/**
 * A hosted Checkout Session for one order. Price, currency and wording are fixed here; the
 * order id is the idempotency key, so a retry cannot open two sessions for one order.
 */
export async function createCheckoutSession(opts: {
  secretKey: string
  orderId: string
  ownerId: string
  priceCents: number
  fetcher?: typeof fetch
  nowSeconds: number
}): Promise<CheckoutSession> {
  const form = new URLSearchParams({
    mode: 'payment',
    // Cards only (Apple Pay and Google Pay are card wallets and stay offered): no Klarna, Revolut
    // Pay, MB WAY or bank methods on a EUR 10 top-up. `allowed_payment_method_types` is the
    // current parameter (a filter on what the account has enabled).
    'allowed_payment_method_types[0]': 'card',
    'line_items[0][quantity]': '1',
    'line_items[0][price_data][currency]': 'eur',
    'line_items[0][price_data][unit_amount]': String(opts.priceCents),
    'line_items[0][price_data][product_data][name]': 'Q3 Estimates founding pack',
    'line_items[0][price_data][product_data][description]':
      '€10 of usage credit. Your first purchase adds a €10 bonus.',
    success_url: `${APP_ORIGIN}/#/credits?checkout=success`,
    cancel_url: `${APP_ORIGIN}/#/credits?checkout=cancelled`,
    client_reference_id: opts.orderId,
    'metadata[order_id]': opts.orderId,
    'metadata[owner_id]': opts.ownerId,
    'payment_intent_data[metadata][order_id]': opts.orderId,
    // Stripe's minimum is 30 minutes; an hour is enough to pay.
    expires_at: String(opts.nowSeconds + 3600),
  })
  const res = await (opts.fetcher ?? fetch)(`${STRIPE_API}/checkout/sessions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${opts.secretKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Idempotency-Key': `checkout-${opts.orderId}`,
    },
    body: form,
    signal: AbortSignal.timeout(20_000),
  })
  if (!res.ok) {
    await res.body?.cancel()
    throw new Error(`stripe checkout ${res.status}`)
  }
  const body = (await res.json()) as { id?: string; url?: string; livemode?: boolean }
  if (!body.id || !body.url) throw new Error('stripe checkout: no session')
  return { id: body.id, url: body.url, livemode: body.livemode === true }
}
