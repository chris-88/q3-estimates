// GET/HEAD link (public, no key): the preview page behind https://e.q3interiors.ie/<token>, and
// its picture (?image). See _shared/link.ts. Nothing here logs: the token must not be written down.
import { fallback, handleLink } from '../_shared/link.ts'
import { addressSecret, db, storage } from '../_shared/runtime.ts'

Deno.serve((req) =>
  handleLink(req, { db: db(), storage: storage(), addressSecret: addressSecret() }).catch(() =>
    fallback(req),
  ),
)
