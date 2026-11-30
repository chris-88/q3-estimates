import { vi } from 'vitest'

/*
 * A stand-in for the Supabase HTTP API in unit tests: `fetch` is stubbed, and each test says how
 * a path answers. A signed-in trader is a session seeded where supabase-js keeps it.
 */
export const USER_ID = '00000000-0000-4000-8000-0000000000c1'

export type Handler = (request: {
  method: string
  path: string
  body: unknown
  headers: Headers
}) => { status?: number; json?: unknown } | undefined

export function stubFetch(handler: Handler) {
  const calls: { method: string; path: string; body: unknown }[] = []
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input : input.url,
    )
    const method = init?.method ?? 'GET'
    const text = typeof init?.body === 'string' ? init.body : null
    const body: unknown = text ? JSON.parse(text) : null
    calls.push({ method, path: url.pathname + url.search, body })
    const answer =
      handler({
        method,
        path: url.pathname + url.search,
        body,
        headers: new Headers(init?.headers),
      }) ??
      // An ordinary trader unless a test says otherwise.
      (url.pathname.endsWith('/functions/v1/house-status')
        ? { json: { status: 'not_house' } }
        : undefined)
    if (!answer) return new Response(JSON.stringify({ message: 'not stubbed' }), { status: 500 })
    return new Response(answer.json === undefined ? null : JSON.stringify(answer.json), {
      status: answer.status ?? 200,
      headers: { 'content-type': 'application/json' },
    })
  })
  vi.stubGlobal('fetch', fetchMock)
  return calls
}

export function seedSession(email = 'trader@example.com') {
  const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '')
  const exp = Math.floor(Date.now() / 1000) + 3600
  const accessToken = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: USER_ID, role: 'authenticated', exp })}.sig`
  window.localStorage.setItem(
    'q3-estimates-auth',
    JSON.stringify({
      access_token: accessToken,
      refresh_token: 'refresh',
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: exp,
      user: { id: USER_ID, email, aud: 'authenticated', role: 'authenticated' },
    }),
  )
}

export function businessRow(overrides: Record<string, unknown> = {}) {
  return {
    owner_id: USER_ID,
    name: 'Murphy Plastering',
    logo_path: null,
    initials: 'MP',
    phone: null,
    email: null,
    daily_rate_cents: 30000,
    company_cost_pct: 10,
    profit_pct: 20,
    range_pct: 10,
    tax_mode: 'none',
    tax_rate_pct: null,
    ...overrides,
  }
}
