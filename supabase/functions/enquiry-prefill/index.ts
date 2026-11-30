// POST enquiry-prefill (house members only): the customer's details for a staff console enquiry,
// fetched from the booking system and returned, never stored. See _shared/house.ts.
import { handleEnquiryPrefill } from '../_shared/house.ts'
import { error, fail, serveJson } from '../_shared/http.ts'
import { bridge, db, trader } from '../_shared/runtime.ts'

const serve = serveJson('enquiry-prefill', 1_000, async (body, req) => {
  const user = await trader(req)
  if (!user) return fail('unauthorized', 401)
  return handleEnquiryPrefill(user, body, { db: db(), bridge: bridge() })
})

Deno.serve((req) => serve(req).catch(() => error('server_error', 500)))
