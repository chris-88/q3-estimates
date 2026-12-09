import { assert, assertEquals } from '@std/assert'
import { handleProcess, sweepAudio } from './process.ts'
import {
  ESTIMATE,
  FakeDb,
  FakeStorage,
  fakeExtractor,
  fakeTranscriber,
  OTHER,
  OWNER,
} from './testing/fakes.ts'

const OP = '11111111-1111-4111-8111-111111111111'

// A recorded-shape model answer: the total is stated in the notes, the materials figure is not.
const MODEL_OUTPUT = {
  title: 'Bathroom renovation',
  customer_name: 'Mrs Doyle',
  job_address: null,
  inclusions: ['Strip back to plaster', 'Renew plumbing'],
  exclusions: ['Supply of tiles, toilet and basin'],
  assumptions: [],
  customer_supplied: ['Tiles', 'Toilet', 'Basin'],
  materials_cost: 950,
  days: null,
  labour_pay: null,
  stated_total: 4000,
  review_flags: ['Finishing work not mentioned'],
  price_per_m2: 55,
}
const NOTES =
  'Mrs Doyle wants a full bathroom. Strip to plaster, renew plumbing. She supplies tiles, toilet and basin. About 4,000 all in.'

function setup() {
  const db = new FakeDb()
  db.estimates.set(ESTIMATE, {
    owner: OWNER,
    row: {
      id: ESTIMATE,
      state: 'draft',
      customerEmail: null,
      customerPhone: null,
      draft: {},
      priceMode: 'detailed',
      detailedInputs: {},
      singleInputs: {},
      rangePct: null,
      taxMode: null,
      taxRatePct: null,
    },
  })
  return { db, storage: new FakeStorage() }
}

const text = (t = NOTES) => ({
  estimateId: ESTIMATE,
  operationId: OP,
  input: { kind: 'text', text: t },
})

Deno.test('without keys the trader is told to finish by hand and nothing is recorded', async () => {
  const { db, storage } = setup()
  const res = await handleProcess(OWNER, text(), {
    db,
    storage,
    extractor: null,
    transcriber: null,
  })
  assertEquals(res, { status: 200, body: { status: 'ai_not_configured' } })
  assertEquals(db.ops.size, 0)
  const audio = await handleProcess(
    OWNER,
    {
      estimateId: ESTIMATE,
      operationId: OP,
      input: { kind: 'audio', path: `${OWNER}/${ESTIMATE}/a.webm`, durationSeconds: 30 },
    },
    { db, storage, extractor: fakeExtractor(MODEL_OUTPUT), transcriber: null, audioEnabled: true },
  )
  assertEquals(audio.body, { status: 'ai_not_configured' })
  assertEquals(db.ops.size, 0)
})

Deno.test('text notes become unconfirmed suggestions; invented figures are dropped', async () => {
  const { db, storage } = setup()
  const extractor = fakeExtractor(MODEL_OUTPUT)
  const res = await handleProcess(OWNER, text(), { db, storage, extractor, transcriber: null })
  assertEquals(res.status, 200)
  const body = res.body as {
    status: string
    suggestions: {
      inclusions: { confirmed: boolean; source: string }[]
      figures: Record<string, number | null>
      reviewFlags: string[]
    }
    freeDraftsRemaining: number
  }
  assertEquals(body.status, 'processed')
  assert(body.suggestions.inclusions.every((i) => !i.confirmed && i.source === 'ai'))
  assertEquals(body.suggestions.figures.statedTotalCents, 400_000)
  assertEquals(body.suggestions.figures.materialsCents, null)
  assert(body.suggestions.reviewFlags.some((f) => f.includes('Not clearly stated in your notes')))
  assert(!JSON.stringify(body).includes('price_per_m2'))
  assertEquals(body.freeDraftsRemaining, 2)
  // Usage is recorded per operation; the transcript is not stored with it.
  const op = db.ops.get(OP)
  assertEquals(op?.status, 'succeeded')
  assertEquals(op?.usage, {
    extract_provider: 'fake',
    extract_model: 'fake-1',
    input_tokens: 900,
    output_tokens: 200,
  })
  assert(!JSON.stringify(op).includes('about 4,000'))
})

