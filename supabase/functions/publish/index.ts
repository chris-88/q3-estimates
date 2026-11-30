// POST publish (trader, signed in): validate, price on the server, snapshot, mint the link.
// See _shared/publish.ts.
import { error, fail, serveJson } from '../_shared/http.ts'
import { handlePublish } from '../_shared/publish.ts'
import { db, traderId } from '../_shared/runtime.ts'

const serve = serveJson('publish', 16_000, async (body, req) => {
  const owner = await traderId(req)
  if (!owner) return fail('unauthorized', 401)
  return handlePublish(owner, body, {
    db: db(),
    now: () => new Date(),
    // Round 2 replaces this with the credit reservation.
    reserveCredits: () => Promise.resolve(true),
  })
})

Deno.serve((req) => serve(req).catch(() => error('server_error', 500)))
