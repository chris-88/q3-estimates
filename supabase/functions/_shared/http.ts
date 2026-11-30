// HTTP plumbing shared by every function: origin checks, CORS, JSON bodies and responses.
// Platform-neutral (Request/Response only), so it is unit-tested with `deno test`.
import type { ErrorCode } from '../_lib/estimate/index.ts'

export const APP_ORIGIN = 'https://est.q3interiors.ie'

/** The app, plus a dev server on localhost or 127.0.0.1 at any port. */
export function isAllowedOrigin(origin: string): boolean {
  return origin === APP_ORIGIN || /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(origin)
}

/**
 * The CORS headers for a request, or null when its Origin is not allowed. A request without an
 * Origin (not from a browser) gets no CORS headers and is not refused.
 */
export function corsHeaders(req: Request): Record<string, string> | null {
  const origin = req.headers.get('origin')
  if (!origin) return {}
  if (!isAllowedOrigin(origin)) return null
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    'Access-Control-Max-Age': '3600',
    Vary: 'Origin',
  }
}

const BASE_HEADERS = {
  'Content-Type': 'application/json',
  // Nothing these functions return may be cached by a browser or a shared cache.
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer',
}

export function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...BASE_HEADERS, ...extra } })
}

export function error(
  code: ErrorCode,
  status: number,
  extra: Record<string, string> = {},
  detail: Record<string, unknown> = {},
): Response {
  return json({ ...detail, error: code }, status, extra)
}

/**
 * The request body as JSON, refusing anything over `maxBytes` before it is all read.
 */
export async function readJson(
  req: Request,
  maxBytes: number,
): Promise<{ ok: true; body: unknown } | { ok: false; status: 400 | 413 }> {
  const declared = Number(req.headers.get('content-length') ?? '0')
  if (declared > maxBytes) return { ok: false, status: 413 }
  const reader = req.body?.getReader()
  if (!reader) return { ok: false, status: 400 }
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (total > maxBytes) {
      await reader.cancel()
      return { ok: false, status: 413 }
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let at = 0
  for (const c of chunks) {
    bytes.set(c, at)
    at += c.length
  }
  try {
    return { ok: true, body: JSON.parse(new TextDecoder().decode(bytes)) }
  } catch {
    return { ok: false, status: 400 }
  }
}

/** The raw request body as text, refusing anything over `maxBytes` (for signature checks). */
export async function readText(req: Request, maxBytes: number): Promise<string | null> {
  const declared = Number(req.headers.get('content-length') ?? '0')
  if (declared > maxBytes) return null
  const buffer = new Uint8Array(await req.arrayBuffer())
  if (buffer.length > maxBytes) return null
  return new TextDecoder().decode(buffer)
}

export type HandlerResult = { status: number; body: unknown }

/**
 * Wrap a POST handler with the common steps: CORS preflight, the origin check, method, body size
 * and JSON parsing, and a catch-all that logs only the error message (never bodies, tokens,
 * transcripts or contact details).
 */
export function serveJson(
  name: string,
  maxBytes: number,
  handle: (body: unknown, req: Request) => Promise<HandlerResult>,
): (req: Request) => Promise<Response> {
  return async (req) => {
    const cors = corsHeaders(req)
    if (cors === null) return error('forbidden_origin', 403)
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
    if (req.method !== 'POST') return error('method_not_allowed', 405, { ...cors, Allow: 'POST' })
    const read = await readJson(req, maxBytes)
    if (!read.ok) return error(read.status === 413 ? 'too_large' : 'bad_request', read.status, cors)
    try {
      const result = await handle(read.body, req)
      return json(result.body, result.status, cors)
    } catch (e) {
      console.error(`${name} failed:`, e instanceof Error ? e.message : 'unknown error')
      return error('server_error', 500, cors)
    }
  }
}

/** Shorthand for handler results. */
export const ok = (body: unknown): HandlerResult => ({ status: 200, body })
export const fail = (
  code: ErrorCode,
  status: number,
  detail: Record<string, unknown> = {},
): HandlerResult => ({ status, body: { ...detail, error: code } })
