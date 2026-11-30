# Backend contract

What the app may read and write, what each edge function takes and returns, the states an
estimate moves through, and what is public. Round 1 covers estimating and delivery; payments
(the credit ledger, checkout, reservation and settlement) come in round 2 and attach to the
tables below without reshaping them.

Types are not repeated here: import them. Everything below named in `code` is exported from
`src/lib/estimate` (Zod schemas and types) or `src/lib/pricing` (the price engine), and the
functions use the same files, so client and server cannot drift.

```ts
import { canPublish, ProcessResponseSchema, readScope } from '@/lib/estimate'
import { calculatePrice, formatEuroRange, taxLabel } from '@/lib/pricing'
```

## Shared code

`src/lib/pricing` and `src/lib/estimate` are pure TypeScript (Zod is the only import), with
relative `.ts` imports and no Node or browser APIs. The functions reach them through two
symlinks, `supabase/functions/_lib/pricing` and `_lib/estimate`, and resolve `zod` through
`supabase/functions/deno.jsonc` (pinned to the same version as `package.json`; change both
together). `npm run functions:deploy` copies the symlinked folders as real files (`cp -rL`) and
drops their tests. CI type-checks the functions (`npm run functions:check`) and runs their unit
tests (`npm run functions:test`) with Deno.

## Pricing (`src/lib/pricing`)

`calculatePrice(input)` returns `{ ok: true, quote }` or `{ ok: false, errors }`; it never throws
on user input. Formula `margin-v1` (proposed in the brief, not founder-approved; the version is
stored with every published estimate so a markup formula can replace it):

- Detailed: B = materials + labour (days x daily rate, or a total) + other confirmed costs;
  H = B x company cost %; C = B + H; S = C / (1 - profit %).
- Single price: S as entered; no overhead or profit added.
- Range: lower = S x (1 - range %), upper = S x (1 + range %). Presets `RANGE_PRESETS` = 0, 5,
  10, 15; any 0 to 100 with up to two decimals.

Money is integer cents in and out. Intermediates are exact (BigInt fractions); each reported
figure is rounded half-up to whole cents from its exact value, so lower and upper are not
derived from a rounded S. The quote carries `formulaVersion`, a normalised `input` snapshot, the
breakdown (detailed mode only) and `centralCents`, `lowerCents`, `upperCents`.

Error codes (`PriceError.code`): `required`, `not_a_number`, `not_whole_cents`, `negative`,
`too_large`, `too_precise`, `profit_too_high` (profit must stay below 100), `out_of_range`,
`unknown_mode`. `field` names the input (`materialsCents`, `labour.days`, `otherCostsCents.2`,
`rangePct`, `centralCents` for a result over the €10m cap).

Tax is a label only: `taxLabel(mode, ratePct)` gives "No VAT", "VAT included" or "plus VAT at
X%". `unset`, an unknown mode, or `plus` without a valid typed rate is an error and blocks
publishing. No VAT arithmetic anywhere.

