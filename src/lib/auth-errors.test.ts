import { classifyAuthError, problemText } from './auth-errors'

describe('classifyAuthError', () => {
  it('reads a rate limit and the wait the server gives', () => {
    const problem = classifyAuthError({
      status: 429,
      code: 'over_email_send_rate_limit',
      message: 'For security purposes, you can only request this after 42 seconds.',
    })
    expect(problem).toEqual({ kind: 'rate_limited', retryAfterSeconds: 42 })
    expect(problemText(problem)).toBe('Too many codes asked for. Wait 42 seconds, then try again.')
    expect(classifyAuthError({ status: 429, message: 'Too many' })).toEqual({
      kind: 'rate_limited',
      retryAfterSeconds: null,
    })
  })

  it('treats a wrong and an expired code the same way', () => {
    expect(
      classifyAuthError({
        status: 403,
        code: 'otp_expired',
        message: 'Token has expired or is invalid',
      }),
    ).toEqual({ kind: 'wrong_code' })
    expect(classifyAuthError({ status: 403, message: 'Token has expired or is invalid' })).toEqual({
      kind: 'wrong_code',
    })
  })

  it('recognises a dropped connection', () => {
    expect(
      classifyAuthError({ name: 'AuthRetryableFetchError', message: 'Failed to fetch' }),
    ).toEqual({ kind: 'offline' })
    expect(classifyAuthError(new TypeError('Load failed'))).toEqual({ kind: 'offline' })
  })

  it('falls back to a plain message for anything else', () => {
    expect(classifyAuthError({ status: 500, message: 'boom' })).toEqual({ kind: 'other' })
    expect(classifyAuthError('nonsense')).toEqual({ kind: 'other' })
    expect(classifyAuthError({ status: 422, code: 'signup_disabled' })).toEqual({
      kind: 'signups_closed',
    })
  })
})