Deno.test('the notes reach the model as given; a retry replays without a second call', async () => {
  const { db, storage } = setup()
  const extractor = fakeExtractor(MODEL_OUTPUT)
  const first = await handleProcess(OWNER, text(), { db, storage, extractor, transcriber: null })
  const again = await handleProcess(OWNER, text(), { db, storage, extractor, transcriber: null })
  assertEquals(extractor.calls, [NOTES])
  assertEquals(
    (again.body as { suggestions: unknown }).suggestions,
    (first.body as { suggestions: unknown }).suggestions,
  )
})

Deno.test('schema-invalid model output fails the operation without charging', async () => {
  const { db, storage } = setup()
  const res = await handleProcess(OWNER, text(), {
    db,
    storage,
    extractor: fakeExtractor({ ...MODEL_OUTPUT, stated_total: -5 }),
    transcriber: null,
  })
  assertEquals(res, { status: 422, body: { reason: 'invalid_extraction', error: 'ai_failed' } })
  assertEquals(db.ops.get(OP)?.status, 'failed')
})

Deno.test('a provider error is a typed failure', async () => {
  const { db, storage } = setup()
  const res = await handleProcess(OWNER, text(), {
    db,
    storage,
    extractor: fakeExtractor(MODEL_OUTPUT, true),
    transcriber: null,
  })
  assertEquals(res.status, 422)
  assertEquals(db.ops.get(OP)?.error, 'provider_error')
})

Deno.test('audio is transcribed, extracted, then deleted', async () => {
  const { db, storage } = setup()
  const path = `${OWNER}/${ESTIMATE}/rec.webm`
  storage.audio.set(path, { bytes: new Uint8Array(1000), contentType: 'audio/webm' })
  const extractor = fakeExtractor(MODEL_OUTPUT)
  const res = await handleProcess(
    OWNER,
    { estimateId: ESTIMATE, operationId: OP, input: { kind: 'audio', path, durationSeconds: 61 } },
    { db, storage, extractor, transcriber: fakeTranscriber(NOTES, 58.2), audioEnabled: true },
  )
  assertEquals(res.status, 200)
  assertEquals(extractor.calls, [NOTES])
  assertEquals(storage.removed, [path])
  assertEquals(db.deleted, [path])
  assertEquals(db.ops.get(OP)?.usage.audio_seconds, 58.2)
  assertEquals(db.ops.get(OP)?.usage.transcribe_provider, 'fake-stt')
})

Deno.test('failed audio is kept for the retry window, not deleted', async () => {
  const { db, storage } = setup()
  const path = `${OWNER}/${ESTIMATE}/rec.webm`
  storage.audio.set(path, { bytes: new Uint8Array(10), contentType: 'audio/webm' })
  const res = await handleProcess(
    OWNER,
    { estimateId: ESTIMATE, operationId: OP, input: { kind: 'audio', path, durationSeconds: 61 } },
    {
      db,
      storage,
      extractor: fakeExtractor(MODEL_OUTPUT, true),
      transcriber: fakeTranscriber(NOTES),
      audioEnabled: true,
    },
  )
  assertEquals(res.status, 422)
  assertEquals(storage.removed, [])
  assert(storage.audio.has(path))
})

Deno.test('recordings over the cap or silent are refused', async () => {
  for (const [transcriber, reason] of [
    [fakeTranscriber(NOTES, 200), 'audio_too_long'],
    [fakeTranscriber('   ', 20), 'nothing_heard'],
  ] as const) {
    const { db, storage } = setup()
    const path = `${OWNER}/${ESTIMATE}/rec.webm`
    storage.audio.set(path, { bytes: new Uint8Array(10), contentType: 'audio/webm' })
    const res = await handleProcess(
      OWNER,
      {
        estimateId: ESTIMATE,
        operationId: OP,
        input: { kind: 'audio', path, durationSeconds: 60 },
      },
      { db, storage, extractor: fakeExtractor(MODEL_OUTPUT), transcriber, audioEnabled: true },
    )
    assertEquals((res.body as { reason: string }).reason, reason)
  }
  const { db, storage } = setup()
  const res = await handleProcess(
    OWNER,
    {
      estimateId: ESTIMATE,
      operationId: OP,
      input: { kind: 'audio', path: `${OWNER}/${ESTIMATE}/gone.webm`, durationSeconds: 60 },
    },
    {
      db,
      storage,
      extractor: fakeExtractor(MODEL_OUTPUT),
      transcriber: fakeTranscriber(NOTES),
      audioEnabled: true,
    },
  )
  assertEquals((res.body as { reason: string }).reason, 'audio_missing')
})

