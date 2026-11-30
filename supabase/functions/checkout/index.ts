// POST checkout (trader, signed in): a Stripe Checkout Session for the founding pack at a fixed
// server-side price, or payments_not_configured while sales are off. See _shared/commerce.ts.
import { handleCheckout } from '../_shared/commerce.ts'
import { error, fail, serveJson } from '../_shared/http.ts'
import { commerceConfig, db, traderId } from '../_shared/runtime.ts'

const serve = serveJson('checkout', 2_000, async (body, req) => {
  const owner = await traderId(req)
  if (!owner) return fail('unauthorized', 401)
  return handleCheckout(owner, body, {
    db: db(),
    config: commerceConfig(),
    nowSeconds: () => Math.floor(Date.now() / 1000),
  })
})

Deno.serve((req) => serve(req).catch(() => error('server_error', 500)))
