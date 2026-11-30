// POST revoke (trader, signed in): withdraw every live link of one estimate, immediately.
import { error, fail, serveJson } from '../_shared/http.ts'
import { handleRevoke } from '../_shared/revoke.ts'
import { deliverOutbox } from '../_shared/house.ts'
import { afterResponse, bridge, db, traderId } from '../_shared/runtime.ts'

const serve = serveJson('revoke', 4_000, async (body, req) => {
  const owner = await traderId(req)
  if (!owner) return fail('unauthorized', 401)
  return handleRevoke(owner, body, db(), (estimateId) =>
    afterResponse(() => deliverOutbox(db(), bridge(), { estimateId, limit: 10 })),
  )
})

Deno.serve((req) => serve(req).catch(() => error('server_error', 500)))
