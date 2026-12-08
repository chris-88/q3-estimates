import type { Page, Route } from '@playwright/test'

/**
 * A stand-in for the q3-estimates Supabase stack: Auth (email code), the `businesses` table and
 * the private `logos` bucket, all in memory. Nothing reaches the real backend.
 */
export const GOOD_CODE = '246810'
const USER_ID = '00000000-0000-4000-8000-0000000000e1'

export type World = {
  business: Record<string, unknown> | null
  logos: Map<string, { body: Buffer; type: string }>
  codesSent: string[]
  /** The next code request answers 429 with this many seconds to wait. */
  rateLimitSeconds: number | null
}

export function newWorld(): World {
  return { business: null, logos: new Map(), codesSent: [], rateLimitSeconds: null }
}

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')

function session(email: string) {
  const exp = Math.floor(Date.now() / 1000) + 3600
  return {
    access_token: `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: USER_ID, role: 'authenticated', aud: 'authenticated', exp })}.x`,
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: exp,
    refresh_token: 'fake-refresh',
    user: { id: USER_ID, aud: 'authenticated', role: 'authenticated', email },
  }
}

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

const ROW_DEFAULTS = {
  logo_path: null,
  initials: null,
  phone: null,
  email: null,
  daily_rate_cents: null,
  company_cost_pct: null,
  profit_pct: null,
  range_pct: null,
  tax_mode: 'unset',
  tax_rate_pct: null,
  plan_days_per_month: 20,
  plan_weeks_off: 0,
  setup_done_at: null,
  default_price_mode: 'detailed',
}

/** Rows seeded by a test stand for accounts from before onboarding, which were backfilled. */
const BACKFILLED = '2026-11-30T09:00:00.000Z'

/** The table's own checks, on the row as it would be after the write. */
function violates(row: Record<string, unknown>): string | null {
  const name = row.name
  if (typeof name !== 'string' || name.trim().length < 1 || name.length > 120) return 'name'
  const days = row.plan_days_per_month
  const weeks = row.plan_weeks_off
  if (!Number.isInteger(days) || (days as number) < 1 || (days as number) > 31) return 'days'
  if (!Number.isInteger(weeks) || (weeks as number) < 0 || (weeks as number) > 51) return 'weeks'
  if (row.default_price_mode !== 'detailed' && row.default_price_mode !== 'single')
    return 'default_price_mode'
  if (row.tax_mode === 'plus' && row.tax_rate_pct == null) return 'tax_rate_pct'
  const rate = row.tax_rate_pct
  if (rate != null && (typeof rate !== 'number' || rate <= 0 || rate > 100)) return 'tax_rate_pct'
  const email = row.email
  if (email != null && (typeof email !== 'string' || email.length > 254 || !/.+@.+/.test(email)))
    return 'email'
  const phone = row.phone
  if (phone != null && (typeof phone !== 'string' || phone.length < 1 || phone.length > 40))
    return 'phone'
  return null
}

/** The columns the live `businesses` table has; PostgREST refuses any other (PGRST204). */
const BUSINESS_COLUMNS = new Set([
  'owner_id',
  'name',
  ...Object.keys(ROW_DEFAULTS),
  'created_at',
  'updated_at',
])

export async function fakeBackend(page: Page, world: World) {
  await page.route('**/auth/v1/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    const body = (request.postDataJSON() ?? {}) as Record<string, unknown>
    if (path.endsWith('/otp')) {
      if (world.rateLimitSeconds !== null) {
        const seconds = world.rateLimitSeconds
        world.rateLimitSeconds = null
        return json(route, 429, {
          code: 429,
          error_code: 'over_email_send_rate_limit',
          msg: `For security purposes, you can only request this after ${seconds} seconds.`,
        })
      }
      world.codesSent.push(String(body.email))
      return json(route, 200, {})
    }
    if (path.endsWith('/verify')) {
      if (body.token !== GOOD_CODE) {
        return json(route, 403, {
          code: 403,
          error_code: 'otp_expired',
          msg: 'Token has expired or is invalid',
        })
      }
      return json(route, 200, session(String(body.email)))
    }
    if (path.endsWith('/logout')) return route.fulfill({ status: 204 })
    if (path.endsWith('/user')) return json(route, 200, session('trader@example.com').user)
    return json(route, 404, { msg: 'not faked' })
  })

  await page.route('**/rest/v1/businesses**', async (route) => {
    const request = route.request()
    const single = (request.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    if (request.method() === 'GET') {
      const rows = world.business
        ? [{ ...ROW_DEFAULTS, setup_done_at: BACKFILLED, ...world.business }]
        : []
      return single ? json(route, rows.length ? 200 : 406, rows[0] ?? {}) : json(route, 200, rows)
    }
    if (request.method() === 'POST' || request.method() === 'PATCH') {
      const body = request.postDataJSON() as Record<string, unknown>
      const unknown = Object.keys(body).find((key) => !BUSINESS_COLUMNS.has(key))
      if (unknown)
        return json(route, 400, {
          code: 'PGRST204',
          message: `Could not find the '${unknown}' column of 'businesses' in the schema cache`,
        })
      const upsert = (request.headers()['prefer'] ?? '').includes('merge-duplicates')
      if (request.method() === 'POST' && world.business && !upsert)
        return json(route, 409, { code: '23505', message: 'duplicate key value' })
      if (request.method() === 'PATCH' && !world.business)
        return single
          ? json(route, 406, { code: 'PGRST116', message: 'no rows' })
          : json(route, 200, [])
      const current = world.business
        ? { ...ROW_DEFAULTS, setup_done_at: BACKFILLED, ...world.business }
        : ROW_DEFAULTS
      const next = { ...current, ...body }
      const broken = violates(next)
      if (broken)
        return json(route, 400, { code: '23514', message: `violates check constraint (${broken})` })
      world.business = next
      return json(route, request.method() === 'POST' ? 201 : 200, single ? next : [next])
    }
    return json(route, 405, { message: 'not faked' })
  })

  await page.route('**/storage/v1/object/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const sign = /\/storage\/v1\/object\/sign\/logos\/(.+)$/.exec(url.pathname)
    if (sign && request.method() === 'POST') {
      return json(route, 200, { signedURL: `/object/sign/logos/${sign[1]}?token=fake` })
    }
    if (sign && request.method() === 'GET') {
      const file = world.logos.get(decodeURIComponent(sign[1] ?? ''))
      if (!file) return route.fulfill({ status: 404 })
      return route.fulfill({ status: 200, contentType: file.type, body: file.body })
    }
    const upload = /\/storage\/v1\/object\/logos\/(.+)$/.exec(url.pathname)
    if (upload && request.method() === 'POST') {
      const path = decodeURIComponent(upload[1] ?? '')
      world.logos.set(path, {
        body: request.postDataBuffer() ?? Buffer.alloc(0),
        type: request.headers()['content-type'] ?? 'application/octet-stream',
      })
      return json(route, 200, { Key: `logos/${path}`, Id: 'fake' })
    }
    return json(route, 404, { message: 'not faked' })
  })
}

/** Fails the test if the page scrolls sideways at its current width. */
export async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  if (overflow > 0) throw new Error(`page scrolls sideways by ${overflow}px`)
}

/** Saves a screenshot when SCREENSHOT_DIR is set (kept outside the repo). */
export async function snap(page: Page, name: string, fullPage = true) {
  const dir = process.env.SCREENSHOT_DIR
  if (!dir) return
  await page.screenshot({ path: `${dir}/${name}.png`, fullPage })
}
