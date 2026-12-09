# Backend contract

What the app may read and write, what each edge function takes and returns, the states an
estimate moves through, the credits model, and what is public. Round 1 covered estimating and
delivery; round 2 added the credit ledger, the tariff, reservation and settlement, and checkout
(see "Credits"); round 3 added house mode (see "House mode") and the notes column. Additions
are marked "(round 2)" or "(round 3)"; no existing shape changed.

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
- VAT (round 11): "VAT included" on a detailed price adds VAT to S before the range (below).
- Range: lower = S x (1 - range %), upper = S x (1 + range %). Presets `RANGE_PRESETS` = 0, 5,
  10, 15; any 0 to 100 with up to two decimals.

Money is integer cents in and out. Intermediates are exact (BigInt fractions); each reported
figure is rounded half-up to whole cents from its exact value, so lower and upper are not
derived from a rounded S. The quote carries `formulaVersion`, a normalised `input` snapshot, the
breakdown (detailed mode only) and `centralCents`, `lowerCents`, `upperCents`.

**The customer's range is rounded** (owner, 2026-12-02; round 10): `roundRangeCents` rounds each
end to the nearest €10 while that end is under €2,000 and to the nearest €50 from €2,000 up,
halves up, so the customer never sees cents. The low end is never €0 unless the price is 0 (it
keeps at least €10); the ends may meet, and `formatEuroRange` then shows one figure. It is applied
once, inside `calculatePrice`: `quote.lowerCents` and `quote.upperCents` are the rounded figures
every preview, the publish check (`confirmedLowerCents`/`confirmedUpperCents`), the stored version
(`lower_cents`/`upper_cents`), the customer page and the bridge's `estimate_event` use. The exact
ends stay in the quote as `exactLowerCents`/`exactUpperCents`, and `roundingVersion`
(`nearest-10-under-2000-else-50-v1`) records the rule in each version's `quote`, beside its
`formula_version` (still `margin-v1`). Versions published before keep their figures (cents and
all). `formatEuroRange` shows whole-euro ranges without cents ("€3,050 – €3,750");
`formatEuroWhole` does the same for one amount. Example: S €3,712.50 at ±10% is €3,341.25 to
€4,083.75 exactly, and the customer sees €3,350 – €4,100.

Error codes (`PriceError.code`): `required`, `not_a_number`, `not_whole_cents`, `negative`,
`too_large`, `too_precise`, `profit_too_high` (profit must stay below 100), `out_of_range`,
`unknown_mode`. `field` names the input (`materialsCents`, `labour.days`, `otherCostsCents.2`,
`rangePct`, `centralCents` for a result over the €10m cap).

The tax line: `taxLabel(mode, ratePct)` gives "No VAT", "VAT included" or "plus VAT at X%".
`unset`, an unknown mode, or `plus` without a valid typed rate is an error and blocks publishing.

**"VAT included" adds VAT** (owner, 2026-12-08; vault decision v0.6.0, VAT row; round 11). Before
this, all three modes were labels only. Now (`src/lib/pricing/vat.ts`):

- `calculatePrice` takes an optional `tax: { mode, ratePct }` (the estimate's effective choice;
  `priceTax(estimate, business)` in `src/lib/estimate` builds it, and `canPublish` passes it).
- Only `mode: 'included'` in **detailed** mode adds VAT. The rate is the estimate's
  `tax_rate_pct`, else the business's, else `DEFAULT_VAT_RATE_PCT` (13.5). Existing rows with
  "VAT included" and no rate get 13.5; no data was changed. A rate must be above 0, at most 100,
  two decimals (`tax.ratePct`, `out_of_range` otherwise).
- Order: S before VAT to the cent (`beforeVatCents`), VAT = that x rate, rounded half-up once
  (`vatCents`), total = before + VAT (`centralCents`), then the range from the total, then the
  customer rounding. The customer's range includes VAT and the line still reads "VAT included".
- A single price is taken as typed (already including VAT): nothing is added. "No VAT" adds
  nothing. "plus VAT at X%" stays a label on a before-VAT price.
- A house member's estimate is always "VAT included" at 13.5%: `asHouseEstimate(estimate)` sets
  it, and `publish` applies it whatever the estimate says.
- "Your year" (`src/lib/worked-figures.ts`) passes no tax and stays before VAT.
- The quote also carries `beforeVatCents`, `vatCents`, `vatRatePct` (null when nothing is added)
  and `vatRuleVersion` (`included-adds-vat-to-detailed-v1`); with no VAT, `beforeVatCents` equals
  `centralCents` and `vatCents` is 0. The normalised `input` keeps the `tax` it was priced with
  (left out when none was given).

Worked example: materials €2,000, labour €1,200, no running costs, 20% profit: S = €4,000.00
before VAT; VAT at 13.5% €540.00; total €4,540.00; ±10% €4,086.00 to €4,994.00 exactly; the
customer sees €4,100 – €5,000, VAT included. With "No VAT" the same job reads €3,600 – €4,400.
The brief's example (S €3,712.50) with VAT included: VAT €501.19 (501.1875 half up), total
€4,213.69, customer range €3,800 – €4,650.

Not tax advice: the app applies the rate the trader sets, or 13.5% when none is set, and says
nothing about which rate is right for a trade.

### For the app builder (round 11)

- Give every price on screen the tax: `calculatePrice({ ...activePriceInput(pricing), tax:
priceTax(estimate, business) })`, or use `canPublish`, which already does. Two call sites still
  price without it and so show the before-VAT range for a "VAT included" estimate: the editor's
  preview (`src/pages/estimate-editor-page.tsx`) and a draft's range in History
  (`src/lib/history.ts`). The Send screen is already right (it uses `canPublish`).
- House members: price with `asHouseEstimate(estimate)` and `houseIdentity(house)`, as `publish`
  does; the Send screen today passes the estimate's own tax mode, so a house draft set to "No VAT"
  in detail is told `price_changed` once.
- For "Before VAT / VAT at 13.5% / Total": `quote.beforeVatCents`, `quote.vatCents`,
  `quote.vatRatePct` (null means show no VAT lines), `quote.centralCents`. Format the rate from the
  number (13.5 reads "13.5%"); import `DEFAULT_VAT_RATE_PCT` from `@/lib/pricing` rather than
  typing 13.5 anywhere (for example the VAT choice's hint).
- Wording: say what the app does ("VAT at 13.5% is added to your price"), never that a rate is
  correct for the trader's work. The customer page is unchanged: the range and "VAT included".
- A published version's `quote` from before round 11 has none of these fields; read them as
  optional (absent: show no VAT lines).
- A phone still on the bundle from before this change works out the range without VAT; `publish`
  answers `409 price_changed` with the VAT-inclusive range, the Send screen shows "The price
  worked out on our side is €3,800 – €4,650. Check it above and confirm again.", and the second
  tap publishes. The preview above it shows the server's range (the screen uses the 409's
  figures).