Show the trader a warning when a daily rate looks profit-loaded (the brief: "Do not use an
already profit-loaded charge-out rate without warning"); the engine cannot tell.

## Tables

All are owner-scoped under RLS; anon has no access to any of them. Read with the signed-in
client; everything not listed as writable changes only through functions.

### `estimates` (read, insert, update the editable columns, delete unpublished drafts)

| Column                                                            | Writable | Shape                                                                        |
| ----------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------- |
| `id`                                                              | no       | uuid (default)                                                               |
| `owner_id`                                                        | no       | the signed-in user (default `auth.uid()`)                                    |
| `state`                                                           | no       | see States                                                                   |
| `customer_name`, `customer_email`, `customer_phone`               | yes      | text, up to 120 / 254 / 40                                                   |
| `channel`                                                         | yes      | `whatsapp`, `email` or `share`                                               |
| `draft`                                                           | yes      | `ScopeDraftSchema` (write with it; read with `readScope`, which never fails) |
| `price_mode`                                                      | yes      | `detailed` or `single`                                                       |
| `detailed_inputs`                                                 | yes      | `DetailedInputSchema`                                                        |
| `single_inputs`                                                   | yes      | `SingleInputSchema`                                                          |
| `range_pct`                                                       | yes      | numeric(5,2), 0 to 100                                                       |
| `tax_mode`, `tax_rate_pct`                                        | yes      | the estimate's own choice; null uses the business default (`effectiveTax`)   |
| `current_version_id`, `published_at`, `shared_at`, `evidenced_at` | no       | set by functions                                                             |
| `created_at`, `updated_at`                                        | no       | timestamps                                                                   |

Keep both modes' inputs: switching mode changes `price_mode` only (`switchMode`). Save drafts
with a debounce; the draft stays editable after publishing (publishing again makes a new
version). Delete works only for a draft never published. Numeric columns arrive from PostgREST as
numbers.

`ScopeDraft`: `title`, `jobAddress`, `inclusions`, `exclusions`, `exclusionsNoneSpecified`,
`assumptions`, `customerSupplied`, `reviewFlags`. Each list item is
`{ id, text, confirmed, source: 'ai' | 'trader' }`. AI suggestions arrive unconfirmed; only
confirmed lines are published, and an unconfirmed line anywhere blocks publishing (so nothing
drops off the customer page unnoticed). `reviewFlags` are private and never published.

### `estimate_versions` (read)

One row per publish, immutable (a trigger refuses update and delete for every role):
`version_number`, `formula_version`, `price_input` (the exact inputs priced), `quote` (the full
private quote with breakdown), `lower_cents`, `central_cents`, `upper_cents`, `snapshot` (the
customer allowlist, `PublicSnapshot`), `logo_path`, `channel`, `created_at`. History shows the
range of `current_version_id`.

### `share_links` (read, without the token hash)

`version_id`, `estimate_id`, `channel`, `created_at`, `expires_at` (30 days), `revoked_at`,
`first_viewed_at`, `last_viewed_at`, `view_count`, `evidence_type` (`customer_view`; later
`email_delivered`), `evidence_at`. `token_hash` is not selectable: select columns by name. One
link is live per estimate: publishing a new version revokes the earlier links.

### `ai_usage` (read, without `result`)

One row per processing operation: `operation_id`, `estimate_id`, `input_kind`, `status`
(`pending`, `succeeded`, `failed`), providers and models, `audio_seconds`, `input_tokens`,
`output_tokens`, `actual_cost_micros`, `tariff_version`, `billable_micros` (micro-euro; null until
the tariff is set in round 2), `error_code`, timestamps.

### `usage_accounts` (read)

`free_draft_limit` (3). Created on the first processing call. The ledger attaches here in round 2.

### RPC `mark_estimate_shared(p_estimate_id uuid) returns text`

Call after the share sheet, WhatsApp link or email draft opens. Moves `published` or `reserved`
to `shared` ("sent, not yet viewed") and returns the new state; a later state is returned
unchanged. Not delivery evidence. Raises `P0002` for an estimate that is not yours.

### Storage

- `audio` (private, 8 MB, `audio/*`): upload the recording to
  `<owner_id>/<estimate_id>/<operation_id>.<ext>`, then call `process` with that path. The trader
  may delete their own upload (discard). Deleted after a successful process; kept 24 hours after a
  failure for a retry; uploads never processed are swept after 24 hours.
- `logos`: the app builder's bucket. The public functions sign the logo the estimate was
  published with (10-minute URL).

## Edge functions

Base URL `${VITE_SUPABASE_URL}/functions/v1/<name>`; call with `supabase.functions.invoke`, which
sends the anon key and, when signed in, the user's token. All are POST with a JSON body.
`OPTIONS` answers CORS for `https://est.q3interiors.ie` and `http://localhost:<port>` or
`http://127.0.0.1:<port>`; any other `Origin` gets `403 forbidden_origin`. Every response is
`Cache-Control: no-store`.

Errors are `{ error: code, ...detail }` with a non-2xx status (`ErrorBodySchema` reads one,
including codes added later). `supabase.functions.invoke` puts non-2xx answers in `error`; read
the body from `error.context` (a `Response`).

| Status | `error`               | Meaning                                                                  |
| ------ | --------------------- | ------------------------------------------------------------------------ |
| 400    | `bad_request`         | body failed its schema (or an audio path outside your folder)            |
| 401    | `unauthorized`        | trader functions: no signed-in user                                      |
| 402    | `allowance_exhausted` | 3 free processed drafts used; top-up needed (round 2)                    |
| 403    | `forbidden_origin`    | browser origin not allowed                                               |
| 404    | `not_found`           | not your estimate (or no such estimate)                                  |
| 405    | `method_not_allowed`  | not POST                                                                 |
| 409    | `conflict`            | the same `operationId` is still running; retry shortly                   |
| 409    | `price_changed`       | publish: the server's range differs; body has `lowerCents`, `upperCents` |
| 413    | `too_large`           | body over the function's limit                                           |
| 422    | `not_publishable`     | publish: body has `missing` (see `canPublish`)                           |
| 429    | `rate_limited`        | too many calls                                                           |
| 502    | `ai_failed`           | provider or validation failure; body has `reason`; nothing billable      |
| 500    | `server_error`        | unexpected; logged by code only                                          |

### `process` (signed in)

Request `ProcessRequestSchema`:
`{ estimateId, operationId, input: { kind: 'text', text } | { kind: 'audio', path, durationSeconds } }`.
Use a fresh `operationId` (UUID) per tap of Process and reuse it for retries: a retry of a
finished operation replays the same result with no second AI call or charge. Text up to 20,000
characters; audio up to 180 seconds and 8 MB.

Response `ProcessResponseSchema` (200):

- `{ status: 'ai_not_configured' }`: no AI keys on the server. Let the trader complete the
  estimate by hand; nothing was recorded or counted. This is the live state until keys exist.
- `{ status: 'processed', operationId, suggestions, freeDraftsRemaining }`: `suggestions` is
  `DraftSuggestions`: `title`, `customerName`, `jobAddress`, the four lists as unconfirmed
  `ScopeItem`s with `source: 'ai'`, `figures` (`materialsCents`, `days`, `labourCents`,
  `statedTotalCents`, each null unless the notes state it) and private `reviewFlags`. Merge them
  into the draft for review; never write `figures` into the price without the trader confirming.

Limits: 3 distinct processed drafts per account before a top-up (a failed operation does not
count; reprocessing the same estimate does not use another); 3 live operations per estimate; 10
operations an hour per trader.

### `publish` (signed in)

Request `PublishRequestSchema`:
`{ estimateId, idempotencyKey, confirmedLowerCents, confirmedUpperCents, channel }`. Run
`canPublish` in the app first and send the range the trader confirmed. The server reloads the
estimate and business, runs `canPublish` again, prices with `calculatePrice`, and refuses with
`409 price_changed` if the range differs (show the server's figures and ask again).

Response `PublishResponseSchema`: `{ status: 'published', versionId, versionNumber, url, expiresAt }`.
`url` is `https://est.q3interiors.ie/#/e/<token>`, shown once: only the token's SHA-256 is
stored, so it cannot be shown again. A retry with the same `idempotencyKey` re-issues the link of
that version (the unseen first link stops working). Then call `mark_estimate_shared` once the
share opens.

`canPublish` missing codes: `business_name`, `business_contact` (an email or phone),
`title`, `inclusion` (one confirmed), `exclusions` (one confirmed, or "none specified"),
`unconfirmed_items`, `price` (with `priceErrors`), `price_zero`, `tax`, `channel`,
`destination` (a valid email for `email`, phone for `whatsapp`; `share` needs none).
`whatsAppNumber(phone)` turns a local Irish number into the `wa.me` form.

### `revoke` (signed in)

Request `RevokeRequestSchema` `{ estimateId }`; response `{ status: 'revoked', revokedLinks }`.
Takes effect immediately. After a customer view the estimate stays `evidenced` (the evidence
stands); otherwise it becomes `revoked`.

### `public-estimate` (anon key only)

Request `PublicRequestSchema` `{ token }` (the part after `#/e/`). Response
`PublicEstimateResponseSchema`:
`{ status: 'available', business: { name, logoUrl, initials } }` or `{ status: 'not_available' }`
(invalid, unknown, expired and revoked look the same). This is the landing before the tap: show
the sender and a "View estimate" button, and say that tapping it tells the sender the estimate
was opened. No scope or price is returned here.

### `public-estimate-view` (anon key only)

Request `{ token }`, sent only from the customer's explicit "View estimate" tap. Records delivery
evidence once per link (repeat taps only count views) and returns `PublicViewResponseSchema`:
`{ status: 'viewed', estimate: PublicSnapshot }` or `{ status: 'not_available' }`. A GET is
refused, so link previews and crawlers never count. Show scope first (inclusions, exclusions or
"none specified", assumptions, customer-supplied items), then the range (`formatEuroRange`), tax
label, the business contact, the date and `notice`.

`PublicSnapshot` is the whole allowlist: `schemaVersion`, `business { name, logoUrl, initials,
phone, email }`, `jobTitle`, `inclusions`, `exclusions`, `exclusionsNoneSpecified`,
`assumptions`, `customerSupplied`, `range { lowerCents, upperCents }`, `taxLabel`, `estimateDate`,
`notice`. Never costs, rates, margin, the central price, the customer's details or review flags.
The function re-checks the stored snapshot against the strict schema before sending it.

## States

`ESTIMATE_STATES` (`src/lib/estimate/state.ts`, mirrored by `private.next_state` in SQL):

| State       | Label (`STATE_LABELS`) | Reached by                                                                           |
| ----------- | ---------------------- | ------------------------------------------------------------------------------------ |
| `draft`     | Draft                  | creation                                                                             |
| `ready`     | Ready to send          | derived: a draft that passes `canPublish` (not stored)                               |
| `published` | Link created           | `publish` (also every later revision)                                                |
| `reserved`  | Link created           | round 2: credits reserved                                                            |
| `shared`    | Sent, not yet viewed   | `mark_estimate_shared`                                                               |
| `evidenced` | Viewed by customer     | the customer's tap                                                                   |
| `settled`   | Viewed by customer     | round 2: charge settled                                                              |
| `expired`   | Link expired           | a live link past 30 days (marked when next touched; `displayState` shows it at once) |
| `revoked`   | Link withdrawn         | `revoke` before any view                                                             |

Read with `displayState({ state, publishable, linkExpiresAt })`; a state from a newer release
reads as `unknown` (label "Updated") instead of failing.

## What is public

The only things reachable without a signed-in trader:

1. `public-estimate` and `public-estimate-view`, which need the anon key (public by design) and a
   valid token, are rate limited per hashed client address (120 and 30 an hour), and return only
   the landing or the allowlisted snapshot.
2. A signed logo URL (10 minutes) inside those answers.
3. The auth endpoints for sign-in (the app builder's).

Anon has no table, view or RPC access (proven by `supabase/tests/estimates.sql` and
`businesses.sql`). The trader functions verify the user with GoTrue on every call.

## Server configuration

Function environment (infra repo, `docker-compose.q3-estimates.yml`, from pass):

| Variable                  | Needed for                                   | Without it                                           |
| ------------------------- | -------------------------------------------- | ---------------------------------------------------- |
| `Q3E_ANTHROPIC_API_KEY`   | extraction                                   | `process` answers `ai_not_configured`                |
| `Q3E_EXTRACT_MODEL`       | optional; default `claude-haiku-5-5`         | default                                              |
| `Q3E_TRANSCRIBE_PROVIDER` | optional; `deepgram` (the only one built)    | `deepgram`                                           |
| `Q3E_TRANSCRIBE_API_KEY`  | transcription                                | audio answers `ai_not_configured` (text still works) |
| `Q3E_TRANSCRIBE_MODEL`    | optional; default `nova-3`                   | default                                              |
| `Q3E_ADDRESS_SECRET`      | keys the address hash for public rate limits | falls back to the service key                        |

The stack already provides `SUPABASE_URL`, `SUPABASE_PUBLIC_URL`, `SUPABASE_ANON_KEY`,
`SUPABASE_SERVICE_ROLE_KEY` and `SUPABASE_DB_URL`.

## Decisions taken in round 1 (conservative readings, open to change)

- The token travels in the POST body, never a URL query, so gateway logs never hold one; the
  brief's `GET /e/{token}` became a POST that changes nothing.
- The landing before the tap returns the sender only; scope and price come only from the view
  call that records evidence.
- One live link per estimate; publishing a revision revokes the earlier link.
- Revoking after a customer view keeps the evidence (`evidenced`).
- An unconfirmed AI line blocks publishing rather than being silently dropped.
- The share-sheet channel needs no destination (the trader picks the app).
- Figures the model returns are kept only if the digits appear in the notes; a figure spoken in
  words is dropped for the trader to type.
- Account deletion is blocked by the immutable versions until a privileged deletion procedure
  exists (it sets `q3e.allow_version_delete` for its own transaction).
