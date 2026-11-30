// POST cleanup: called every 5 minutes by pg_cron over pg_net from inside the stack
// (private.request_cleanup). Deletes audio that is due: failed operations past 24 hours and
// uploads never processed. Refuses anything that came through the public gateway (which adds
// forwarding headers) or lacks the cron secret, so it is not reachable from the internet.
import { error, fail, ok, serveJson } from '../_shared/http.ts'
import { sweepAudio } from '../_shared/process.ts'
import { cronAuthorised } from '../_shared/cron.ts'
import { deliverOutbox } from '../_shared/house.ts'
import { reportSales } from '../_shared/commerce.ts'
import { bridge, commerceConfig, db, storage } from '../_shared/runtime.ts'

const serve = serveJson('cleanup', 1_000, async (_body, req) => {
  const d = db()
  if (!(await cronAuthorised(req, () => d.cronSecret()))) return fail('not_found', 404)
  await reportSales(d, commerceConfig())
  // Events back to the staff console (retries with back-off), then audio that is due.
  const outbox = await deliverOutbox(d, bridge(), { limit: 100 })
  const s = storage()
  const deleted = s ? await sweepAudio(d, s, 200).catch(() => 0) : 0
  return ok({ status: 'ok', audioDeleted: deleted, bridge: outbox })
})

Deno.serve((req) => serve(req).catch(() => error('server_error', 500)))
