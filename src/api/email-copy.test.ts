import { afterEach, describe, expect, it, vi } from 'vitest'
import { emailCopy } from '@/api/email-copy'

function answer(status: number, body: unknown) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status }))
}

afterEach(() => vi.unstubAllGlobals())

describe('emailCopy', () => {
  it('sends the token form and the address, and reads the masked address', async () => {
    const fetch = answer(200, { status: 'sent', maskedEmail: 'a••••@example.com' })
    vi.stubGlobal('fetch', fetch)
    expect(await emailCopy({ estimateToken: 'tok' }, ' aoife@example.com ')).toEqual({
      kind: 'sent',
      maskedEmail: 'a••••@example.com',
    })
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toMatch(/\/functions\/v1\/public-quote-email$/)
    expect(JSON.parse(String(init.body))).toEqual({
      estimateToken: 'tok',
      email: 'aoife@example.com',
    })
  })

  it('refuses a slip without a request', async () => {
    const fetch = answer(200, {})
    vi.stubGlobal('fetch', fetch)
    expect(await emailCopy({ token: 't' }, 'aoife@example')).toEqual({ kind: 'bad_address' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([
    [400, { error: 'bad_email' }, 'bad_address'],
    [409, { error: 'email_limit' }, 'limit'],
    [502, { error: 'email_not_sent' }, 'not_sent'],
    [429, { error: 'rate_limited' }, 'rate_limited'],
    [404, { error: 'not_found' }, 'unavailable'],
    [200, { status: 'not_available' }, 'unavailable'],
    [200, { status: 'queued_later' }, 'unavailable'],
    [400, { error: 'bad_request' }, 'failed'],
    [500, { error: 'something_new' }, 'failed'],
  ])('%i %j reads as %s, never as sent', async (status, body, kind) => {
    vi.stubGlobal('fetch', answer(status, body))
    expect(await emailCopy({ token: 't' }, 'aoife@example.com')).toEqual({ kind })
  })
})
