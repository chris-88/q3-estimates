/**
 * What went wrong with a sign-in request, in the terms the screen needs. Supabase Auth (GoTrue)
 * reports errors with an HTTP status and an `error_code`; supabase-js surfaces them as `status`
 * and `code`. A fetch that never reached the server has neither.
 */
export type SignInProblem =
  | { kind: 'rate_limited'; retryAfterSeconds: number | null }
  | { kind: 'wrong_code' }
  | { kind: 'invalid_email' }
  | { kind: 'signups_closed' }
  | { kind: 'offline' }
  | { kind: 'other' }

type AuthLikeError = { message?: unknown; status?: unknown; code?: unknown; name?: unknown }

export function classifyAuthError(error: unknown): SignInProblem {
  if (typeof error !== 'object' || error === null) return { kind: 'other' }
  const e = error as AuthLikeError
  const message = typeof e.message === 'string' ? e.message : ''
  const code = typeof e.code === 'string' ? e.code : ''
  const status = typeof e.status === 'number' ? e.status : undefined

  if (status === 429 || code.startsWith('over_') || code === 'too_many_requests') {
    const seconds = /after (\d+) seconds?/i.exec(message)?.[1]
    return { kind: 'rate_limited', retryAfterSeconds: seconds ? Number(seconds) : null }
  }
  if (code === 'otp_expired' || (status === 403 && /token has expired|invalid/i.test(message))) {
    return { kind: 'wrong_code' }
  }
  if (code === 'email_address_invalid' || code === 'validation_failed') {
    return { kind: 'invalid_email' }
  }
  if (code === 'signup_disabled' || code === 'otp_disabled' || code === 'email_provider_disabled') {
    return { kind: 'signups_closed' }
  }
  if (
    e.name === 'AuthRetryableFetchError' ||
    e.name === 'TypeError' ||
    status === 0 ||
    /failed to fetch|network|load failed/i.test(message)
  ) {
    return { kind: 'offline' }
  }
  return { kind: 'other' }
}

/** The sentence the screen shows for a problem. */
export function problemText(problem: SignInProblem): string {
  switch (problem.kind) {
    case 'rate_limited':
      return problem.retryAfterSeconds
        ? `Too many codes asked for. Wait ${problem.retryAfterSeconds} seconds, then try again.`
        : 'Too many codes asked for. Wait a few minutes, then try again.'
    case 'wrong_code':
      return 'That code did not work. It may be mistyped or out of date. Check the latest email, or send a new code.'
    case 'invalid_email':
      return 'That email address does not look right. Check it and try again.'
    case 'signups_closed':
      return 'New accounts are closed for the moment. Try again later.'
    case 'offline':
      return 'Could not reach Q3 Estimates. Check your signal and try again.'
    case 'other':
      return 'Something went wrong on our side. Try again in a minute.'
  }
}
