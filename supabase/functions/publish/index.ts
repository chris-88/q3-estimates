// POST publish (trader, signed in): validate, price on the server, snapshot, mint the link.
// See _shared/publish.ts.
import { error, fail, serveJson } from '../_shared/http.ts'
import { handlePublish } from '../_shared/publish.ts'
import { deliverOutbox } from '../_shared/house.ts'
import { afterResponse, bridge, db, traderId } from '../_shared/runtime.ts'

const serve = serveJson('publish', 16_000, async (body, req) => {
  const owner = await traderId(req)
  if (!owner) return fail('unauthorized', 401)
  return handlePublish(owner, body, {
    db: db(),
    now: () => new Date(),
    // The console hears about it now if the bridge is up, else on the next 5-minute tick.
    afterEnquiryPublish: (estimateId) =>
      afterResponse(() => deliverOutbox(db(), bridge(), { estimateId, limit: 10 })),
  })
})

Deno.serve((req) => serve(req).catch(() => error('server_error', 500)))
