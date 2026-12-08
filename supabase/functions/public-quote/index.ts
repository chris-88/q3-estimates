// POST public-quote (customer, anon key only; round 14): a quote by its token, or by the
// estimate's own token. The first read of a live quote is its view. See _shared/quote.ts.
import { error, serveJson } from '../_shared/http.ts'
import { handlePublicQuote } from '../_shared/quote.ts'
import { addressSecret, db, quoteAnswersEnabled, storage } from '../_shared/runtime.ts'

const serve = serveJson('public-quote', 2_000, (body, req) =>
  handlePublicQuote(req, body, {
    db: db(),
    storage: storage(),
    addressSecret: addressSecret(),
    answersEnabled: quoteAnswersEnabled(),
  }),
)

Deno.serve((req) => serve(req).catch(() => error('server_error', 500)))
