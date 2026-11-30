// POST stripe-webhook (Stripe only): verifies the Stripe-Signature on the raw body, then credits
// a paid Checkout Session once (purchase, and the bonus once per account). Anything unsigned or
// mis-signed is refused before it is parsed. Logs carry outcomes only, never payloads.
// Needs the functions router to let this name through without a Supabase JWT (infra).
import { handleStripeWebhook } from '../_shared/commerce.ts'
import { error, json, readText } from '../_shared/http.ts'
import { commerceConfig, db } from '../_shared/runtime.ts'

Deno.serve(async (req) => {
  try {
    if (req.method !== 'POST') return error('method_not_allowed', 405, { Allow: 'POST' })
    const raw = await readText(req, 256_000)
    if (raw === null) return error('too_large', 413)
    const result = await handleStripeWebhook(raw, req.headers.get('stripe-signature'), {
      db: db(),
      config: commerceConfig(),
      nowSeconds: () => Math.floor(Date.now() / 1000),
    })
    if (result.status !== 200) console.error('stripe-webhook refused:', result.status)
    return json(result.body, result.status)
  } catch (e) {
    console.error('stripe-webhook failed:', e instanceof Error ? e.message : 'unknown error')
    return error('server_error', 500)
  }
})
