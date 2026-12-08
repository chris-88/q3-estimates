// GET/HEAD link (public, round 12): the address customers are sent, https://e.q3interiors.ie/
// <token>. A chat app fetches it to build the preview without running the app, so this answers
// with a small page carrying the sender's name and picture (Open Graph), and passes a person
// straight on to the customer page, https://est.q3interiors.ie/#/e/<token>.
//
// Lines held (vault q3-estimates-link-preview-brief):
// - Never a view: it reads with peek_link (no expiry marking, no view, no hold settled) and
//   writes nothing but the per-address rate-limit counter.
// - An unknown, expired, withdrawn or malformed token gets the one neutral preview and the same
//   redirect; nothing says which.
// - Only what the customer landing already shows before the tap: the sender's name and logo or
//   initials. No price, customer or job.
// - The token is never logged: nothing here writes to the console, and errors are swallowed into
//   the neutral answer.
import { PublicSnapshotSchema, QuoteSnapshotSchema } from '../_lib/estimate/index.ts'
import { clientAddress, hmacHex, sha256Hex } from './crypto.ts'
import { imageSize, TILE_SIZE, tilePng } from './png.ts'
import type { Db, Storage } from './types.ts'

export const LINK_ORIGIN = 'https://e.q3interiors.ie'
const APP = 'https://est.q3interiors.ie'
/** Q3's own estimates show the app icon: the compact Q on white, 512 x 512 PNG. */
export const HOUSE_IMAGE = { url: `${APP}/icons/icon-512.png`, width: 512, height: 512 }
/** WhatsApp is said to drop preview images over about 300 KB; a larger logo gets the tile. */
export const MAX_LOGO_BYTES = 300 * 1024
/** Per address per hour, as public-estimate. Over it, the neutral answer (never a 429). */
export const LINK_LIMITS = { link_preview: 120, link_image: 120 } as const
const TOKEN = /^[A-Za-z0-9_-]{43}$/
/** What the e.q3interiors.ie route lets through (infra landing/Caddyfile). */
const ROUTED = /^[A-Za-z0-9_-]{16,200}$/
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])
const DESCRIPTION = 'Tap to open the estimate.'
const QUOTE_DESCRIPTION = 'Tap to open the quote.'

export type LinkDeps = { db: Db; storage: Storage | null; addressSecret: string }

type Picture =
  | { kind: 'neutral' }
  | { kind: 'house' }
  | { kind: 'tile'; initials: string | null }
  | { kind: 'logo'; bytes: Uint8Array; type: string; width: number; height: number }

/** `route`: the app page a person is sent to, the estimate's (e) or, round 14, a quote's (q). */
type Preview = { title: string; picture: Picture; route?: 'e' | 'q' }

const NEUTRAL: Preview = { title: 'Estimate', picture: { kind: 'neutral' } }

/**
 * The token from the request: the `x-q3e-link-path` header the route sets (so the gateway's access
 * log never sees it), else the path's last segment (/link/<token>). Null when neither is there.
 */