Deno.test('claim outcomes map to typed errors', async () => {
  const cases = [
    [{ outcome: 'allowance_exhausted' }, 402, 'allowance_exhausted'],
    [{ outcome: 'rate_limited' }, 429, 'rate_limited'],
    [{ outcome: 'in_progress' }, 409, 'conflict'],
    [{ outcome: 'bad_path' }, 400, 'bad_request'],
  ] as const
  for (const [claim, status, code] of cases) {
    const { db, storage } = setup()
    db.claimOverride = claim
    const res = await handleProcess(OWNER, text(), {
      db,
      storage,
      extractor: fakeExtractor(MODEL_OUTPUT),
      transcriber: null,
      audioEnabled: true,
    })
    assertEquals(res, { status, body: { error: code } })
  }
})

Deno.test('a daily limit says so', async () => {
  const { db, storage } = setup()
  db.claimOverride = { outcome: 'rate_limited', reason: 'daily' }
  const res = await handleProcess(OWNER, text(), {
    db,
    storage,
    extractor: fakeExtractor(MODEL_OUTPUT),
    transcriber: null,
  })
  assertEquals(res, { status: 429, body: { reason: 'daily', error: 'rate_limited' } })
})

Deno.test("another trader's estimate is not found, and bad input is refused", async () => {
  const { db, storage } = setup()
  const deps = {
    db,
    storage,
    extractor: fakeExtractor(MODEL_OUTPUT),
    transcriber: null,
    audioEnabled: true,
  }
  assertEquals((await handleProcess(OTHER, text(), deps)).status, 404)
  assertEquals((await handleProcess(OWNER, { ...text(), operationId: 'x' }, deps)).status, 400)
  assertEquals((await handleProcess(OWNER, null, deps)).status, 400)
})

Deno.test('an over-long recording is refused by size before any provider is called', async () => {
  const { db, storage } = setup()
  const path = `${OWNER}/${ESTIMATE}/long.webm`
  storage.audio.set(path, { bytes: new Uint8Array(180 * 24_000 + 1), contentType: 'audio/webm' })
  let transcribed = false
  const res = await handleProcess(
    OWNER,
    { estimateId: ESTIMATE, operationId: OP, input: { kind: 'audio', path, durationSeconds: 60 } },
    {
      db,
      storage,
      audioEnabled: true,
      extractor: fakeExtractor(MODEL_OUTPUT),
      transcriber: {
        provider: 'x',
        model: 'x',
        transcribe: () => {
          transcribed = true
          return Promise.resolve({ text: 'x', durationSeconds: 1 })
        },
      },
    },
  )
  assertEquals((res.body as { reason: string }).reason, 'audio_too_large')
  assertEquals(transcribed, false)
  assertEquals(db.ops.get(OP)?.usage, {})
})

Deno.test('the sweep deletes due audio and records it', async () => {
  const { db, storage } = setup()
  db.due = ['a/b/c.webm']
  await sweepAudio(db, storage)
  assertEquals(storage.removed, ['a/b/c.webm'])
  assertEquals(db.deleted, ['a/b/c.webm'])
})

Deno.test('with audio switched off, audio is refused before anything is recorded', async () => {
  const { db, storage } = setup()
  const path = `${OWNER}/${ESTIMATE}/rec.webm`
  storage.audio.set(path, { bytes: new Uint8Array(10), contentType: 'audio/webm' })
  const res = await handleProcess(
    OWNER,
    { estimateId: ESTIMATE, operationId: OP, input: { kind: 'audio', path, durationSeconds: 30 } },
    {
      db,
      storage,
      extractor: fakeExtractor(MODEL_OUTPUT),
      transcriber: fakeTranscriber(NOTES),
      audioEnabled: false,
    },
  )
  assertEquals(res, { status: 400, body: { error: 'audio_not_available' } })
  assertEquals(db.ops.size, 0)
  // Text still works with audio off.
  const typed = await handleProcess(OWNER, text(), {
    db,
    storage,
    extractor: fakeExtractor(MODEL_OUTPUT),
    transcriber: null,
    audioEnabled: false,
  })
  assertEquals((typed.body as { status: string }).status, 'processed')
})
