import { assertEquals } from '@std/assert'
import { isAllowedOrigin, serveJson } from './http.ts'

const handler = serveJson('test', 100, (body) => Promise.resolve({ status: 200, body }))

const post = (body: string, headers: Record<string, string> = {}) =>
  new Request('https://fn/test', { method: 'POST', body, headers })

Deno.test('only the app and local dev servers are allowed origins', () => {
  for (const o of [
    'https://est.q3interiors.ie',
    'http://localhost:5173',
    'http://127.0.0.1:4173',
    'http://localhost',
  ])
    assertEquals(isAllowedOrigin(o), true, o)
  for (const o of [
    'https://evil.example',
    'https://est.q3interiors.ie.evil.example',
    'http://est.q3interiors.ie',
    'https://localhost:5173',
  ])
    assertEquals(isAllowedOrigin(o), false, o)
})

Deno.test('a foreign origin is refused; the app gets CORS headers', async () => {
  const bad = await handler(post('{}', { origin: 'https://evil.example' }))
  assertEquals(bad.status, 403)
  const good = await handler(post('{"a":1}', { origin: 'https://est.q3interiors.ie' }))
  assertEquals(good.status, 200)
  assertEquals(good.headers.get('access-control-allow-origin'), 'https://est.q3interiors.ie')
  assertEquals(good.headers.get('cache-control'), 'no-store')
  assertEquals(await good.json(), { a: 1 })
})

Deno.test('preflight, wrong method, bad JSON and oversize bodies', async () => {
  const pre = await handler(
    new Request('https://fn/test', {
      method: 'OPTIONS',
      headers: { origin: 'http://localhost:5173' },
    }),
  )
  assertEquals(pre.status, 204)
  assertEquals(pre.headers.get('access-control-allow-methods'), 'POST, OPTIONS')
  const get = await handler(new Request('https://fn/test'))
  assertEquals(get.status, 405)
  await get.body?.cancel()
  const bad = await handler(post('{not json'))
  assertEquals([bad.status, await bad.json()], [400, { error: 'bad_request' }])
  const big = await handler(post(JSON.stringify({ x: 'y'.repeat(200) })))
  assertEquals([big.status, await big.json()], [413, { error: 'too_large' }])
})

Deno.test('a thrown handler error becomes a bare server_error', async () => {
  const throwing = serveJson('test', 100, () => Promise.reject(new Error('secret detail')))
  const res = await throwing(post('{}'))
  assertEquals([res.status, await res.json()], [500, { error: 'server_error' }])
})