export function tokenFrom(req: Request): string | null {
  const header = req.headers.get('x-q3e-link-path')
  if (header) return header.replace(/^\//, '')
  const match = /\/link\/([^/]+)$/.exec(new URL(req.url).pathname)
  return match?.[1] ?? null
}

async function limited(req: Request, deps: LinkDeps, bucket: keyof typeof LINK_LIMITS) {
  const hash = await hmacHex(clientAddress(req.headers), deps.addressSecret)
  return !(await deps.db.rateLimitTake(bucket, hash, LINK_LIMITS[bucket]))
}

async function logo(path: string | null, deps: LinkDeps): Promise<Picture | null> {
  if (!path || !deps.storage) return null
  const file = await deps.storage.getLogo(path, MAX_LOGO_BYTES).catch(() => null)
  if (!file) return null
  const size = imageSize(file.bytes)
  if (!size || !IMAGE_TYPES.has(size.type) || size.width < 1 || size.height < 1) return null
  return { kind: 'logo', bytes: file.bytes, ...size }
}

/** What the preview shows for this token. Anything unexpected reads as the neutral preview. */
async function preview(token: string | null, deps: LinkDeps): Promise<Preview> {
  if (!token || !TOKEN.test(token)) return NEUTRAL
  try {
    const hash = await sha256Hex(token)
    const link = await deps.db.peekLink(hash)
    if (!link) return await quotePreview(hash, deps)
    const parsed = PublicSnapshotSchema.safeParse(link.snapshot)
    if (!parsed.success) return NEUTRAL
    const { business, house } = parsed.data
    const title = `Estimate from ${business.name}`
    if (house) return { title, picture: { kind: 'house' } }
    const picture = (await logo(link.logoPath, deps)) ?? {
      kind: 'tile' as const,
      initials: business.initials,
    }
    return { title, picture }
  } catch {
    return NEUTRAL
  }
}

/**
 * Round 14: a quote link's preview: "Quote from <business>" and the same picture rules. Never the
 * price (the page shows it). A withdrawn or replaced quote link reads as neutral.
 */
async function quotePreview(hash: string, deps: LinkDeps): Promise<Preview> {
  const link = await deps.db.peekQuoteLink(hash)
  const parsed = link ? QuoteSnapshotSchema.safeParse(link.snapshot) : null
  if (!link || !parsed?.success) {
    // Round 14c: a withdrawn or replaced quote link still goes to the quote page, which says it
    // was answered or no longer available in the quote's own words. The preview stays neutral.
    // Only the holder of a real quote token can see this route; unknown and malformed tokens are
    // sent to /#/e/ as before, so guessing learns nothing new.
    const known = await deps.db.resolveQuoteLink(hash, false).catch(() => null)
    return known ? { ...NEUTRAL, route: 'q' } : NEUTRAL
  }
  const { business } = parsed.data
  const picture = (await logo(link.logoPath, deps)) ?? {
    kind: 'tile' as const,
    initials: business.initials,
  }
  return { title: `Quote from ${business.name}`, picture, route: 'q' }
}

export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/** Where a person is sent: the customer page for a token the route lets through, else the app. */
export function destination(token: string | null, route: 'e' | 'q' = 'e'): string {
  return token && ROUTED.test(token) ? `${APP}/#/${route}/${token}` : `${APP}/`
}

function imageMeta(token: string | null, picture: Picture) {
  if (picture.kind === 'house') return { ...HOUSE_IMAGE, type: 'image/png' }
  const url =
    token && ROUTED.test(token) ? `${LINK_ORIGIN}/${token}?image` : `${LINK_ORIGIN}/?image`
  if (picture.kind === 'logo')
    return { url, width: picture.width, height: picture.height, type: picture.type }
  return { url, width: TILE_SIZE, height: TILE_SIZE, type: 'image/png' }
}

export function previewHtml(token: string | null, p: Preview): string {
  const to = destination(token, p.route)
  const description = p.route === 'q' ? QUOTE_DESCRIPTION : DESCRIPTION
  const image = imageMeta(token, p.picture)
  const self = token && ROUTED.test(token) ? `${LINK_ORIGIN}/${token}` : `${LINK_ORIGIN}/`
  const e = escapeHtml
  // JSON for the script, with < escaped so nothing can close the script element.
  const jsTarget = JSON.stringify(to).replaceAll('<', '\\u003c')
  return `<!doctype html>
<html lang="en-IE">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>${e(p.title)}</title>
<meta property="og:type" content="website">
<meta property="og:site_name" content="Q3 Estimates">
<meta property="og:title" content="${e(p.title)}">
<meta property="og:description" content="${e(description)}">
<meta property="og:url" content="${e(self)}">
<meta property="og:image" content="${e(image.url)}">
<meta property="og:image:secure_url" content="${e(image.url)}">
<meta property="og:image:type" content="${e(image.type)}">
<meta property="og:image:width" content="${image.width}">
<meta property="og:image:height" content="${image.height}">
<meta property="og:image:alt" content="${e(p.title)}">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${e(p.title)}">
<meta name="twitter:description" content="${e(description)}">
<meta name="twitter:image" content="${e(image.url)}">
<meta http-equiv="refresh" content="0;url=${e(to)}">
<style>body{font-family:system-ui,sans-serif;margin:2rem;color:#171717}a{color:#000}</style>
</head>
<body>
<p>Opening your estimate…</p>
<p><a href="${e(to)}">Open the estimate</a></p>
<script>location.replace(${jsTarget})</script>
</body>
</html>
`
}

const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy':
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
}

const IMAGE_HEADERS = {
  // A short while only: a withdrawn link's picture should not linger.
  'Cache-Control': 'public, max-age=300',
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
}

function respond(req: Request, body: BodyInit, headers: Record<string, string>, status = 200) {
  return new Response(req.method === 'HEAD' ? null : body, { status, headers })
}

export async function handleLink(req: Request, deps: LinkDeps): Promise<Response> {
  if (req.method !== 'GET' && req.method !== 'HEAD')
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })
  const token = tokenFrom(req)
  const wantsImage = new URL(req.url).searchParams.has('image')
  const bucket = wantsImage ? 'link_image' : 'link_preview'
  const over = await limited(req, deps, bucket).catch(() => true)
  const p = over ? NEUTRAL : await preview(token, deps)

  if (!wantsImage) return respond(req, previewHtml(token, p), PAGE_HEADERS)

  const picture = p.picture
  if (picture.kind === 'house')
    return new Response(null, {
      status: 302,
      headers: { ...IMAGE_HEADERS, Location: HOUSE_IMAGE.url },
    })
  if (picture.kind === 'logo')
    return respond(req, picture.bytes.slice(), { ...IMAGE_HEADERS, 'Content-Type': picture.type })
  const png = await tilePng(picture.kind === 'tile' ? picture.initials : null)
  return respond(req, png, { ...IMAGE_HEADERS, 'Content-Type': 'image/png' })
}

/** The answer when anything else fails: neutral, and to the app's front door. */
export function fallback(req: Request): Response {
  return respond(req, previewHtml(null, NEUTRAL), PAGE_HEADERS)
}
