# CLAUDE.md

Guidance for the development agent working on this project. Read this fully before making changes, and treat the **Definition of Done** as the bar for every task.

## What this is

Q3 Estimates is a voice-first estimating tool for sole traders in any trade, sold under the Q3 Interiors brand: record a site visit, check an editable scope and price, and send a branded estimate link. Usage is paid for with prepaid credits. It is multi-tenant: each trader sees only their own data. A mobile-first installable web app (PWA).

The briefs live in the vault at `~/vault/cards/canonical/q3/` (`q3-estimates-developer-brief`, `q3-estimates-product-overview`); read them before building a feature. The sister app is `~/code/q3-interiors` (same brand, same self-hosted pattern). Right now this repo is a scaffold: a hello page, the brand, the PWA shell and the deploy.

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
