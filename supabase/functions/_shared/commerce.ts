// POST /checkout (trader) and POST /stripe-webhook (Stripe). Sales stay off unless
// Q3E_SALES_ENABLED=true and the Stripe keys are set; until then checkout answers
// payments_not_configured and the webhook refuses everything.
import { CheckoutRequestSchema } from '../_lib/estimate/index.ts'
import { fail, ok, type HandlerResult } from './http.ts'
import { createCheckoutSession, verifyStripeSignature, type CheckoutSession } from './stripe.ts'
import type { Db } from './types.ts'

export type CommerceConfig = {
  salesEnabled: boolean
  secretKey: string | null
  webhookSecret: string | null
}

/** Top-ups are open only with both Stripe secrets and the switch on. */
export const salesOpen = (c: CommerceConfig): boolean =>
  c.salesEnabled && !!c.secretKey && !!c.webhookSecret

/** Tell the database (for credit_summary.salesEnabled); never fails the caller. */
export const reportSales = (db: Db, c: CommerceConfig): Promise<void> =>
  db.setSalesFlag(salesOpen(c)).catch(() => undefined)

export type CheckoutDeps = {
  db: Db
  config: CommerceConfig
  nowSeconds: () => number
  createSession?: typeof createCheckoutSession
}

export async function handleCheckout(
  owner: string,
  body: unknown,
  deps: CheckoutDeps,
): Promise<HandlerResult> {
  const parsed = CheckoutRequestSchema.safeParse(body ?? {})
  if (!parsed.success) return fail('bad_request', 400)
  const { config } = deps
  await reportSales(deps.db, config)
  // Without the webhook secret a payment could never be credited, so sales stay closed.
  if (!salesOpen(config) || !config.secretKey) return ok({ status: 'payments_not_configured' })

  const order = await deps.db.createOrder(owner)
  if (order.outcome === 'rate_limited') return fail('rate_limited', 429)

  let session: CheckoutSession
  try {
    session = await (deps.createSession ?? createCheckoutSession)({
      secretKey: config.secretKey,
      orderId: order.orderId,
      ownerId: owner,
      priceCents: order.priceCents,
      nowSeconds: deps.nowSeconds(),
    })
  } catch (e) {
    console.error('checkout: stripe failed:', e instanceof Error ? e.message : 'unknown')
    return fail('server_error', 500)
  }
  await deps.db.attachCheckoutSession(order.orderId, session.id, session.livemode)
  return ok({ status: 'checkout_created', orderId: order.orderId, url: session.url })
}

/** The fields of a Checkout Session event the ledger needs; everything else is ignored. */
type StripeEvent = {
  id?: unknown
  type?: unknown
  data?: {
    object?: {
      object?: unknown
      id?: unknown
      payment_status?: unknown
      amount_total?: unknown
      currency?: unknown
      livemode?: unknown
    }
  }
}

export const HANDLED_EVENTS = [
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
  'checkout.session.expired',
]

/**
 * A raw webhook delivery. The signature is checked on the exact bytes before anything is
 * parsed; a bad or missing signature, or no configured secret, is a 400 and changes nothing.
 * Verified events are answered 200 whatever their outcome, so Stripe stops retrying; a database
 * failure is a 500, so Stripe retries (the event id makes the retry safe).
 */
export async function handleStripeWebhook(
  rawBody: string,
  signature: string | null,
  deps: { db: Db; config: CommerceConfig; nowSeconds: () => number },
): Promise<HandlerResult> {
  await reportSales(deps.db, deps.config)
  const secret = deps.config.webhookSecret
  if (!secret) return fail('payments_not_configured', 400)
  if (!(await verifyStripeSignature(rawBody, signature, secret, deps.nowSeconds()))) {
    return fail('unauthorized', 400)
  }
  let event: StripeEvent
  try {
    event = JSON.parse(rawBody) as StripeEvent
  } catch {
    return fail('bad_request', 400)
  }
  const object = event.data?.object
  if (
    typeof event.id !== 'string' ||
    typeof event.type !== 'string' ||
    !HANDLED_EVENTS.includes(event.type) ||
    object?.object !== 'checkout.session' ||
    typeof object.id !== 'string'
  ) {
    return ok({ received: true, outcome: 'ignored' })
  }
  const result = await deps.db.creditCheckout({
    eventId: event.id,
    eventType: event.type,
    sessionId: object.id,
    paymentStatus: typeof object.payment_status === 'string' ? object.payment_status : '',
    amountTotal: typeof object.amount_total === 'number' ? object.amount_total : null,
    currency: typeof object.currency === 'string' ? object.currency : '',
    livemode: object.livemode === true,
  })
  return ok({ received: true, outcome: result })
}
