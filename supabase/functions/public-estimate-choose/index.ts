// POST public-estimate-choose (customer, anon key only; round 15): pick one of the three options
// (which sends the quote at that price) or say no. After a new answer, the tradesman's email
// (once). See _shared/choose.ts.
import { handlePublicChoose } from '../_shared/choose.ts'
import { error, serveJson } from '../_shared/http.ts'
import { notifyAnswer } from '../_shared/notify.ts'
import { notifyPush } from '../_shared/push.ts'
import { addressSecret, afterResponse, db, mailer, vapid } from '../_shared/runtime.ts'

const serve = serveJson('public-estimate-choose', 16_000, (body, req) =>
  handlePublicChoose(req, body, {
    db: db(),
    addressSecret: addressSecret(),
    now: () => new Date(),
    afterAnswer: ({ responseId }) =>
      afterResponse(async () => {
        await notifyAnswer(db(), mailer(), responseId)
        await notifyPush(db(), vapid(), 'answer', responseId)
      }),
  }),
)

Deno.serve((req) => serve(req).catch(() => error('server_error', 500)))
