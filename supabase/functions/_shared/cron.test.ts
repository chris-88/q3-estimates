import { assertEquals } from '@std/assert'
import { cronAuthorised, sameText } from './cron.ts'

const secret = () => Promise.resolve('s3cret')
const req = (headers: Record<string, string>) =>
  new Request('http://functions:9000/cleanup', { method: 'POST', headers })

Deno.test('the internal cron call with the secret is allowed', async () => {
  assertEquals(await cronAuthorised(req({ 'x-q3e-cron': 's3cret' }), secret), true)
})

Deno.test('a wrong or missing secret is refused', async () => {
  assertEquals(await cronAuthorised(req({ 'x-q3e-cron': 's3cres' }), secret), false)
  assertEquals(await cronAuthorised(req({}), secret), false)
  assertEquals(await cronAuthorised(req({ 'x-q3e-cron': '' }), () => Promise.resolve(null)), false)
})

Deno.test('anything that came through the public gateway is refused, secret or not', async () => {
  for (const h of ['cf-connecting-ip', 'x-forwarded-for', 'x-real-ip', 'forwarded']) {
    assertEquals(
      await cronAuthorised(req({ 'x-q3e-cron': 's3cret', [h]: '1.2.3.4' }), secret),
      false,
    )
  }
})

Deno.test('constant-time comparison', () => {
  assertEquals(sameText('abc', 'abc'), true)
  assertEquals(sameText('abc', 'abd'), false)
  assertEquals(sameText('abc', 'abcd'), false)
})
