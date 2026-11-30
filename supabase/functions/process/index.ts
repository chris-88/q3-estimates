// POST process (trader, signed in): one AI pass over typed notes or an uploaded recording.
// See _shared/process.ts. Logs never include bodies, transcripts or contact details.
import { error, fail, serveJson } from '../_shared/http.ts'
import { handleProcess, sweepAudio } from '../_shared/process.ts'
import { audioEnabled, db, extractor, storage, traderId, transcriber } from '../_shared/runtime.ts'

const serve = serveJson('process', 64_000, async (body, req) => {
  const owner = await traderId(req)
  if (!owner) return fail('unauthorized', 401)
  const deps = {
    db: db(),
    storage: storage(),
    extractor: extractor(),
    transcriber: transcriber(),
    audioEnabled: audioEnabled(),
  }
  const result = await handleProcess(owner, body, deps)
  // Housekeeping on the way out: failed recordings past 24 hours, abandoned uploads.
  if (deps.storage) await sweepAudio(deps.db, deps.storage).catch(() => undefined)
  return result
})

Deno.serve((req) => serve(req).catch(() => error('server_error', 500)))
