// POST public-estimate (customer, anon key only): the landing before "View estimate". Returns the
// sender's name and logo, or not_available; never the scope or the price. See _shared/public.ts.
import { error, serveJson } from '../_shared/http.ts'
import { handlePublicEstimate } from '../_shared/public.ts'
import { addressSecret, db, storage } from '../_shared/runtime.ts'

const serve = serveJson('public-estimate', 2_000, (body, req) =>
  handlePublicEstimate(req, body, { db: db(), storage: storage(), addressSecret: addressSecret() }),
)

Deno.serve((req) => serve(req).catch(() => error('server_error', 500)))