Show the trader a warning when a daily rate looks profit-loaded (the brief: "Do not use an
already profit-loaded charge-out rate without warning"); the engine cannot tell.

## Tables

All are owner-scoped under RLS; anon has no access to any of them. Read with the signed-in
client; everything not listed as writable changes only through functions.

### `businesses` (the app builder's table; planning numbers added in round 7)

`plan_days_per_month` (smallint, 1 to 31, default 20) and `plan_weeks_off` (smallint, 0 to 51,
default 0): the trader's planning numbers for the pricing screen's "Your year", owner-writable
like the other pricing defaults (migration `20261202100000_business_plan_numbers`). Planning only:
never used in a price, never on a public or customer path (the snapshot is an allowlist), and not
in `admin_traders`.

Round 8, for the one-question-per-screen onboarding (migration `20261202120000_business_onboarding`):
`setup_done_at` (timestamptz, null while onboarding; existing rows were backfilled to their
created time) and `default_price_mode` (`detailed` or `single`, default `detailed`, the same values
as `estimates.price_mode`; read tolerantly, unknown means detailed). Both owner-writable, neither
public nor in `admin_traders`. A business row can be inserted with only `name` and completed step
by step; the one cross-field rule is `tax_mode = 'plus'` needing `tax_rate_pct` in the same write.

### `estimates` (read, insert, update the editable columns, delete unpublished drafts)

| Column                                                            | Writable                        | Shape                                                                                          |
| ----------------------------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------- |
| `id`                                                              | no                              | uuid (default)                                                                                 |
| `owner_id`                                                        | no                              | the signed-in user (default `auth.uid()`)                                                      |
| `state`                                                           | no                              | see States                                                                                     |
| `customer_name`, `customer_email`, `customer_phone`               | yes                             | text, up to 120 / 254 / 40                                                                     |
| `channel`                                                         | yes                             | `whatsapp`, `email` or `share`                                                                 |
| `draft`                                                           | yes                             | `ScopeDraftSchema` (write with it; read with `readScope`, which never fails)                   |
| `price_mode`                                                      | yes                             | `detailed` or `single`                                                                         |
| `detailed_inputs`                                                 | yes                             | `DetailedInputSchema`                                                                          |
| `single_inputs`                                                   | yes                             | `SingleInputSchema`                                                                            |
| `range_pct`                                                       | yes                             | numeric(5,2), 0 to 100                                                                         |
| `tax_mode`, `tax_rate_pct`                                        | yes                             | the estimate's own choice; null uses the business default (`effectiveTax`)                     |
| `current_version_id`, `published_at`, `shared_at`, `evidenced_at` | no                              | set by functions                                                                               |
| `notes` (round 3)                                                 | yes                             | the trader's raw dictated or typed notes, up to 20,000 characters; owner-only, never published |
| `suggested_figures` (round 3)                                     | yes                             | `SuggestedFigures` from the last AI pass (written by `process`); clear it once used            |
| `enquiry_ref` (round 3)                                           | insert only, house members only | the staff console enquiry id; see "House mode"                                                 |
| `created_at`, `updated_at`                                        | no                              | timestamps                                                                                     |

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
range of `current_version_id`. Since round 11 `central_cents` is the total with VAT where it was
added, and `quote` keeps `beforeVatCents`, `vatCents`, `vatRatePct`, `vatRuleVersion` beside the
exact and rounded ends; older versions lack them and are never recalculated. The only range check
is `upper_cents >= lower_cents` (migration `20261208100000`): rounded ends may sit past the
central price (0% at €4,540.00 stores €4,550 – €4,550).

### `share_links` (read, without the token hash)

`version_id`, `estimate_id`, `channel`, `created_at`, `expires_at` (30 days), `revoked_at`,
`first_viewed_at`, `last_viewed_at`, `view_count`, `evidence_type` (`customer_view`; later
`email_delivered`), `evidence_at`. `token_hash` is not selectable: select columns by name. One
link is live per estimate: publishing a new version revokes the earlier links.

### `ai_usage` (read, without `result`)

One row per processing operation: `operation_id`, `estimate_id`, `input_kind`, `status`
(`pending`, `succeeded`, `failed`), providers and models, `audio_seconds`, `input_tokens`,
`output_tokens`, `actual_cost_micros`, `tariff_version`, `billable_micros` (micro-euro),
`error_code`, timestamps; (round 2) `free` (within the free allowance), `charge_state` (`none`,
`free`, `unbilled`, `reserved`, `settled`) and `reservation_id`.

### `usage_accounts` (read)

`free_draft_limit` (3). Created on the first processing call.

### (round 2) `credit_ledger`, `credit_balances`, `orders`, `reservations`, `tariffs` (read)

See "Credits". Prefer the `credit_summary` RPC for screens.

### RPC `mark_estimate_shared(p_estimate_id uuid) returns text`

Call after the share sheet, WhatsApp link or email draft opens. Moves `published` or `reserved`
to `shared` ("sent, not yet viewed") and returns the new state; a later state is returned
unchanged. Not delivery evidence. Raises `P0002` for an estimate that is not yours.

### Storage

- `audio`: **off in this release** (round 2). The bucket accepts no uploads and `process` refuses
  audio (see below). The code is kept for later: recordings under
  `<owner_id>/<estimate_id>/<operation_id>.<ext>`, at most 4.32 MB (180 s at 192 kbit/s; record at
  128 kbit/s or less), deleted after a successful process, kept 24 hours after a failure, swept by
  the `q3e-cleanup` job.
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

| Status | `error`                | Meaning                                                                                   |
| ------ | ---------------------- | ----------------------------------------------------------------------------------------- |
| 400    | `bad_request`          | body failed its schema (or an audio path outside your folder)                             |
| 400    | `audio_not_available`  | (round 2) process: audio is switched off; send text                                       |
| 401    | `unauthorized`         | trader functions: no signed-in user                                                       |
| 402    | `allowance_exhausted`  | not returned since round 5 (reading needs no balance); kept for older readers             |
| 402    | `insufficient_balance` | (round 2) publish: see `InsufficientBalanceSchema`; nothing published                     |
| 403    | `forbidden_origin`     | browser origin not allowed                                                                |
| 404    | `not_found`            | not your estimate (or no such estimate)                                                   |
| 405    | `method_not_allowed`   | not POST                                                                                  |
| 409    | `conflict`             | the same `operationId` is still running; retry shortly                                    |
| 409    | `price_changed`        | publish: the server's range differs; body has `lowerCents`, `upperCents`                  |
| 413    | `too_large`            | body over the function's limit                                                            |
| 422    | `not_publishable`      | publish: body has `missing` (see `canPublish`)                                            |
| 429    | `rate_limited`         | too many calls; `reason`: `hourly` or `daily` (process), `daily_sends` (publish, round 5) |
| 422    | `ai_failed`            | provider or validation failure; body has `reason`; nothing billable (502 before round 20) |
| 500    | `server_error`         | unexpected; logged by code only                                                           |

### `process` (signed in)

Request `ProcessRequestSchema`:
`{ estimateId, operationId, input: { kind: 'text', text } }`. Use a fresh `operationId` (UUID)
per tap of Process and reuse it for retries: a retry of a finished operation replays the same
result with no second AI call or charge. Text up to 20,000 characters (the trader dictates with
the phone keyboard). `{ kind: 'audio', ... }` answers `400 audio_not_available` while
`Q3E_AUDIO_ENABLED` is off, which it is for this release.

Response `ProcessResponseSchema` (200):

- `{ status: 'ai_not_configured' }`: no AI keys on the server. Let the trader complete the
  estimate by hand; nothing was recorded or counted. This is the live state until keys exist.
- `{ status: 'processed', operationId, suggestions, freeDraftsRemaining }`: `suggestions` is
  `DraftSuggestions`: `title`, `customerName`, `jobAddress`, the four lists as unconfirmed
  `ScopeItem`s with `source: 'ai'`, `figures` (`materialsCents`, `days`, `labourCents`,
  `statedTotalCents`, each null unless the notes state it) and private `reviewFlags`. Merge them
  into the draft for review; never write `figures` into the price without the trader confirming.

Limits: see "Credits" (reading caps; reading needs no balance since round 5).

### `publish` (signed in)

Request `PublishRequestSchema`:
`{ estimateId, idempotencyKey, confirmedLowerCents, confirmedUpperCents, channel }`. Run
`canPublish` in the app first and send the range the trader confirmed. The server reloads the
estimate and business, runs `canPublish` again, prices with `calculatePrice`, and refuses with
`409 price_changed` if the range differs (show the server's figures and ask again).

Response `PublishResponseSchema`: `{ status: 'published', versionId, versionNumber, url, expiresAt }`
plus (round 2) `reservedMicros`: the amount now held for this version: 1,000,000 (€1) for a
paid estimate not yet charged, else 0 (free, house, or already charged). If the available balance
is under €1 the answer is `402 insufficient_balance` with `requiredMicros`, `availableMicros`,
`shortfallMicros`, and nothing is published: offer top-up. More than 50 new estimates in 24
hours answers `429 rate_limited` with `reason: 'daily_sends'`.
`url` is `https://e.q3interiors.ie/<token>` (round 12: the `link` preview; before it,
`https://est.q3interiors.ie/#/e/<token>`, which still works), shown once: only the token's SHA-256 is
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

### `link` (public, no key; round 12)

The address customers are sent: `https://e.q3interiors.ie/<token>` (Chris, 2026-12-08; vault
`q3-estimates-link-preview-brief`). The infra route (`landing/Caddyfile`) passes GET and HEAD of
one token-shaped segment to this function; anything else goes to the app. A chat app fetches the
address to build its preview without running the app, so `link` answers with a small HTML page:

- `og:title` "Estimate from <business name>", `og:description` "Tap to open the estimate." (no
  price, customer or job), `og:url`, `og:image` with type, width and height, `twitter:card`
  `summary`, `robots` and `X-Robots-Tag` noindex/nofollow, `referrer` no-referrer,
  `Cache-Control: no-store`. Everything from the database is HTML-escaped.
- Then it sends the person on to `https://est.q3interiors.ie/#/e/<token>`: a meta refresh, a
  script (`location.replace`) and a visible link (crawlers run no script).
- The picture, `https://e.q3interiors.ie/<token>?image` (the same route; the query passes
  through): the logo stored with the sent version (`estimate_versions.logo_path`), streamed from
  the private bucket with its own content type, when it is a PNG, JPEG or WebP whose size can be
  read, at most 300 KB. Otherwise the initials (`snapshot.business.initials`, upper-cased; letters,
  digits, Á É Í Ó Ú and &) white on a black 600 x 600 tile, as a greyscale PNG of a few KB. Q3's
  own estimates point at the app's icon, `https://est.q3interiors.ie/icons/icon-512.png` (512 x
  512). `Cache-Control: public, max-age=300`.
- How the tile is drawn: no image library. `scripts/initials-glyphs.cjs` (`npm run
glyphs:initials`) renders each character in Roboto 500 once, in Playwright's Chromium, as an
  alpha mask, and writes them deflated into `supabase/functions/_shared/glyphs.ts` (about 70 KB).
  At run time `png.ts` scales the masks onto the tile and encodes the PNG with the platform's
  `CompressionStream` and a CRC-32.
- An unknown, expired, withdrawn or malformed token gets the same page: title "Estimate", the
  neutral picture (a plain light-grey tile) and the same redirect, so the app shows its usual "not
  available". Over the rate limit (120 pages and 120 pictures an hour per hashed address, as
  `public-estimate`) it gives the neutral answer too, never a 429, so a person is still sent on.
- **Never a view.** It reads with `private.peek_link` (migration `20261208120000`): like
  `resolve_link` but `stable`, without marking an expired link expired, and it never calls
  `record_view`. Its only write is the rate-limit counter. `supabase/tests/link_preview.sql`
  proves ten previews leave the hold held, the link unviewed and the estimate unchanged.
- **The token is not logged.** The function writes nothing to the console. The gateway (Envoy)
  logs every request path to stdout, so the route must not put the token in the path: it should
  rewrite to `/functions/v1/link` and pass the original path in the `x-q3e-link-path` header,
  which the function reads first (it falls back to `/link/<token>` until then).
- A changed logo does not update a preview a chat app has already stored.

### For the app builder (round 12)

- Nothing to change for the new address: `publish` returns the share URL and the app shows and
  shares it as given. Once `publish` switches (see below), new links read
  `https://e.q3interiors.ie/<token>`.
- Old links, `https://est.q3interiors.ie/#/e/<token>`, keep working unchanged: keep the
  `/#/e/:token` route; `link` sends every new link there too.
- Tests that take the token from `url.split('#/e/')` need `url.split('/').pop()` once publish
  switches.

### `public-estimate-respond` (anon key only; round 13)

The customer answers the estimate (vault `q3-estimates-customer-response-brief`, v1.1.0). After
viewing, the page offers two answers: `wants_quote` (they would like a firm quote; never an
acceptance of the price, a booking or an agreement) or `declined` (they do not want to go ahead),
with an optional short message. There is no switch to turn answers off (Chris, 2026-12-08).

- Request `PublicRespondRequestSchema` (`src/lib/estimate/response.ts`):
  `{ token, answer: 'wants_quote' | 'declined', message?: string | null }`. The token is in the
  body, never the URL. The message is cleaned (`cleanResponseMessage`: line breaks normalised,
  control and text-direction characters removed, at most one blank line in a row, trimmed; empty
  is null) and must then be at most 500 characters (`RESPONSE_MESSAGE_MAX`).
- `200 { status: 'answered', response: { answer, message, answeredAt } }`: stored. The same answer
  sent again (a retry, a second tap) is 200 with the stored answer; the stored message stands.
- `409 { error: 'conflict', response }` (`RespondConflictSchema`): a different answer was already
  given for this link; `response` is the stored one. One answer per link, final: a customer who
  changes their mind contacts the tradesman. A revised estimate is a new link, answered afresh.
- `409 { error: 'not_viewed' }`: the link has not been viewed (the page only offers answers after
  "View estimate", so an answer never comes before the €1 and never causes it).
- `200 { status: 'not_available' }`: unknown, withdrawn, expired or superseded (not the estimate's
  current version), as the other public answers. A malformed token reads the same.
- `400 { error: 'bad_request' }`, with `reason: 'message_too_long'` when the message is over 500.
- `429 rate_limited`: 30 an hour per hashed address, as `public-estimate-view`.
- **No money effect.** `private.respond_to_link` touches no ledger row, hold or estimate state;
  `supabase/tests/responses.sql` proves it (the view settles as before; answering changes nothing).
- `public-estimate` and `public-estimate-view` now also return `response` (the stored answer, or
  null) so the page can show the answered state; older servers leave it out.

**Stored** in `public.estimate_responses` (migration `20261208140000`), one row per link:
`id`, `link_id` (unique), `version_id`, `estimate_id`, `owner_id`, `answer`, `message`,
`answered_at`, `seen_at`, `email_claimed_at`. The owner reads their rows (RLS); anon nothing; no
role writes them but the functions, and the answer, message and time can never change (trigger).
The answer sits beside the estimate's state, not in it: the state machine drives the money, and an
older bundle keeps showing the states it knows ("Viewed by customer"). Today an older bundle shows
an unknown state as "Updated" (`displayState` reads it as `unknown`), so new states would have
read as "Updated" there; no new state was added.

**The tradesman is told:**

