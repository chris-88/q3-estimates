// POST public-quote-email (customer, anon key only; round 20): "Email me a copy" of a quote. The
// address is used for the one send and never stored or logged. See _shared/quote-email.ts.
import { error, serveJson } from '../_shared/http.ts'
import { handlePublicQuoteEmail } from '../_shared/quote-email.ts'
import { addressSecret, db, mailer } from '../_shared/runtime.ts'

const serve = serveJson('public-quote-email', 2_000, (body, req) =>
  handlePublicQuoteEmail(req, body, { db: db(), mailer: mailer(), addressSecret: addressSecret() }),
)

Deno.serve((req) => serve(req).catch(() => error('server_error', 500)))
