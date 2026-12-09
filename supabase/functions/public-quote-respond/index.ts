// POST public-quote-respond (customer, anon key only; round 14): accept the quote or say no, one
// final answer per quote link. After a new answer, the tradesman's email (once). See
// _shared/quote.ts.
import { error, serveJson } from '../_shared/http.ts'
import { notifyQuoteAnswer } from '../_shared/notify.ts'
import { notifyPush } from '../_shared/push.ts'
import { handlePublicQuoteRespond } from '../_shared/quote.ts'
import {
  addressSecret,
  afterResponse,
  db,
  mailer,
  quoteAnswersEnabled,
  vapid,
} from '../_shared/runtime.ts'

const serve = serveJson('public-quote-respond', 16_000, (body, req) =>
  handlePublicQuoteRespond(req, body, {
    db: db(),
    storage: null,
    addressSecret: addressSecret(),
    answersEnabled: quoteAnswersEnabled(),
    afterAnswer: ({ responseId }) =>
      afterResponse(async () => {
        await notifyQuoteAnswer(db(), mailer(), responseId)
        await notifyPush(db(), vapid(), 'quote_answer', responseId)
      }),
  }),
)

Deno.serve((req) => serve(req).catch(() => error('server_error', 500)))
