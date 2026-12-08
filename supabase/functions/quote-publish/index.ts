// POST quote-publish (trader, signed in; round 14): send a quote version for a job and mint its
// link. Free: no hold, no debit. Not for house members. See _shared/quote.ts.
import { error, fail, serveJson } from '../_shared/http.ts'
import { handleQuotePublish } from '../_shared/quote.ts'
import { db, traderId } from '../_shared/runtime.ts'

const serve = serveJson('quote-publish', 32_000, async (body, req) => {
  const owner = await traderId(req)
  if (!owner) return fail('unauthorized', 401)
  return handleQuotePublish(owner, body, { db: db(), now: () => new Date() })
})

Deno.serve((req) => serve(req).catch(() => error('server_error', 500)))
