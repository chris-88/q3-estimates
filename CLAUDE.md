# CLAUDE.md

Guidance for the development agent working on this project. Read this fully before making changes, and treat the **Definition of Done** as the bar for every task.

## What this is

Q3 Estimates is a voice-first estimating tool for sole traders in any trade, sold under the Q3 Interiors brand: talk through a site visit (dictated with the phone keyboard's microphone) or type it, check an editable scope and price, and send a branded estimate link. Usage is paid for with prepaid credits. It is multi-tenant: each trader sees only their own data. A mobile-first installable web app (PWA).

The briefs live in the vault at `~/vault/cards/canonical/q3/` (`q3-estimates-developer-brief`, `q3-estimates-product-overview`); read them before building a feature. The sister app is `~/code/q3-interiors` (same brand, same self-hosted pattern). Phases 1 to 3 (client side) are built: landing, sign-in by emailed code, business setup, dictating or typing a job, review and pricing, preview and send, the customer page and history. Credits screens are built against the credits contract (top-ups stay off until Stripe is configured). The backend contract is `docs/backend.md`.

| Concern            | Choice                                                                                                                                                                     |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Build              | Vite + React + TypeScript (strict, `noUncheckedIndexedAccess`, no `any`)                                                                                                   |
| Styling / UI       | Tailwind CSS v4 (`@tailwindcss/vite`) + shadcn/ui (Base UI); `components.json` is set up, run `npx shadcn@latest add <component>`                                          |
| Routing            | React Router, `HashRouter` (GitHub Pages cannot serve deep links)                                                                                                          |
| Server state       | TanStack Query; Supabase reads/writes through hooks in `src/api/`                                                                                                          |
| Validation / forms | Zod + React Hook Form                                                                                                                                                      |
| Backend            | Self-hosted Supabase stack `q3-estimates` (`~/code/infra/stacks/q3-estimates`), public URL `https://api.chrisquinn.ie/q3-estimates`, local gateway `http://localhost:8004` |
| Tests              | Vitest + Testing Library; Playwright when e2e is warranted                                                                                                                 |
| Lint / format      | oxlint (`jsx-a11y`), Prettier with `prettier-plugin-tailwindcss`                                                                                                           |
| Hosting            | GitHub Pages via GitHub Actions on push to `main`: `https://est.q3interiors.ie` (DNS-only CNAME to `chris-88.github.io`)                                                   |
| PWA                | `public/manifest.webmanifest`, `src/pwa.ts`, and `scripts/pwa-files.cjs` (writes `dist/sw.js`, an app-shell precache, after the build)                                     |
| Node               | `.nvmrc` = 24                                                                                                                                                              |

## Operating philosophy: lean surface, high floor

Two rules that look opposed but aren't:

1. **Keep the surface lean.** Don't add speculative features, abstractions, or dependencies. Every new library is a decision that must be justified by a concrete, present need — not "we might want it." Prefer the platform and what's already in the stack before reaching for something new.
2. **Keep the floor high.** Strict types, tests, linting, CI gates, accessibility, and real error handling are **not** "later" work — they are baseline and apply from the first commit. Restraint governs _scope_; it never governs _craft_.

When these tension, craft wins. A small, correct, well-tested feature beats a large, untested one.

## Definition of Done

A change is not done until **all** of these hold. Apply this to every task without being asked:

- [ ] `npm run typecheck`, `npm run lint`, `npm run format:check`, and `npm run test` all pass.
- [ ] New/changed logic has tests (behavior, not implementation detail). Critical paths are covered.
- [ ] Every async UI has explicit **loading, error, and empty** states — no silent failures, no spinners that never resolve.
- [ ] User and external input is validated with **Zod** at the boundary; errors are handled and surfaced.
- [ ] UI is keyboard-navigable and accessible (labels, focus, roles). No new `jsx-a11y` violations.
- [ ] Any new Supabase table has **RLS enabled with explicit policies** before it ships.
- [ ] No secrets in client code or `VITE_` vars; no `service_role` key anywhere near the client.
- [ ] Env changes are reflected in `.env.example`.
- [ ] Read paths tolerate data written by newer releases (see "Forward compatibility"): no closed enum, closed event kind or whole-list parse that one new value or row can fail; a test feeds the screen something it does not know.
- [ ] Commit follows Conventional Commits. The diff is focused — no drive-by reformatting of unrelated files.

If you can't satisfy an item, say so explicitly rather than quietly skipping it.

## Rules of the stack

- `src/lib/env.ts` is the only reader of `import.meta.env`; `src/lib/supabase.ts` is the one client. Anon key only; never `service_role` in anything a browser can reach.
- Build-time env lives in repo variables (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`), never committed. `.env.local` is gitignored.
- Schema changes are SQL migrations in `supabase/migrations/`, never edited once applied. The backend is self-hosted, so there is no `supabase db push`: `npm run db:migrate` (`scripts/db-migrate.sh`) applies pending files with psql against `pass show env/q3-estimates/DATABASE_URL`, each in one transaction, records them in `supabase_migrations.schema_migrations`, and tells PostgREST to reload its schema. RLS on every table from creation, and revoke Supabase's default grants explicitly. Every table is scoped to its owner (multi-tenant).
- Edge functions live in `supabase/functions/<name>/index.ts`; add the name to `FUNCTIONS` in `scripts/functions-deploy.sh`, then `npm run functions:deploy` copies them to the stack and restarts its functions container. The import map is `supabase/functions/deno.jsonc`.
- The service worker caches this app's own files only, never another origin, so no trader data is cached. The app is online-only.
- shadcn components land in `src/components/ui/`; check shadcn before hand-building a component.
- Conventional commits, one concern each.

## Routes (HashRouter)

| Route                    | Who        | What                                                                                                                                                             |
| ------------------------ | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/#/`                    | signed out | Landing: "Do the work. Not the paperwork.", talk or type / check / send, the founding offer marked "Opening soon", "Sign in or register"                         |
| `/#/sign-in`             | signed out | Email, then the six-digit code (Supabase email OTP); signed in it goes to `/#/home`                                                                              |
| `/#/privacy`, `/#/terms` | anyone     | Labelled drafts with [bracketed] placeholders for the seller's legal name, address, contact and processors                                                       |
| `/#/setup`               | signed in  | First run: business details and pricing defaults; once a business exists it goes to `/#/home`                                                                    |
| `/#/home`                | business   | "New estimate" (the one filled action) with the dictation hint, the balance (links to Credits), history of drafts and sent estimates, install hint once          |
| `/#/new`                 | business   | New estimate: one large notes box for keyboard dictation or typing, saved on the phone at every pause, "Read my notes" (`/#/record` and `/#/type` redirect here) |
| `/#/estimates/:id/edit`  | business   | Review and pricing: scope lists, detailed or single price, range, VAT line, how to send, what is still needed, autosave                                          |
| `/#/estimates/:id/send`  | business   | The customer page as preview, "Send €X – €Y, VAT …?", publish, then share (WhatsApp, email draft, share sheet, copy)                                             |
| `/#/estimates/:id`       | business   | A sent estimate: status, edit and send a revised version, withdraw the link (a draft goes to `/edit`)                                                            |
| `/#/e/:token`            | anyone     | The customer page: sender and "View estimate" first, then the scope, then the range; `noindex`; trader's branding                                                |
| `/#/settings`            | business   | The same business form, and Sign out                                                                                                                             |
| `/#/credits`             | business   | Available, held, free drafts left, the founding offer with "Add €10" (`checkout`), recent ledger lines, the limits; `?checkout=success                           | cancelled`, `?back=/estimates/<id>/send` |

Gates (`src/session.tsx`): signed-in routes without a session go to `/#/sign-in` (to `/#/` after a deliberate sign-out); routes marked "business" go to `/#/setup` while the trader has no `businesses` row. Unknown routes go to `/#/`.

## Foundation decisions (Phase 1, 2026-11-30)

- **Sign-in**: `signInWithOtp` (`shouldCreateUser: true`, open registration) then `verifyOtp` (`type: 'email'`); no password, no link. The client stores the session in localStorage (`storageKey` `q3-estimates-auth`, `detectSessionInUrl: false`), so it survives closing the installed app. The email a code went to is kept for an hour (`q3.estimates.pendingSignIn`, never the code) so the code step survives the app being unloaded while the trader reads their mail. "Send a new code" waits 60 seconds (the auth server's per-address limit); a 429 shows the wait the server gives. A wrong and an expired code read the same ("That code did not work…"); GoTrue does not tell them apart. Sign-out is local scope (other devices stay signed in). Error mapping: `src/lib/auth-errors.ts`.
- **Sign-in email**: `supabase/templates/sign-in-code.html` shows the code only (`{{ .Token }}`), no link: a link would open a browser and leave the installed app, and with the hash router a token in the URL is a route. The stack fetches it by raw GitHub URL (infra `stacks/q3-estimates/docker-compose.q3-estimates.yml`, as the saoi stack does).
- **`businesses`** (migration `20261130130000_businesses`): one row per trader, `owner_id` = `auth.users.id`. Exactly: `owner_id`, `name` (required, 1 to 120), `logo_path` (under `<owner_id>/`), `initials` (1 to 3), `phone`, `email`, `daily_rate_cents`, `company_cost_pct`, `profit_pct` (below 100: profit is a share of the price, gross margin), `range_pct`, `tax_mode` (`unset` default, `none`, `included`, `plus`), `tax_rate_pct` (required for `plus`, typed by the trader, never prefilled), `created_at`, `updated_at` (trigger). Owner select/insert/update under RLS, no delete (the row goes with the account), default grants revoked, anon nothing. `supabase/tests/businesses.sql` checks trader A against trader B and anon.
- **Logos**: private bucket `logos` (PNG, JPEG, WebP; 1 MB), owner-scoped policies on `<owner_id>/…`. The browser scales a picked image to 512px on its longest side and saves PNG (JPEG if still over 1 MB; `src/lib/logo-image.ts`), so a phone photo fits. Each upload gets a new name (`<owner_id>/logo-<ms>.<ext>`) so a sent estimate can keep the logo it went out with; old files are not deleted yet. Screens show it through a one-hour signed URL. A public estimate page will need a server function to read it.
- **Saved defaults**: money in cents, typed in euro ("300", "€1,200.50"); percentages to two decimals. Range presets 5, 10, 15 fill the field. VAT is a label only. Wording in `src/components/business-form.tsx`.
- **Forward compatibility**: `businessRowSchema` takes any `tax_mode` (`openEnum`), numeric strings and extra columns; an unknown VAT mode shows "set by a newer version" and a save leaves it unchanged (`formToWrite` omits it).
- **Updates and forms** (`src/pwa.ts`): a new service worker still takes over at once, but the page reloads only when no form has unsaved changes (`useUnsavedChanges`); meanwhile a note says it will load after saving.
- **Install hint**: on the first home screen after the first sign-in on a device (localStorage `q3.estimates.installHintSeen`), dismissible, hidden when running installed: Chrome's own prompt where offered, else the iPhone Share > Add to Home Screen or Android ⋮ > Add to Home screen instruction.
- **Tests**: `npm run test` (unit, with `src/test/fake-backend.ts` stubbing fetch), `npm run test:e2e` (Playwright at 390px against `vite preview`; `e2e/fake-backend.ts` fakes Auth, `businesses` and storage; `SCREENSHOT_DIR=<dir>` saves screenshots; build first), `npm run test:db` (every `supabase/tests/*.sql` against the live database, rolled back; not in CI).

## Estimating and delivery decisions (Phases 2 and 3, 2026-11-30)

- **No in-app audio in this release** (owner, 2026-11-30): the trader dictates with the phone keyboard's own microphone into a text box. Nothing in the app asks for microphone permission, records or uploads audio; `process` is called with text only. The backend's `audio` bucket and audio input stay unused. The notes box (`src/pages/new-estimate-page.tsx`) is uncontrolled so iOS dictation and the caret are never reset: React never writes its value after the first render; it is saved to localStorage 500 ms after each pause, on blur, and when the app is hidden; `autocapitalize="sentences"`, spellcheck on, `maxlength` 20,000 (what `process` accepts) with a gentle note from 18,000.

- **Contract**: screens import from `src/lib/estimate` and `src/lib/pricing` (never edited here) and follow `docs/backend.md`. Every price on screen comes from `calculatePrice`; every "still needed" from `canPublish`; labels from `STATE_LABELS`/`displayState`. Function calls go through `src/api/functions.ts` (`callTraderFunction` with the session; `callPublicFunction` with the anon key only, token in the body).
- **New estimate** (`src/lib/new-estimate.ts`, `runNewEstimate`): create the row with the business defaults (daily pay, running costs, profit, range; VAT from the business until changed), call `process` with the text, merge a reading. Ids are kept per screen, so Try again never makes a second estimate or charge. `ai_not_configured`, `ai_failed` and `allowance_exhausted` go on to Review with "We could not read this automatically. Your notes are saved; fill in the scope below."; a dropped connection, `conflict` or `rate_limited` keep the trader on the screen with Try again and "Fill it in by hand instead".
- **Notes**: the trader's notes go to `estimates.notes` and the figures a reading found arrive in `estimates.suggested_figures` (migration `20261130220000_notes`), so another device shows them. They are read on their own (`useServerNotes`) and written best effort (`saveServerNotes`), so a server without those columns, or a dropped connection, falls back to the copy on the phone (`src/lib/notes-store.ts`, localStorage while writing, then per estimate), which stays as the offline buffer. Figures are offered as "Use Materials €1,200" buttons and never written into the price without a tap; "Hide these" clears them on both.
- **Review** (`src/pages/estimate-editor-page.tsx`, state in `src/lib/editor-state.ts`): suggested lines arrive unticked in a dashed box ("Suggested from your notes: tick to keep"); editing a line's words ticks it. Exclusions or "None specified". Private review flags under "Worth checking (only you see these)". Detailed costing first; Single price keeps both sets of inputs; range 0/5/10/15/Other; VAT line per estimate. The daily-pay hint warns against a profit-loaded rate. Autosave (`src/api/use-autosave.ts`): 800 ms debounce, one write at a time, backoff retry and a write on `online`, "Saved" / "Not saved yet" shown, and anything pending is written when the screen closes; updates wait while unsaved.
- **Send**: the preview is `PublicEstimateView` with `buildPublicSnapshot` from the saved row, the same component as the customer page. The confirm names the range and VAT line; a revised version says the old link stops working. `publish` uses one idempotency key per visit (a retry re-issues the same version's link); `price_changed` shows the server's range and asks again; `not_publishable` lists what is missing. The link lives in memory only; the screen says it is shown once and that sending again makes a new link. Opening WhatsApp (`wa.me` with `whatsAppNumber`), the email draft or the share sheet calls `mark_estimate_shared`.
- **Customer page**: `public-estimate` on load (sender only), `public-estimate-view` only on the "View estimate" tap. One "not available" message for invalid, expired and withdrawn; rate limited and offline have Try again. `noindex, nofollow` and `no-referrer` metas while on the route; the title stays "Q3 Estimates"; nothing stored.
- **History**: newest 100 estimates with the current version's range (a draft shows its live range) and the latest link; unknown states read "Updated". A sent estimate opens its status page: revised version (edit then send) or withdraw (`revoke`, confirmed).
- **Tests**: unit tests in `src/lib/estimating-logic.test.ts` and `src/pages/public-estimate-page.test.tsx`; e2e `e2e/estimating.spec.ts` against `e2e/fake-estimates.ts` (tables, the five functions, publish checked by the real `canPublish`); `src/pages/new-estimate-page.test.tsx` proves the notes box is never written to while focused.

## Credits decisions (round 3, 2026-11-30)

- **Server figures only**: every amount is micro-euro from `credit_summary` (`useCreditSummary`, `src/api/credits.ts`) or `credit_ledger`, shown with `formatMicros`; the app never adds credit, works out a balance, or states how many estimates €10 buys. Wording in `src/lib/credits.ts` (`ledgerText`, `sendCost`, `usageLine`; an unknown ledger kind reads "Account change").
- **Top-up**: "Add €10" calls `checkout` and opens Stripe's page. `payments_not_configured` (the live state) replaces the button with "Top-ups open soon. Nothing has been charged." for the session (sessionStorage `q3.estimates.salesOff`). The contract gives no way to know sales are off before a tap, so the button shows until the first tap; if `credit_summary` gains `salesEnabled` the screen reads it and hides the button up front. Back from Stripe, `?checkout=success` says "Payment received. Your balance updates in a moment." and polls the summary every 2 s for 20 s; `?checkout=cancelled` says nothing was charged.
- **Send**: the cost line comes from the summary's entry for the estimate ("No usage", "one of your free drafts", or "Usage for this estimate: €0.01. Available: €X. You are only charged when your customer opens the estimate."). Not enough available, or a `402 insufficient_balance`, swaps the confirm for "Add credit" to `/#/credits?back=/estimates/<id>/send` (only that path shape is accepted as `back`); the draft is already saved server-side.
- **Review**: one quiet usage line under "Saved" (`usageLine`), nothing when the estimate was never read by the AI.
- **Limits** are disclosed in one paragraph on Credits, from the contract's table.

## Brand

The Q3 Interiors website brand guide v2.0 (black and white wordmark, kept outside the repo) is applied, as in the sister app `~/code/q3-interiors`, through the existing Tailwind/shadcn tokens in `src/index.css`; its `q3-web.css` is not imported.

- Roles (named by role, never by colour): `action` `#000000` (primary buttons, links, focus; hover `action-hover` `#2B2B2B`), `ink` `#171717` (text), muted text `#555555`, `soft` `#F5F5F5` (occasional section background; also shadcn secondary/muted/accent), `edge` `#767676` (field and option boundaries), `rule` `#D4D4D4` (dividers). Black panels: `panel` `#000000` with `on-panel` white text and buttons (hover `on-panel-hover` `#E6E6E6`). White is the page and card background.
- Errors stay red `#943B30` (`destructive`) with a written instruction. This is a deliberate departure from guide v2.0, which makes errors black: red keeps an error distinct from the black primary actions and focus ring.
- Type: Roboto 400/500/700 self-hosted via `@fontsource/roboto` (latin subset, `font-display: swap`). Headings use 500 (`font-medium`); 700 only for selective emphasis. Scale: `text-display`, `text-section`, `text-title`, `text-body` (fluid clamps from the guide).
- Shape and size: 4px radius; controls 48px (`h-12`, `min-h-12`); widths `max-w-page` (1200px), `max-w-form` (640px), `max-w-prose` (64ch). Native radios and checkboxes use the action colour (`accent-color`).
- Focus: 3px black outline, 3px offset, unlayered in `index.css` so it beats utilities; white inside `.on-panel`.
- Light only: no dark tokens; `dark:` utilities never apply.
- Logos: the two supplied SVGs, unchanged, in `public/brand/` (`q3-full-black.svg` 243x93, `q3-mark-black.svg` 77x93); the white versions are the same paths with `fill="white"`, generated, never redrawn. Header: the full wordmark only (no text beside it), about 144px wide on phones and 160px from 768px. The app icons (`public/icons/`, 192, 512 and maskable 512) are the compact Q on white. Page text and titles say "Q3 Interiors" or "Q3 Estimates"; "Q THREE" appears only in the artwork.
- Generated images (`npm run brand:images`, `scripts/brand-images.cjs`, all from the two SVGs): the white logos; `public/favicon.svg` (the Q alone on a white tile: at 16px the logo's thin rules would blur, so they are left out) with `favicon-16.png` and `favicon-32.png`; `apple-touch-icon.png` (180px, compact Q with both rules); `public/brand/q3-email-logo.png` (the wordmark at 2x for HTML emails, shown at 160px); the three app icons.
