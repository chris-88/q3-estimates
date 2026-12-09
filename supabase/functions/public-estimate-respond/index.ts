// POST public-estimate-respond (customer, anon key only; round 13): the customer's answer after
// viewing, `wants_quote` or `declined`, with an optional message. Token in the body, never the URL.
// After a new answer: the tradesman's email (once) and, for Q3's own estimates, the bridge event.
// See _shared/public.ts.
import { error, serveJson } from '../_shared/http.ts'
import { deliverOutbox } from '../_shared/house.ts'
import { notifyAnswer } from '../_shared/notify.ts'
import { notifyPush } from '../_shared/push.ts'
import { handlePublicRespond } from '../_shared/public.ts'
import { addressSecret, afterResponse, bridge, db, mailer, vapid } from '../_shared/runtime.ts'

const serve = serveJson('public-estimate-respond', 16_000, (body, req) =>
  handlePublicRespond(req, body, {
    db: db(),
    storage: null,
    addressSecret: addressSecret(),
    afterAnswer: ({ responseId, estimateId }) =>
      afterResponse(async () => {
        await notifyAnswer(db(), mailer(), responseId)
        await notifyPush(db(), vapid(), 'answer', responseId)
        await deliverOutbox(db(), bridge(), { estimateId })
      }),
  }),
)

Deno.serve((req) => serve(req).catch(() => error('server_error', 500)))
