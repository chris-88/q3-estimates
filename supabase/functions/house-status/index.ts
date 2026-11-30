// POST house-status (signed in): is the caller Q3 staff? Asks the booking system with the email
// GoTrue verified (at most hourly), keeps the answer, and falls back to the last answer for up to
// 24 hours when the booking system cannot be reached. See _shared/house.ts.
import { handleHouseStatus } from '../_shared/house.ts'
import { error, fail, serveJson } from '../_shared/http.ts'
import { bridge, db, trader } from '../_shared/runtime.ts'

const serve = serveJson('house-status', 1_000, async (_body, req) => {
  const user = await trader(req)
  if (!user) return fail('unauthorized', 401)
  return handleHouseStatus(user, { db: db(), bridge: bridge(), now: () => new Date() })
})

Deno.serve((req) => serve(req).catch(() => error('server_error', 500)))