- **His screens**: read `estimate_responses` (owner only, PostgREST), e.g.
  `estimate_responses?select=id,estimate_id,version_id,answer,message,answered_at,seen_at&order=answered_at.desc`
  (or `&estimate_id=eq.<id>` for the status page). Parse rows with `EstimateResponseRowSchema`
  (loose; `answer` is any string) and label with `responseLabel` ("Wants a quote", "Said no",
  "Answered" for one this build does not know).
- **Unseen**: `seen_at` is null until the app calls RPC `mark_responses_seen(p_estimate_id uuid
default null)` (signed in; marks one estimate's answers, or all, and returns how many). Use it
  for the Home card.
- **Email** to the business email (`businesses.email`), sent once per answer after the response
  (`private.claim_response_email` claims it; a failure is noted without the address or token and
  never retried; it never fails the customer's request). Plain text and simple HTML: the
  customer's name, the job title, the answer, the message (escaped, never a link) and
  `https://est.q3interiors.ie/#/estimates/<id>`. The words are in `COPY` in
  `supabase/functions/_shared/response-email.ts`. Not for house estimates (staff see the answer
  on the enquiry) or a business with no email. It goes through the stack's own SMTP account, the
  one GoTrue sends sign-in codes with (`supabase/functions/_shared/smtp.ts`: implicit TLS on 465,
  else STARTTLS when offered; AUTH PLAIN only over TLS). The functions read `Q3E_SMTP_HOST`,
  `Q3E_SMTP_PORT`, `Q3E_SMTP_USER`, `Q3E_SMTP_PASS`, `Q3E_SMTP_FROM`, `Q3E_SMTP_SENDER_NAME`;
  without a host and from address nothing is sent or claimed. When the server refuses, the code
  and its reply (addresses cut to their domain, SMTP settings replaced by `[setting]`, at most 200
  characters; never the body or a token) go to the functions log (`answer email failed: …`) and
  to `estimate_responses.email_error` (migration `20261208160000`).
- **Q3's own estimates** (`enquiry_ref` set): an `estimate_event` of kind `answered` over the
  bridge, with `answer`, `message` (at most 500) and `at` (when the customer answered), beside the
  usual `enquiry_id`, `staff_email`, `estimate_id`, `version`, `vat_label`. Queued in the outbox
  and delivered right after the answer. Until the booking side accepts the kind it answers 400;
  the row is then retried with the usual back-off (up to 50 attempts, about 12 days), not given up,
  so it arrives once the booking side knows it.

### For the app builder (round 13)

- Import from `src/lib/estimate`: `PublicRespondRequestSchema`, `PublicRespondResponseSchema`,
  `RespondConflictSchema`, `CustomerResponseSchema`, `EstimateResponseRowSchema`,
  `RESPONSE_ANSWERS`, `RESPONSE_MESSAGE_MAX`, `cleanResponseMessage`, `responseLabel`,
  `RESPONSE_LABELS`. Error codes: `not_viewed` (new), `conflict`, `bad_request`
  (`reason: 'message_too_long'`), `rate_limited`.
- **Customer page**: call `public-estimate-respond` with `callPublicFunction` (anon key, token in
  the body). Offer the answers only after "View estimate", and not when `response` is already set
  (show the answered state: the answer, the message and when). On `conflict`, show the stored
  `response`; on `not_viewed`, view first; on `not_available`, the usual "not available". Keep one
  request per tap (a retry of the same answer is safe). Show the message as plain text only.
- **Tradesman**: History and the status page read `estimate_responses` (above) beside the
  estimate's state; the answer belongs to a version, so show the current version's
  (`version_id = current_version_id`) and say when an older version was answered if you show it.
  Home's card: rows with `seen_at` null; call `mark_responses_seen(<estimate id>)` when he opens
  the estimate (or with no argument to clear all).
- Nothing about the answer goes into the link preview (`link`); it never reads answers.
- The privacy draft should say the answer and message are stored and shown to the tradesman.

### Answer context on the customer page (round 13d)

For UX review 7, section 4 and mock 9 (migration `20261208180000`, read-only, no money effect,
same rate limits):

- **`earlierResponse`** on `public-estimate-view` (after the view, never on the landing): when
  this live link's estimate holds an answer on an earlier version, the most recent one,
  `{ answer, answeredAt }`. No message, no version number. Absent when there is none.
- **`answered`** on `public-estimate`'s `not_available`: only when the token is valid but the link
  is withdrawn, expired or replaced, and that link holds an answer:
  `{ answer, answeredAt, business: { name, phone, email } }`, the sender's contact from the sent
  snapshot (the house identity for a house estimate). No price, scope, message or logo. A dead
  link with no answer, an unknown token and a malformed token still answer exactly
  `{ "status": "not_available" }`, so guessing tokens learns nothing new. `public-estimate-view`
  is unchanged for dead links.

### For the app builder (round 13d)

- Both fields are optional in `PublicViewResponseSchema` and `NotAvailableSchema`
  (`src/lib/estimate/api.ts`); `answer` is any string (use `responseLabel`; an unknown one reads
  "Answered"). Bundles from before parse these answers with plain objects, which drop unknown keys,
  so they show what they show today.
- Revised link: with `earlierResponse` and no `response`, add the line above the answers ("You
  asked for a quote on the earlier version on 8 Dec.") and still offer both answers.
- Dead link: with `answered`, mock 9 (the reason line cannot tell withdrawn, expired and replaced
  apart from this field; say "This estimate is no longer available" unless the reviewer wants a
  reason, which would need one more field), the answer line and the contact block from
  `answered.business`. Without it, today's "not available".

## Quotes (round 14)

After an estimate the tradesman sends one exact price; the customer accepts it or says no (vault
`q3-estimates-quote-brief` v1.1.0 with the coordinator's rulings, `q3-ux-review-8-quote`).
Migration `20261208200000_quotes`; schemas in `src/lib/estimate/quote.ts`.

**Model.** A quote belongs to an estimate (one job, one History row). Each send is an immutable
row in `quote_versions` (a trigger refuses update and delete): the typed `price_cents` (with "VAT
included" it is the price including VAT; no VAT arithmetic), `tax_label` and `tax_mode` from the
estimate's sent version, the scope as sent on the quote (seeded from the estimate's sent version,
editable before sending), an optional `note` (cleaned like the answer message, at most 600),
`valid_until` (a Europe/Dublin date, default 30 days, after today and within a year),
`quote_number` and `version_number`, and the customer allowlist `snapshot`
(`QuoteSnapshotSchema`). The number is per business, allocated at a job's first send from
`private.quote_counters` (locked upsert, so concurrent sends never share one; a rolled-back send
never issued its number) and kept by later versions: show it as `Q-0001` (`formatQuoteNumber`).
Each send has its own link in `quote_links` (token hash only; viewed times); answers live in
`quote_responses` (one per link, final, `accepted` or `declined`, optional message). The owner
reads all three (links without the hash); anon nothing; writes go through the functions and RPCs
below. Not for house members or house estimates (Q3's own are quoted in the staff console).

**Free.** No hold, no debit, never `insufficient_balance`, allowed with zero credit;
`supabase/tests/quotes.sql` proves the ledger, holds and estimate states do not move.

### `quote-publish` (signed in)

A separate function rather than an option on `publish`: it shares nothing with the money path,
and keeping it apart means no quote can ever reach a hold.

- Request `QuotePublishRequestSchema`: `{ estimateId, estimateVersionId, idempotencyKey,
priceCents, validUntil?, scope?, note?, channel }`. `estimateVersionId` is the estimate's
  `current_version_id` the screen showed. `scope` is `{ inclusions (1 to 50), exclusions,
exclusionsNoneSpecified }`; without it, the estimate's sent scope. One idempotency key per
  attempt: a retry returns the same version and number and a fresh link (the unseen one stops).
- `200 { status: 'published', quoteNumber: 'Q-0001', versionNumber, url, validUntil }`. `url` is
  `https://e.q3interiors.ie/<token>`, shown once. A new version replaces the job's earlier quote
  link at once; the number stays.
- Errors: `403 not_for_house`; `404 not_found`; `409 not_sent` (the estimate has no sent
  version); `409 version_changed` (the estimate was revised since: reload); `400 bad_request`
  with `reason: 'valid_until'` (today or earlier, or more than a year) or `'note_too_long'`.
- Works whether or not the customer asked for a quote.

### `public-quote` (anon key)

- Request `{ token }` (the quote's own) or `{ estimateToken }` (the estimate's own token, which
  reaches the job's latest quote: the old estimate page opens the quote this way, with no second
  token anywhere). Rate limited 120 an hour per hashed address.
- `{ status: 'quote', quote, response, answersEnabled }`: the snapshot plus `quoteNumber`,
  `versionNumber`, `sentAt` and a signed `business.logoUrl`; `response` is the stored answer or
  null. **No View tap:** the first read of a live quote counts as viewed (`quote_links`
  `first_viewed_at`). The `link` preview never counts (it reads with `private.peek_quote_link`).
- `{ status: 'expired', quoteNumber, validUntil, business, response }`: past its good-until date:
  the contact block, the number and the date, never the price. An expired read is no view.
- `{ status: 'not_available' }` for unknown, withdrawn or replaced links, with `answered` (the
  answer, when, and the contact) when that link was answered, as round 13d.

### `public-quote-respond` (anon key)

- Request `{ token | estimateToken, answer: 'accepted' | 'declined', message? }` (exactly one
  token; message cleaned, at most 500). Same rules as `public-estimate-respond`: the same answer
  again is 200 with the stored one; a different one is `409 conflict` with `response`;
  `409 not_viewed` before the first read; `200 not_available` for withdrawn or replaced;
  `409 quote_expired` past the good-until date (no new answer; a stored one still reads);
  `409 quote_answers_off` when switched off; `400 bad_request` (`message_too_long`);
  `429 rate_limited` (30 an hour).
- **The switch**: `Q3E_QUOTE_ACCEPT_ENABLED` in the functions container, on unless `"false"`.
  When off, `public-quote` says `answersEnabled: false` (show "ring or email to accept" and the
  contact block, no buttons) and every answer is refused with `quote_answers_off`.
- After a new answer: the tradesman's email, once (`notifyQuoteAnswer`; words in `QUOTE_COPY`,
  `supabase/functions/_shared/response-email.ts`): the subject names the customer and job, never
  the message; the body has the answer with his price, number and VAT line, the message, the next
  step after an accept, and the job link; no customer contact. A failure is logged masked and
  kept in `quote_responses.email_error`.

### The estimate's own link once a quote exists

It stays openable. `public-estimate` and `public-estimate-view` add `quote: { quoteNumber,
sentAt }` while the job has a live quote link; the page shows "There's a quote for this job now"
and opens it with `public-quote { estimateToken }`. The estimate's own answers stop:
`public-estimate-respond` answers `409 quote_sent` for a link not yet answered (an answer already
given still reads). Withdrawing the estimate link does not withdraw the quote, and the other way
round.

### The link preview

A quote token at `e.q3interiors.ie/<token>` previews as "Quote from <business>" with the same
picture rules and no price, and sends the person to `https://est.q3interiors.ie/#/q/<token>` (a
new app route). Withdrawn or replaced quote links preview as neutral
but still land on `/#/q/<token>` (round 14c), so the quote page can say it was answered or is no
longer available; an expired one keeps its "Quote from" title and lands there too. Unknown and
malformed tokens still land on `/#/e/<token>`, exactly as before.

### The tradesman's side (signed in)

- RPC `quote_summaries(p_estimate_id uuid default null)`: one row per job with a quote, its latest
  version: `estimate_id, quote_number ('Q-0001'), version_number, price_cents, tax_label,
valid_until, sent_at, viewed_at, state, response_id, answer, message, answered_at, seen_at`.
  `state` is `withdrawn` (its link withdrawn and not answered) > `accepted` / `declined` >
  `expired` > `viewed` > `sent`. Parse rows with `QuoteSummaryRowSchema` (loose); label with
  `quoteStateLabel` (`QUOTE_STATE_LABELS`; an unknown state reads "Quote updated").
- RPC `withdraw_quote(p_estimate_id)`: closes the job's live quote link; returns the count (null
  when the estimate is not his). A revised quote is another `quote-publish`.
- RPC `mark_quote_responses_seen(p_estimate_id uuid default null)`: as round 13, for the Home card.
- Tables `quote_versions`, `quote_links`, `quote_responses` for anything more.

### For the app builder (round 14)

- Import from `src/lib/estimate`: `QuotePublishRequestSchema`, `QuotePublishResponseSchema`,
  `QuoteSnapshotSchema`, `PublicQuoteRequestSchema`, `PublicQuoteResponseSchema`,
  `PublicQuoteRespondRequestSchema`, `PublicQuoteRespondResponseSchema`, `QuoteSummaryRowSchema`,
  `QUOTE_STATES`, `QUOTE_STATE_LABELS`, `quoteStateLabel`, `QUOTE_ANSWERS`, `QUOTE_NOTE_MAX`,
  `QUOTE_DEFAULT_VALID_DAYS`, `formatQuoteNumber`, `EstimateQuoteNoticeSchema`. New error codes:
  `not_sent`, `not_for_house`, `version_changed`, `quote_sent`, `quote_expired`,
  `quote_answers_off`.
- **One chip per job, highest first:** a quote that is not withdrawn shows its own state
  (`Quote accepted`, `Quote declined`, `Quote expired`, `Quote viewed`, `Quote sent`, or "Quote
  updated" for one this build does not know); otherwise the estimate's answer ("Wants a quote",
  "Said no"); otherwise the estimate's link state. A withdrawn quote falls back to the estimate's
  chip (the status page can say the quote was withdrawn). History's second line shows the quote's
  price and date in place of the range while a quote shows.
- Routes: the customer's quote page at `/#/q/:token` (`public-quote { token }`), and from the
  estimate page's notice (`public-quote { estimateToken }`). Answers go to
  `public-quote-respond` with the same token form used to read.
- **Older bundles** (before round 14) keep working: History and the status page show the
  estimate's state and answer (for example "Wants a quote") and never see quotes. On the customer
  side an older page ignores `quote`; if the estimate was not answered it still offers the
  answers, and a tap gets `409 quote_sent`, which it reads as a general error. A quote link opened
  on an older bundle meets an unknown route and lands on the front page until the app updates.
- The share message and anything sent in it must carry no price (the brief's line), as the
  preview does not.

## Three options (round 15, proof of concept)

Chris, 2026-12-08 (vault `q3-estimates-three-options-brief`, `q3-ux-review-9-three-options` and
the coordinator's rulings): a tradesman's estimate may offer three options; the customer picks
one or says no; picking one sends a quote at that price straight away, already accepted, with a
10% deposit stated. Migration `20261208220000_three_options`.

### Prices (`src/lib/pricing/options.ts`, rule `basic-plus5-plus10-rounded-rising-v1`)

- **basic** exact = the worked-out `centralCents` (VAT-inclusive where VAT is added; the typed
  price in Single mode); **middle** exact = basic x 1.05; **top** exact = basic x 1.10, each whole
  cents, half-up once (BigInt).
- Each is rounded as the range is (`roundEnd`: nearest €10 under €2,000, €50 from €2,000), and
  keeps its exact figure beside it.
- **Always rising:** when rounding would make an option equal to (or below) the one before, which
  only happens on small prices (roughly under €300), it is raised one rounding step above it. A
  basic under €10 keeps the range's €10 floor. Examples: €4,213.69 gives €4,200 / €4,400 / €4,650
  (exact 4,213.69 / 4,424.37 / 4,635.06); €100 gives €100 / €110 / €120; €40 gives €40 / €50 /
  €60.
- `optionPrices(basicCents)` returns `{ key, exactCents, cents }` for basic, middle, top. "Your
  year" is untouched. The percentages are fixed for the proof of concept.

### The words (`src/lib/estimate/options.ts`, copy `options-copy-v1`)

- `option-copy.data.ts` is the reviewer's file as it stands (22 keys: every trade, `other`,
  `general`; names Standard / Upgraded / Premium). `defaultOptionWords(trade)` gives the three
  options' words from any key (`general` for unknown or none); `optionCopyTrade` names the key used.
- The screen may pick any trade's copy and edit the words per estimate. Caps (cleaned to one line):
  name 40, summary 140, 1 to 5 points of 140 (`OptionWordsSchema`).

### Publishing with options

- `publish` takes `PublishWithOptionsRequestSchema`: the round 2 request plus `presentation:
'options'` and `options: { trade?, words? }` (three `OptionWords`, one per key). Without
  `presentation` (any older app) the estimate is a range estimate exactly as before.
- With options: no ± range is needed (`range_pct` may be unset); the confirmed figures are the
  **rounded basic and top prices** (`confirmedLowerCents`, `confirmedUpperCents`), and
  `price_changed` answers with them. Words default to `options.trade`'s copy, else the business's
  first trade (`trader_profiles.trades[0]`), else `general`.
- Stored with the version, immutable, in `estimate_version_options` (`version_id`, `options`:
  `{ ruleVersion, copyVersion, trade, items: [{ key, name, summary, points, exactCents,
priceCents, stepCents, upliftPct }] }`; `EstimateOptionsSchema`). No row = a range estimate. The
  version's `lower_cents` / `upper_cents` and its snapshot range are the basic and top prices, so
  older pages show a range.
- `403 not_for_house` for Q3's own estimates, which keep the range, the yes or no and the next step.
  Holds and the €1 rule are unchanged.

### The customer's page

- `public-estimate-view` (after the view, never the landing) adds `presentation: 'options'` and
  `options: [{ key, name, summary, points, priceCents }]` (no exact figures) for an options
  estimate, and `response.optionKey` once chosen. After a choice the job's quote shows through the
  round 14 `quote` notice and `public-quote { estimateToken }`; the options are not offered again
  on that link.
- `public-estimate-choose` (anon key): `{ token, choice: 'basic' | 'middle' | 'top' | 'declined',
message? }` (message cleaned, at most 500).
  - `200 { status: 'chose', response: { answer: 'chose', optionKey, message, answeredAt }, quote:
{ quoteNumber, priceCents, taxLabel, validUntil, option: { key, name, summary, points },
deposit: { pct: 10, cents } } }`: in one transaction the choice is stored and quote version 1
    sent for the job at the option's stored price (number from the business counter, good for 30
    days, origin `customer_choice`, already `accepted`, the option's words and the deposit stored
    on it; deposit = 10% of the rounded price, half-up, to the cent). The quote's own link token is
    given to nobody: the page reads it with `public-quote { estimateToken }`.
  - `200 { status: 'answered', response }` for a no (no quote).
  - The same choice again is 200 with the stored one; a different one is `409 conflict` with
    `response` (and `quote` if one was sent). `409 not_viewed`, `409 not_options` (a range
    estimate), `409 quote_sent` (he sent a quote by hand first), `200 not_available` (unknown,
    withdrawn, expired, replaced), `400 bad_request`, `429 rate_limited` (30 an hour).
  - No money effect; concurrent choices make exactly one answer and one quote
    (`supabase/tests/options_race.sh`).
- `public-estimate-respond` answers `409 options_estimate` to a yes on an options estimate (a no
  still works and reads as a no).
- `public-quote` for an automatic quote also returns the quote as round 14; the option and deposit
  are in `public-estimate-choose`'s answer and in `quote_summaries`.

### The tradesman's side

- `estimate_responses` rows: `answer` may now be `chose`, with `option_key` and
  `quote_version_id`; `mark_responses_seen` covers them (the automatic quote's own accepted answer
  is stored already seen, so one Home card per choice).
- `quote_summaries()` adds `origin` (`trader` | `customer_choice`), `option_key`, `option_name`,
  `deposit_cents`.
- An updated quote sent by hand (`quote-publish`) replaces the automatic one: the job's summary
  then shows the hand quote (origin `trader`, state `sent` and on through the round 14 accept or
  no), while the estimate's answer still reads `chose` with its option; the automatic version
  stays in `quote_versions` as sent. Withdrawing works as round 14.
- Email on a choice (`CHOICE_COPY`, `supabase/functions/_shared/response-email.ts`): subject
  "<Name> chose Upgraded: <job>"; body "<Name> chose Upgraded: €4,400.00, VAT included. Quote
  Q-0001 has been sent.", the message, "Next: take the 10% deposit (€440.00) and agree a start
  date.", the job link. A no uses the round 13 email. Once per answer.

### For the app builder (round 15)

- Import from `src/lib/pricing`: `optionPrices`, `OPTION_KEYS`, `OPTION_UPLIFT_PCT`,
  `OPTION_RULE_VERSION`. From `src/lib/estimate`: `PublishWithOptionsRequestSchema`,
  `OptionWordsSchema`, `defaultOptionWords`, `optionCopyTrade`, `OPTION_COPY_TRADES`,
  `OPTION_COPY_VERSION`, `buildEstimateOptions` (the preview: rounded price, exact price,
  `stepCents` and `upliftPct` per option, so no screen does arithmetic), `EstimateOptionsSchema`,
  `PublicChooseRequestSchema`, `PublicChooseResponseSchema`, `ChosenQuoteSchema`,
  `ChoiceResponseSchema`, the caps. New error codes: `not_options`, `options_estimate`.
- Send: send `presentation: 'options'`, `options: { trade, words }`, and confirm with the rounded
  basic and top prices.
- **Chip precedence (one per job), highest first:** a quote not withdrawn shows its state (an
  automatic quote reads accepted from the start: show "Chose Upgraded" / the option name with the
  price, or "Quote accepted"); otherwise the estimate's answer ("Chose <option>" for `chose`,
  "Wants a quote", "Said no"; `responseLabel` reads `chose` as "Answered" until the labels are
  extended); otherwise the link state.
- **Older bundles** (before round 15) with an options estimate: the tradesman's History and job
  screen show the range basic–top and the answer chip "Answered" for a choice (an unknown answer
  value), and the automatic quote as an accepted quote (round 14 bundle). An older customer page
  shows the range basic–top with the yes and no; its yes gets `409 options_estimate`, shown as a
  general error; its no works. Range estimates and Q3's own are unchanged everywhere.

### For the app builder (round 15c)

The server now gives the figures the app was working out itself (all optional; older bundles
ignore them):

- `public-estimate-view` `options[].deposit`: `{ pct: 10, cents }`, 10% of that option's rounded
  `priceCents`, half-up to the cent (`depositFor` in `src/lib/pricing`, the same rule the stored
  quote uses). Use it on the confirm panel and on a reopened link.
- `public-quote` (by `token` or `estimateToken`), status `quote`: `origin` (`customer_choice` for
  a quote sent by a pick, else `trader`), `option` (`{ key, name, summary, points }` or null) and
  `deposit` (`{ pct, cents }` or null), as stored on the quote. Stop inferring the origin from the
  version number.
- `responseLabel(answer, optionName?)` reads `chose` as "Chose <option name>", or "Chose an option"
  without a name (`quote_summaries().option_name`, or the view's option for this link).
- **Option rounding v2** (`basic-plus5-plus10-euro-under-1000-rising-v2`, the reviewer's top
  defect): when the basic is under €1,000 all three options round to the nearest €1 (half up), so
  +5% and +10% hold on small jobs (€100 gives €100 / €105 / €110; €150 gives €150 / €158 / €165;
  €999 gives €999 / €1,049 / €1,099); from €1,000 the €10 / €50 rule stands (€1,000 gives €1,000
  / €1,050 / €1,100; €4,213.69 still gives €4,200 / €4,400 / €4,650). The band follows the basic;
  the keep-apart step is €1 in the small band (a €3 job gives €3 / €4 / €5). Versions stored
  under v1 keep their figures and `ruleVersion`; nothing is recalculated.
- Each option (`optionPrices`, `buildEstimateOptions`, and stored with new versions) carries
  `stepCents` (the rounded step over the rounded basic) and `actualPct` (the real uplift to one
  decimal), so the label can say "+5%, €5 more" or "+5.3%, €8 more" as it is. Options stored
  before have no `actualPct`.
- Deposits: small-band prices are whole euros, not tens, so 10% may have cents (a €105 option
  states €10.50). Use the server's `deposit` (above), not 10% of a price worked out on the phone.
- **A phone on the round 15 bundle** during the update works out small-job options under v1 and
  confirms, say, €100 / €120; the server answers `409 price_changed` with `{ lowerCents: 10000,
upperCents: 11000 }`, the send screen shows "The price worked out on our side is €100 – €110",
  and the second tap sends the v2 options (its rows above still show the old middle price until
  the app reloads). From a €1,000 basic both rules agree, so nothing changes there.

### The deposit rule (round 16)

Chris, 2026-12-09 (vault `q3-estimates-three-options-brief` v1.2.0, "The deposit is the
tradesman's choice"). Migration `20261209100000_deposit_rule`. Q3's own estimates and hand-sent
quotes are unchanged.

- **The rule** (`DepositRule` in `src/lib/pricing`, `DepositRuleSchema` in `src/lib/estimate`):
  `{ mode: 'percent', pct }` with `pct` 0 to 100 in steps of 5, or `{ mode: 'materials' }`.
  `DEFAULT_DEPOSIT_RULE` is 10%.
- **Worked out** by `depositFor(priceCents, rule, materialsCents)`, the same in the app and the
  server: percent is that share of the option's rounded price, to the cent, half-up (0% gives 0);
  materials is the estimate's confirmed materials figure as entered (`detailed.materialsCents`),
  the same on all three options, capped at the option's price. `buildEstimateOptions(basic, words,
trade, { rule, materialsCents })` puts `depositRule` on the options and `deposit: { pct, cents }`
  on each item (`pct` null for materials).
- **Publish**: `PublishWithOptionsRequestSchema` takes `deposit` (the rule); absent means 10%, so
  an app that does not send it keeps working. `400 bad_request` with `reason: 'no_materials'` when
  the rule is materials and the estimate is not priced in detail with materials above zero (a
  single typed price has none); `400 bad_request` for a percentage outside 0 to 100 or not a
  step of 5.
- **Stored** with the version's options (`estimate_version_options.options.depositRule` and
  `items[].deposit`), immutable. Versions sent before have neither and read as 10%
  (`readDepositRule`). The automatic quote (`private.choose_option`) now takes the chosen option's
  stored deposit: `quote_versions.deposit_cents`, `deposit_pct` (null for materials, 0 to 100) and
  the new `deposit_mode` (`percent` | `materials`).
- **What comes back**:
  - The trader's reads: `estimate_version_options.options` as stored (`depositRule`,
    `items[].deposit`); `quote_summaries()` adds `deposit_pct` and `deposit_mode` beside
    `deposit_cents`.
  - `public-estimate-view` (options estimates): `depositRule: { mode, pct }` (`pct` null for
    materials) and `options[].deposit: { pct, cents }` (`pct` null for materials, `cents` 0 at 0%).
  - `public-estimate-choose` (`chose`): `quote.deposit: { pct, cents }` and `quote.depositRule:
{ mode, pct }`.
  - `public-quote` (status `quote`): `deposit: { pct, cents }` and `depositRule: { mode, pct }`
    for a quote sent by a pick; both null for a hand-sent quote.
  - The word "materials" reaches the customer only as the value `mode: 'materials'`; no public
    read carries it as text, and the app must not print it (the brief: the customer reads "A
    deposit of €X is required to get a start date").
- **Email** on a choice: "Next: take the 25% deposit (€2,375.00) and agree a start date." for a
  percentage, "Next: take the deposit (€1,200.00) and agree a start date." for materials, and
  "Next: agree a start date." with no deposit sentence at zero.
- Worked examples: €9,500 at 25% is €2,375.00; a detailed job with €1,200 materials states
  €1,200 on each of €4,200 / €4,400 / €4,650; at 0% each deposit is 0.

### For the app builder (round 16)

- Send `deposit: { mode: 'percent', pct }` or `{ mode: 'materials' }` with the publish; show the
  three amounts from `buildEstimateOptions(..., { rule, materialsCents })` before sending, so they
  match the server. Offer materials only for a detailed price with materials above zero.
- `deposit.pct` is now `number | null` everywhere it is returned (null for materials); read the
  mode from `depositRule`. A zero deposit is `{ pct: 0, cents: 0 }`: drop the sentence.
- New fields: `depositRule` on `public-estimate-view`, `public-quote` and the choose answer's
  `quote`; `deposit_pct`, `deposit_mode` on `quote_summaries()`.

### A chosen quote's link lifetime (round 17)

Chris, 2026-12-09 (vault `q3-estimates-three-options-brief` v1.4.0, "Ruled by Chris"); migration
`20261209120000_chosen_quote_lifetime`.

- **What was wrong:** an estimate link expires 30 days after sending (`share_links.expires_at`),
  while a chosen quote is good for 30 days from the choice, and the customer can reach that quote
  only through the estimate link (its own token is given to nobody). A choice on day 25 left the
  quote unreachable from day 30.
- **The rule, in one place** (`private.chosen_quote_read_until(valid_until)` = good-until + 30
  days): when a choice creates the quote, the estimate link's `expires_at` moves out to the end of
  that day, Europe/Dublin (never earlier than it was). Links chosen on before were moved once by
  the migration. Nothing else changes: an unanswered estimate link still expires 30 days after
  sending; withdrawing or revising still closes it; the link already holds its final answer, so no
  new answer can be given (`conflict` with the stored one).
- **What the customer's reads return in the extended window:** exactly what they return on a live
  link. `public-estimate`: the landing with `response` (`answer: 'chose'`, `optionKey`) and the
  `quote` notice. `public-estimate-view`: the estimate, `presentation`, `options`, `depositRule`,
  `response`, `quote`, and `earlierResponse` where it applies. `public-quote { estimateToken }`:
  status `quote` with the price, the scope, `origin: 'customer_choice'`, `option`, `deposit`,
  `depositRule` and `response` (`accepted`) **until 30 days after good-until**, not only until
  good-until: a quote the customer chose does not read as `expired` in that window. After it, the
  link expires and reads `not_available` (with `answered` and the contact, round 13d). The `link`
  preview keeps working in the window. Hand-sent quotes are unchanged: they read `expired` after
  good-until.
- **For the app builder:** no new fields. Show the chosen quote read-only from `public-quote
{ estimateToken }` whenever it answers `quote`; the good-until date may be in the past in this
  window (say so rather than hide the quote).

### The payment plan (round 17)

Chris, 2026-12-09 (vault `q3-estimates-three-options-brief` v1.5.0, "Payment plan on the quote");
migration `20261209160000_payment_plan`. Options estimates only; hand-sent quotes and Q3's own
estimates are unchanged.

- **Publish** (`PublishWithOptionsRequestSchema`): optional `jobWeeks`, the job's length as the
  tradesman says it, 0.5 to 104 in half weeks (null or absent: 4 weeks or less). It is not shown to
  the customer.
- **The rule** (`paymentPlan(priceCents, depositCents, jobWeeks)` in `src/lib/pricing`, version
  `deposit-halfway-hold5-over-4-weeks-v1`): over 4 weeks, `deposit`; `halfway` = half of (price
  minus the deposit minus 5% of the price), half-up to the cent; `completion` = the remainder, so the
  lines always add up to the price. 4 weeks or less: `deposit`, then `balance`. A zero line is left
  out (no `deposit` line at 0%); a deposit of 95% or more leaves nothing for a halfway payment, so
  the plan is `deposit` and `balance`. Output is `{ version, lines: [{ key, cents }] }` with keys
  `deposit`, `halfway`, `completion`, `balance`; no words (the app owns them).
- **Stored** with the version's options (`options.jobWeeks`, `items[].plan`, beside the deposit
  rule), immutable, and copied to the automatic quote (`quote_versions.payment_plan`, by a trigger
  when `choose_option` inserts it). Versions and quotes from before have no plan.
- **Returned** (null when there is none): the trader's `estimate_version_options` rows
  (`items[].plan`, `jobWeeks`) and `quote_versions.payment_plan`; `public-estimate-view`
  `options[].plan`; `public-estimate-choose` `quote.plan`; `public-quote` `paymentPlan`.
- Worked examples: €10,000 at 10% over 6 weeks gives 1,000 / 4,250 / 4,750; at 3 weeks 1,000 /
  9,000; €4,650 with €1,200 materials at 6 weeks 1,200 / 1,608.75 / 1,841.25; €10,000 at 0% over 6
  weeks 4,750 / 5,250 (no deposit line); €4,650 with €1,234.57 materials at 6 weeks 1,234.57 /
  1,591.47 / 1,823.96.

### For the app builder (round 17, plan)

- Send `jobWeeks` with an options publish (half weeks); preview with `buildEstimateOptions(...,
{ rule, materialsCents, jobWeeks })`, whose `items[].plan` is what the server stores.
- Read `plan` / `paymentPlan`; with null (older versions and quotes, hand quotes) keep today's
  deposit-only behaviour. Print words per key: `deposit` "Deposit to get a start date",
  `halfway` "Halfway through the job", `completion` and `balance` "When the job is finished" (the
  brief's wording); an unknown key reads as a plain amount.

### The level at the last top-up (round 17)

`credit_summary` adds `lastTopUp` (migration `20261209180000_last_top_up`, `private.last_top_up`):
`null` before any top-up, else `{ at, estimatesCoveredAfter, freeLeftAfter, availableMicrosAfter }`.

- The top-up is the latest `purchase` in the ledger; its credit is that purchase and the bonus
  written with it (the founding bonus, in the same transaction). `at` is when it was credited.
- `availableMicrosAfter` is the available credit straight after those rows (every earlier row,
  holds included, plus the top-up). `freeLeftAfter` is the free estimates still left then (the
  allowance less the estimates sent free before it). `estimatesCoveredAfter` = `freeLeftAfter` +
  `availableMicrosAfter` divided by today's price per estimate, as `estimatesCovered` divides.
  Unlike `estimatesCovered` it includes the free ones: compare it with `freeDraftsRemaining +
estimatesCovered`.
- It is a record of that moment: later holds, charges and adjustments do not change it. The
  ledger has no refund event; a manual adjustment after a top-up is not folded back in, so the
  ring should be capped at full.

## Push notifications (round 17)

Vault `q3-estimates-push-brief`; migration `20261209200000_push`. Standard web push (VAPID, RFC
8292; aes128gcm, RFC 8291) from the functions with WebCrypto only, through the phone's own push
service. Email is unchanged; a push is extra.

- **Subscriptions** (`public.push_subscriptions`): one row per browser endpoint, owned by the user
  who saved it (a phone that changes hands moves to its new user). The owner reads his own rows
  (`id, endpoint, user_agent, created_at, last_sent_at, last_status`; not the keys); nobody writes
  them directly. Endpoints are accepted only on the push services' hosts (`fcm.googleapis.com`,
  `*.push.apple.com`, `updates.push.services.mozilla.com`, `*.notify.windows.com`), https only.
- **Subscribe** (signed in): RPC `save_push_subscription(p_endpoint, p_p256dh, p_auth,
p_user_agent default null) returns uuid` with the values of the browser's
  `PushSubscription.toJSON()` (`endpoint`, `keys.p256dh`, `keys.auth`, base64url). Saving again
  updates the row. Subscribe in the app with `applicationServerKey` = `VITE_VAPID_PUBLIC_KEY`.
- **Unsubscribe**: RPC `remove_push_subscription(p_endpoint) returns integer`, and the app calls
  `subscription.unsubscribe()` itself.
- **What sends one** (after the customer's action has been answered, never delaying it; each event
  at most once, `private.push_events`): the first view of an estimate link (only while the first
  view is under ten minutes old), an answer to an estimate (`wants_quote`, `declined`, `chose`),
  and an answer to a quote (`accepted`, `declined`). Q3's own estimates push to the staff member
  who sent them, the same way.
- **Payload** (JSON, encrypted): `{ title, body, estimateId, url }`; `url` is
  `/#/estimates/<estimateId>`, the job screen. Titles (`PUSH_COPY`,
  `supabase/functions/_shared/push.ts`): "Aoife opened your estimate", "Aoife would like a quote",
  "Aoife said no to your estimate", "Aoife chose Upgraded: €10,000", "Aoife accepted your quote:
  €9,800", "Aoife said no to your quote", else "Aoife answered"; `body` is the job title (or "Open
  the job"). Only the first name (else "Your customer"); no surname or contact.
- **Results**: a 404 or 410 from the push service removes the subscription; any other status is
  kept in `last_status` (and `last_sent_at` on success).
- **Keys** (functions env): `Q3E_VAPID_PUBLIC_KEY` (base64url raw uncompressed P-256 public key,
  65 bytes, 87 characters), `Q3E_VAPID_PRIVATE_KEY` (base64url raw private scalar, 32 bytes, 43
  characters), `Q3E_VAPID_SUBJECT` (`mailto:` or `https:`), exactly as `npx web-push
generate-vapid-keys` prints the first two. Any unset or malformed: nothing is claimed or sent.

### For the app builder (round 17, push)

- Register the service worker's `push` handler to show `title` and `body` (tag by `estimateId`)
  and its `notificationclick` to open `url` in the app (focus an open window if there is one).
- Turn on: `Notification.requestPermission()` after his tap, then
  `registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })`, then
  `save_push_subscription` with the subscription's endpoint and keys. Turn off:
  `remove_push_subscription(endpoint)` and `subscription.unsubscribe()`. "On" for this phone means
  its endpoint is among his `push_subscriptions` rows.
- A payload field this build does not know is ignored; without `url`, open Home.

## Email me a copy (round 20)

Vault `q3-estimates-three-options-brief` v1.6.0, "Email me a copy", and `q3-ux-review-10`
mock panels 3 and 4. Migration `20261209220000_quote_email`.

### `public-quote-email` (anon key)

- **Request** (`PublicQuoteEmailRequestSchema`): `{ token, email }` (the quote's own token) or
  `{ estimateToken, email }` (the estimate token a quote was chosen on, as `public-quote` takes).
  `email`: one address, at most 254 characters, no spaces, quotes, angle brackets or line breaks.
- **200** `{ status: 'sent', maskedEmail }`, e.g. `"a••••@gmail.com"` (first letter, four dots,
  the domain): the relay accepted the message.
- **Errors:** `400 bad_email` (the address is not usable); `200 not_available` (unknown,
  withdrawn or replaced link, or a quote the page cannot show, including an expired one; a chosen
  quote reads in its extended window as the page does); `409 email_limit` (3 sends for this link
  already); `422 email_not_sent` (the relay refused it, for example a 550, or mail is not set up;
  nothing was sent, so do not say "Sent"); `429 rate_limited` (20 an hour per hashed address);
  `400 bad_request`.
- **The email** is built on the server from the stored quote, never from what the client sends:
  from "<Business name> via Q3" on the stack's sender address; Reply-To the business email as
  sent on the quote when there is one (else none, and the phone is in the body); subject "Your
  quote from <Business>: <job>". Plain text with a simple HTML twin (everything escaped): "Here is
  your quote Q-0001 from <Business>.", the job and option, the price and VAT line, "Good until Fri
  8 Jan 2027", the deposit sentence as the page words it (percent: "A 10% deposit of €1,000 is
  required to get a start date. <Business> will be in touch to arrange it."; materials: "A deposit
  of €1,200 is required …"; zero: "<Business> will be in touch to agree a start date."; none on a
  hand-sent quote), "How you'd pay" with the plan's lines when there is a plan ("Deposit to get a
  start date", "Halfway through the job", "When the job is finished"), What's included, Not
  included, "<Option> means" with its points, the note, "See it online:" with the e.q3interiors.ie
  link of the token used, and the tradesman's name, phone and email. Words in
  `supabase/functions/_shared/quote-copy-email.ts` (`COPY_EMAIL`).
- **The address** is used for that one send and never stored or logged; a refusal is logged with
  addresses cut to their domain. The count per link (`private.quote_email_sends`) holds the link and
  the time only; a send the relay refuses still counts (it guards the relay), a refusal before
  sending (bad address, unavailable) does not. An updated quote is a new link with its own three. Header-safe: line breaks and control characters in the business name or job title
  become spaces, and the address and Reply-To must be plain addresses.
- Nothing goes to the tradesman (no email, no push).

### For the app builder (round 20)

- "Email me a copy" calls `public-quote-email` with the same token form the page read the quote
  with. On `sent`, show "Sent to <maskedEmail>." and the spam-folder line; on `email_limit`, say
  this quote has already been emailed the most times allowed; on `bad_email`, keep the field and
  say the address does not look right; on `email_not_sent`, say it could not be sent and offer
  Share; `not_available` as the page does.
- Import `PublicQuoteEmailRequestSchema`, `PublicQuoteEmailResponseSchema`, `QUOTE_EMAIL_LIMIT`
  from `src/lib/estimate`. New error codes: `bad_email`, `email_limit`, `email_not_sent`.

## No 502 or 504 with a code (round 20 fix)

Cloudflare, in front of `api.chrisquinn.ie`, replaces an origin 502 or 504 with its own HTML page
without the CORS headers, so the browser sees a network failure and the app says "check your
connection" instead of reading the code. A function never answers 502, 504 or 52x with a code the
app reads; the app reads the `error` code, never the status, so moving a status is safe.

- **Changed:** `public-quote-email` `email_not_sent` 502 → **422**; `process` `ai_failed` 502 →
  **422** (the app sends `ai_failed` to Review, but a network failure keeps him on the screen, so
  the 502 was taking the wrong path); `checkout` `server_error` on a Stripe failure 502 → **500**
  (the same code as any unexpected failure).
- **Left:** `house-status` and `enquiry-prefill` `bridge_unavailable` **503**: Cloudflare passes an
  origin 503 through, and the app treats `bridge_unavailable` and a dropped connection the same way
  (it carries on), so nothing would change either way. `server_error` **500** everywhere: passed
  through, and the app's fallback for anything it cannot read is `server_error` anyway.
  `stripe-webhook` 500: Stripe reads only the status (and retries), not a browser.

## Deposit taken and start date (round 21)

Vault `q3-estimates-three-options-brief` v1.7.0, "Deposit taken and start date (slice 3)".
Migration `20261210100000_job_progress`.

- **Where it is kept:** `private.quote_progress`, one row per quote version (`quote_version_id`,
  `deposit_taken_on date`, `start_date date`, `updated_at`), beside the immutable version, never
  in it. It belongs to the version the customer agreed to: the deposit line names that quote's
  amount, and an updated quote replaces the agreement and is accepted again. So an updated quote
  starts with neither; the tradesman marks them again once it is accepted (the earlier version
  keeps its row, unread). No API role can read or write the table; the RPCs and reads below can.
- **Agreed** means the job's latest quote version has an `accepted` answer on one of its links: a
  customer's choice among options (always accepted) or a hand-sent quote he accepted.

### RPCs (signed in, owner only, by estimate; they act on the job's latest quote version)

Each returns jsonb `{ result, deposit_taken_on, start_date }` (dates `YYYY-MM-DD`, or null);
`result` is `ok`, or a refusal with the dates as they stand:

- `mark_deposit_taken(p_estimate_id uuid)`: sets `deposit_taken_on` to today (Dublin); marking it
  again keeps the first date. Refused: `no_quote` (not his, or no quote), `not_agreed`,
  `no_deposit` (the quote's deposit is null or zero; hand-sent quotes have none).
- `unmark_deposit_taken(p_estimate_id uuid)`: clears it ("Not taken after all"). Refused: `no_quote`.
- `set_start_date(p_estimate_id uuid, p_start_date date)`: sets or changes it; `null` clears it.
  Refused: `no_quote`, `not_agreed`, `past_date` (before today, Dublin; clearing is always allowed).

No email, push or notice goes to anyone when these change. Q3's own estimates are unchanged: they
can never have a quote (`quote-publish` refuses house), so a house member calling these gets
`no_quote` and nothing is written.

### Reads (plain dates, no wording)

- `quote_summaries()` adds `deposit_taken_on` and `start_date` (date or null).
- `public-quote` (by `token`, or by `estimateToken`, which is the chosen path the customer's
  estimate link reads after choosing) adds `depositTakenOn` and `startDate` (`YYYY-MM-DD` or null)
  beside `deposit` on `status: 'quote'`. `public-estimate-choose`'s answer is always before either
  can be set, so it does not carry them; a reopened link reads them from `public-quote`.
- `public-quote-email` adds, when set, after the deposit and plan: "<Business> has marked your
  deposit of €1,000 as received on 9 Dec." and "Start date: Mon 12 Jan 2027."

### For the app builder (round 21)

- `QuoteSummaryRowSchema` and `PublicQuoteResponseSchema` carry the new fields as optional and
  nullable (an older server sends neither). `JobProgressResultSchema` parses the RPCs' answer
  (`result` open: an unknown refusal reads as not done).
- The words are the app's ("Mark deposit taken", the confirm, "Not taken after all", "Starts Mon
  12 Jan", the customer's two lines); the email's two lines are above.

## States

`ESTIMATE_STATES` (`src/lib/estimate/state.ts`, mirrored by `private.next_state` in SQL):

| State       | Label (`STATE_LABELS`) | Reached by                                                                           |
| ----------- | ---------------------- | ------------------------------------------------------------------------------------ |
| `draft`     | Draft                  | creation                                                                             |
| `ready`     | Ready to send          | derived: a draft that passes `canPublish` (not stored)                               |
| `published` | Link created           | `publish` (also every later revision)                                                |
| `reserved`  | Link created           | `publish` when paid usage is held (round 2)                                          |
| `shared`    | Sent, not yet viewed   | `mark_estimate_shared`                                                               |
| `evidenced` | Viewed by customer     | the customer's tap                                                                   |
| `settled`   | Viewed by customer     | the customer's tap, when it settled a hold (round 2)                                 |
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
3. (round 2) `stripe-webhook`: no JWT (needs the router exemption, see "Server configuration");
   refuses anything without a valid Stripe signature on the raw body, before parsing it.
4. (round 2) `cleanup`: reachable with the anon key but answers 404 unless the request carries the
   database's cron secret and no forwarding headers, so in practice only pg_cron inside the stack.
5. The auth endpoints for sign-in (the app builder's).
6. (round 12) `link`: no key (in `FUNCTIONS_PUBLIC`), GET and HEAD only, answers the preview page
   or picture for a token (the sender's name and logo or initials, which the landing already shows
   before the tap) and the neutral answer for anything else; rate limited as `public-estimate`.
7. (round 13) `public-estimate-respond`: the anon key and a valid, viewed, current token; stores
   one answer per link (`wants_quote` or `declined`, an optional cleaned message of at most 500);
   rate limited (30 an hour per hashed address); no money effect.
8. (round 14) `public-quote` and `public-quote-respond`: the anon key and a valid quote token (or
   the estimate's own live token); read a quote (the first read is its view) and answer it once;
   rate limited; no money effect. The `link` preview also answers quote tokens, without a price.
9. (round 15) `public-estimate-choose`: the anon key and a viewed, current options estimate
   token; one final choice per link, which may create one quote at a stored price; rate limited;
   no money effect.

Anon has no table, view or RPC access (proven by `supabase/tests/*.sql`). The trader functions verify the user with GoTrue on every call.

## Server configuration

Function environment (infra repo, `docker-compose.q3-estimates.yml`, from pass):

| Variable                    | Needed for                                   | Without it                            |
| --------------------------- | -------------------------------------------- | ------------------------------------- |
| `Q3E_ANTHROPIC_API_KEY`     | extraction                                   | `process` answers `ai_not_configured` |
| `Q3E_EXTRACT_MODEL`         | optional; default `claude-haiku-5-5`         | default                               |
| `Q3E_AUDIO_ENABLED`         | (round 2) `true` turns audio on              | off: `audio_not_available`            |
| `Q3E_TRANSCRIBE_PROVIDER`   | optional; `deepgram` (the only one built)    | `deepgram`                            |
| `Q3E_TRANSCRIBE_API_KEY`    | transcription (audio only)                   | audio answers `ai_not_configured`     |
| `Q3E_TRANSCRIBE_MODEL`      | optional; default `nova-3`                   | default                               |
| `Q3E_ADDRESS_SECRET`        | keys the address hash for public rate limits | falls back to the service key         |
| `Q3E_SALES_ENABLED`         | (round 2) `true` opens checkout              | off: `payments_not_configured`        |
| `Q3E_STRIPE_SECRET_KEY`     | (round 2) creating Checkout Sessions         | `payments_not_configured`             |
| `Q3E_STRIPE_WEBHOOK_SECRET` | (round 2) verifying webhook signatures       | every webhook refused (400)           |

Also (round 2): the functions router must let `stripe-webhook` through without a Supabase JWT
(as the q3-interiors stack does with `FUNCTIONS_PUBLIC`), and `scripts/cron-key.sh` stores the
anon key in Vault once so the `q3e-cleanup` job can call `cleanup` (done on 2026-11-30).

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

## Credits (round 2, repriced in round 5)

Everything is in **micro-euro** (1 EUR = 1,000,000). Show amounts with `formatMicros` (rounded
half-up to the cent, for display only); never do arithmetic on the rounded figure.

### The model (round 5: €1 per delivered estimate)

- **Price**: €1.00 per delivered estimate, charged once, when the customer first taps "View
  estimate" (owner's decision, 2026-11-30; tariff `v1-flat-eur1`, approved). One charge per
  estimate, not per version: revisions and re-sends of an estimate already charged are free.
- **Readings cost nothing**: reading notes needs no balance and is never charged to the trader.
  `ai_usage` still records tokens and our actual cost; `billable_micros` is 0.
- **Free allowance**: the first 3 estimates **sent** per account are free (whether or not the AI
  read them). The footing is decided at an estimate's first publish and kept for good
  (`estimates.billing`: `free`, `paid` or `house`). Estimates already sent before round 5 were
  marked free in the order they were sent, so no account lost or doubled its allowance.
- **Hold, settle, release**: publishing a paid estimate not yet charged holds €1 (not a debit);
  `402 insufficient_balance` when the available balance is under €1 (nothing is published). A
  revision before any view releases the earlier hold and holds again (one hold carried forward).
  The first view settles it, once. Revoke or expiry of an unviewed link releases it; re-sending
  holds again. No debit for drafts, readings, previews, share initiation or unviewed links.
- **Founding pack**: €10.00 paid buys €10 of credit; the first paid purchase on an account adds a
  €10 bonus, once ever: 20 estimates. Credit arrives only from the verified Stripe webhook.
- **House members** pay nothing and use no allowance.
- **Ledger** (`credit_ledger`, append-only): `purchase`, `bonus`, `reserve`, `release`, `settle`,
  `adjustment`, each once per idempotency key. balance = purchase + bonus + adjustment − settle;
  reserved = reserve − release − settle; available = balance − reserved; neither below zero.

### Limits (disclose these to traders)

| Limit                    | Value                                         |
| ------------------------ | --------------------------------------------- |
| Free estimates           | the first 3 sent per account                  |
| Price                    | €1.00 per delivered estimate, charged once    |
| Readings per estimate    | 3 live (pending or succeeded)                 |
| Readings per hour        | 10                                            |
| Readings per day         | 30 (rolling 24 hours)                         |
| New estimates sent a day | 50 (rolling 24 hours; revisions do not count) |
| Checkout attempts        | 10 an hour                                    |
| Link expiry              | 30 days unviewed, then the hold is released   |

### RPC `credit_summary() returns jsonb` (signed in)

Parse with `CreditSummarySchema`: `{ balanceMicros, reservedMicros, availableMicros,
freeDraftLimit, freeDraftsRemaining, freeAllowanceApplies, tariffVersion, tariffApproved,
salesEnabled, pricePerEstimateMicros, estimatesCovered, estimates: [...] }`.

- `freeDraftsRemaining`: free estimates left to **send** (round 5; was free readings).
- `pricePerEstimateMicros` (round 5): 1,000,000. `estimatesCovered` (round 5): whole estimates
  the available balance covers (null if the price were 0). Say "20 estimates", not euro sums.
- `estimates` (round 5: every estimate, newest first, up to 200): `{ estimateId, free, billing,
charge, reservedMicros, settledMicros, usageMicros, unbilledMicros, operations }`. `charge` is
  `not_sent`, `free`, `house`, `held` (say "This estimate: €1.00, charged when your customer
  opens it"), `charged`, or `not_held` (sent, hold released by revoke or expiry); treat anything
  else as unknown. `reservedMicros` and `settledMicros` are the estimate's €1 held or charged;
  `usageMicros` and `unbilledMicros` are 0 under the flat price.
- `salesEnabled` (round 4): true only when the functions have the Stripe secret key, the webhook
  secret and `Q3E_SALES_ENABLED=true`; hide "Add €10" when false or absent. The functions report
  it into `private.service_flags` every 5 minutes (pg_cron) and on every `checkout` and
  `stripe-webhook` call; a report older than 15 minutes reads as false. `CreditSummarySchema`
  passes it through untyped.

### `checkout` (signed in)

Request `CheckoutRequestSchema` `{ product?: 'founding_pack' }` (no amount: the price is fixed on
the server). The Stripe page offers cards only (`allowed_payment_method_types[0]=card`; Apple Pay
and Google Pay are card wallets and stay on), so no Klarna, Revolut Pay, MB WAY or bank methods.
Checkout also stays closed (`payments_not_configured`) without the webhook secret. Response `CheckoutResponseSchema`:

- `{ status: 'checkout_created', orderId, url }`: open `url` (Stripe's hosted page). Stripe returns
  the trader to `https://est.q3interiors.ie/#/credits?checkout=success` or `?checkout=cancelled`;
  the credit appears when the webhook lands (poll `credit_summary` for a few seconds), never from
  the redirect itself.
- `{ status: 'payments_not_configured' }`: sales are off (the live state until Stripe keys exist
  and `Q3E_SALES_ENABLED=true`). Hide or disable top-up.

`429 rate_limited` after 10 attempts an hour.

### `stripe-webhook` (Stripe only)

Not for the app. Register `https://api.chrisquinn.ie/q3-estimates/functions/v1/stripe-webhook` in
Stripe as a snapshot endpoint for `checkout.session.completed`,
`checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed` and
`checkout.session.expired`.

## House mode (round 3)

Q3 Interiors staff (today, one person) send estimates as Q3 Interiors, optionally tied to an
enquiry in the staff console. Who is staff is the booking system's answer, never a setting here.

### Knowing the user is a house member

Call `house-status` (POST, signed in, empty body) after sign-in and then at most every few hours.
Parse with `HouseStatusResponseSchema`:

- `{ status: 'house', house: { name, phone, email }, confirmedAt, stale }`: a house member. `stale`
  is true when the booking system could not be asked and the last answer (under 24 hours old)
  stands. The server asks the booking system at most hourly, with the email the sign-in code
  proved (never anything from the request).
- `{ status: 'not_house' }`: an ordinary trader (also: the booking system has not confirmed them
  for 24 hours, or it is not configured).

`is_house_member()` (RPC, boolean) and a select on `house_members` (the member's own row) give the
same answer from the database.

### What changes for a house member

- **No business setup.** They need no `businesses` row; skip `/#/setup`. Build the sender with
  `houseIdentity(house)` (the house name and contact, `taxMode: 'included'`) and pass it to
  `canPublish` with `asHouseEstimate(estimate)` (the server forces "VAT included", and since round
  11 that adds 13.5% to a detailed price). They cannot
  edit the house details anywhere.
- **Branding.** The snapshot carries `house: true` and the house name and contact; `logoUrl` is
  null. Show the bundled Q3 Interiors wordmark (`public/brand/`) when `house` is true, on the
  preview, the landing (`public-estimate` also returns `house: true`) and the customer page.
- **No charge.** No free-allowance counting, no reservation, no settlement, no ledger rows.
  `ai_usage` rows are `free` with `free_reason: 'house'` (cost still recorded). `publish` returns
  `reservedMicros: 0`. Daily operation caps still apply. Hide the balance and top-up.

### Starting from an enquiry

The console's "Write the estimate" opens `est.q3interiors.ie/#/new?enquiry=<id>`.

1. Call `enquiry-prefill` (POST, house members only) with `EnquiryPrefillRequestSchema`
   `{ enquiryId }`. Answers: `200 { status: 'prefill', enquiry }` (`EnquiryPrefillSchema`:
   `customerName`, `area`, `projectType`, `description`, `phone`, `email`, each may be null);
   `403 not_house_member`; `404 not_found` (no such enquiry); `503 bridge_unavailable` (the booking
   system cannot be reached: let them carry on without the prefill). Nothing is stored server-side.
2. Create the estimate with `enquiry_ref` set to the id (only a house member may, and only at
   creation; a trader's insert with it is refused), and prefill what the trader keeps: customer
   name and contact, the notes box, the title.
3. A staff estimate without an enquiry is allowed (a walk-in or a phone call).

### Back to the console, and the customer's next step

For an estimate with `enquiry_ref`, the backend tells the console, never blocking the trader or
the customer: `sent` on each published version (version, range, VAT label, status link), `viewed`
on the customer's first view, `withdrawn` on revoke. These are written in the same transaction as
the action and delivered at once if the booking system is up, else retried every 5 minutes with
back-off; a repeat changes nothing.

The customer page of an enquiry-linked house estimate ends with
`estimate.nextStep: { label: 'Get my quote', url }` from `public-estimate-view` (show it as the
last action). It is **stored beside the version, not inside the immutable snapshot**: the
booking system mints the link when it receives `sent` (its contract), which happens after the
version is written, and possibly later if it is unreachable. The `sent` delivery stores it, and a
`next_step` outbox row re-sends `sent` (a no-op there) until it is stored; until then `nextStep`
is absent. Only `https://book.q3interiors.ie/...` links are ever stored or served.

### Contract additions (round 3)

- Functions `house-status`, `enquiry-prefill`; RPC `is_house_member()`; table `house_members`.
- Error codes `not_house_member` (403), `bridge_unavailable` (503).
- `PublicSnapshot.house`, `PublicSnapshot.nextStep` (served, not stored), `PublicLanding.house`.
- `estimates.notes`, `suggested_figures`, `enquiry_ref`; `ai_usage.free_reason`.
- Exports: `HouseStatusResponseSchema`, `EnquiryPrefillRequestSchema`, `EnquiryPrefillSchema`,
  `EnquiryPrefillResponseSchema`, `houseIdentity`, `HOUSE_TAX_MODE`, `isNextStepUrl`, `House`.

The anon-reachable list is unchanged: the two new functions need a signed-in user.

### Server configuration (round 3)

`Q3E_BRIDGE_URL`, `Q3E_BRIDGE_SECRET`, `Q3E_BRIDGE_ANON_KEY`: the booking system's
`estimates-bridge`. Without them `house-status` answers `not_house` and `enquiry-prefill` 503.
The bridge is called as documented in q3-interiors `docs/estimates-bridge.md`: `POST { action,
... }` with snake_case fields, `x-q3-bridge-secret`, `apikey` and `Authorization: Bearer <anon
key>`, and no Origin.

| action            | sent                                                                                                                        | read back                                                                                                                                                         |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `staff_check`     | `email`                                                                                                                     | `staff`, and `house { name, phone, email }` for staff                                                                                                             |
| `enquiry_prefill` | `enquiry_id`, `staff_email`                                                                                                 | `customer_name`, `where`, `project_type`, `summary`, `phone`, `email` (mapped to `EnquiryPrefillSchema`: `area` and `description`); 404 when unknown or not staff |
| `estimate_event`  | `enquiry_id`, `staff_email`, `kind`, `estimate_id`, `version`, `low_cents` and `high_cents` (for `sent`), `vat_label`, `at` | 2xx; `quote_request_url` on `sent` (stored as the next step)                                                                                                      |

A 404 or 400 from `estimate_event` (no longer staff, unknown enquiry, a range it rejects) is not
retried; anything else is, with back-off. Answers that cannot be read count as failures, never as
"staff".

Since round 11, `low_cents` and `high_cents` for a house estimate priced in detail include 13.5%
VAT (house estimates are always "VAT included"), and `vat_label` stays "VAT included", so the
booking side reads them as before; nothing there needs to change. A single price is sent as typed.

## Trader profile and admin list (round 6)

What we learn about each tradesman (vault `q3-estimates-trader-profile-brief`), in three layers:
asked at setup, asked later (optional), worked out (never asked). Lines held: Q3 never sees a
trader's costs, daily pay, margin, prices or pricing inputs, estimate text, or his customers'
names or contacts; self-declared answers are returned as given, never as checked; contact only
where the trader ticked.

All fixed lists live in **`src/lib/profile`** (import from `@/lib/profile`): `TRADES` (20 plus
`other` with `trade_other` text), `COUNTIES` (the 26 of Ireland and the 6 of Northern Ireland),
`YEARS_TRADING_BANDS`, `TEAM_SIZE_BANDS`, `BUSINESS_TYPES`, `JOB_SIZE_BANDS`, `HEARD_FROM` (plus
`other` with `heard_from_other`), `JOB_KINDS`, each `{ key, label }`. `labelFor(list, key)` shows a
key a newer release added as the key itself. The database checks the key shape
(`[a-z0-9_]{1,40}`), not list membership, so a list can grow without a migration.

### `trader_profiles` (the trader's own row: select, insert, update)

One row per trader account (house members cannot create one). Write with
`TraderProfileWriteSchema`; read with `TraderProfileRowSchema`.

| Column                                                                   | Writable | Notes                                                                         |
| ------------------------------------------------------------------------ | -------- | ----------------------------------------------------------------------------- |
| `trades`, `counties`                                                     | yes      | text arrays of keys; required by the app at setup (at least one of each)      |
| `trade_other`, `heard_from_other`                                        | yes      | up to 80 characters                                                           |
| `years_trading_band`, `team_size_band`, `business_type`, `job_size_band` | yes      | keys from the lists                                                           |
| `vat_registered`, `insured`                                              | yes      | self-declared yes/no                                                          |
| `registrations`                                                          | yes      | up to 200 characters, self-declared                                           |
| `website`                                                                | yes      | `https://` only, up to 200 characters                                         |
| `heard_from`                                                             | yes      | key                                                                           |
| `q3_work_interest`                                                       | yes      | "Tell me about work through Q3 Interiors." Off by default; optional page only |
| `product_emails`                                                         | yes      | "Email me about new features." Off by default                                 |
| `q3_work_interest_at`, `product_emails_at`                               | no       | set by the database when a tick turns on, cleared when it turns off           |
| `profile_complete`                                                       | no       | true with at least one trade and one county (setup done)                      |
| `completed_at`                                                           | no       | the first time `profile_complete` became true                                 |

Accounts set up before round 6 simply have no row: treat that as "setup asks for trades and
counties" (`profileComplete(row)` is false). Offer "About your business" after the first estimate
is sent and always in Settings; it never blocks the tool.

### Sign-up attribution

On the landing page, call `captureAttribution(location.href, document.referrer, new Date())` and
keep the result (for example in sessionStorage). At the first sign-in, send it once with the RPC
`record_signup_attribution(p_utm_source, p_utm_medium, p_utm_campaign, p_utm_content,
p_referrer_host, p_landing_path, p_first_seen)`. The first call per account is stored (returns
`true`); every later call is ignored (`false`). Only the referrer's host is kept, never the full
referrer; campaign tags allow `A-Z a-z 0-9 space . _ ~ + -` up to 100 characters; anything else
is refused (`23514`) and nothing is stored, so send what `captureAttribution` produced (it drops
unsafe values). The trader can read their own row in `signup_attribution`.

### Admins

`house-status` adds `admin` (boolean) for house members: true when the booking system marks the
staff member as an admin (`house_members.is_admin`; absent means false). Only admins may open the
list.

### RPC `admin_traders(...)` (house admins only)

Parameters: `p_trade` (a trade key), `p_county` (a county key), `p_interest` (true: only those who
ticked work interest), `p_paying` (true: has topped up; false: never), `p_sort` (`last_active`,
the default, or `estimates_sent`), `p_limit` (1 to 100, default 50), `p_offset`. Anyone but an
active house admin gets `42501` (also anon). Read with `readAdminTraders`
(`AdminTraderRowSchema`, loose). Every row is a non-house account with a business or a profile.

Returned, exactly:

| Field                                                                                                                                                                                                    | What                                                                          |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `trader_id`                                                                                                                                                                                              | opaque account id (for paging and keys)                                       |
| `business_name`                                                                                                                                                                                          | the name on their estimates                                                   |
| `trades`, `trade_other`, `counties`, `years_trading_band`, `team_size_band`, `business_type`, `vat_registered`, `insured`, `registrations`, `job_size_band`, `website`, `heard_from`, `heard_from_other` | the profile answers as given (self-declared)                                  |
| `q3_work_interest`, `q3_work_interest_at`, `product_emails`, `product_emails_at`, `profile_complete`                                                                                                     | the ticks and when                                                            |
| `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `referrer_host`, `landing_path`                                                                                                               | where the sign-up came from                                                   |
| `signed_up_at`, `last_active_at`                                                                                                                                                                         | account created; latest of sign-in, estimate edit, reading                    |
| `estimates_sent`, `opened_pct`                                                                                                                                                                           | estimates sent; the share of them a customer opened (null when none sent)     |
| `paying`, `topups`                                                                                                                                                                                       | has topped up; number of top-ups                                              |
| `job_kinds`                                                                                                                                                                                              | up to 3 kinds from sent estimates' titles, most common first (`JOB_KINDS`)    |
| `usual_size_band`                                                                                                                                                                                        | the median sent estimate's central price as a band (`JOB_SIZE_BANDS`)         |
| `contact_email`                                                                                                                                                                                          | the business email from their setup, **only if** either tick is on, else null |
| `contact_phone`                                                                                                                                                                                          | the business phone, **only if** the work-interest tick is on, else null       |
| `total_count`                                                                                                                                                                                            | rows matching the filters, for paging                                         |

Never returned: costs, daily pay, margin, pricing inputs, exact prices, estimate titles or text,
customer names or contacts, or the sign-in email. Job kinds come from a fixed keyword map over the
titles inside the database (bathroom, kitchen, extension, attic, roofing, windows and doors,
electrical, plumbing, tiling, flooring, painting, garden, other); no AI call.
