// POST public-estimate-view (customer, anon key only): the explicit "View estimate" tap. Records
// delivery evidence once and returns the allowlisted estimate. A GET is refused, so a link preview
// or crawler can never count as a view. See _shared/public.ts.
import { error, serveJson } from '../_shared/http.ts'
import { handlePublicView } from '../_shared/public.ts'
import { deliverOutbox } from '../_shared/house.ts'
import { notifyPush } from '../_shared/push.ts'
import { addressSecret, afterResponse, bridge, db, storage, vapid } from '../_shared/runtime.ts'

const serve = serveJson('public-estimate-view', 2_000, (body, req) =>
  handlePublicView(req, body, {
    db: db(),
    storage: storage(),
    addressSecret: addressSecret(),
    afterView: () => afterResponse(() => deliverOutbox(db(), bridge(), { limit: 10 })),
    afterAnyView: (linkId) => afterResponse(() => notifyPush(db(), vapid(), 'viewed', linkId)),
  }),
)

Deno.serve((req) => serve(req).catch(() => error('server_error', 500)))
