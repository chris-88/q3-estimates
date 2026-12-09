import { z } from 'zod'
import { FunctionError, callPublicFunction } from '@/api/functions'
import type { QuoteKey } from '@/api/quotes'
import { CopyEmailSchema, PublicQuoteEmailResponseSchema } from '@/lib/estimate'

/*
 * "Email me a copy" (round 20; vault `q3-estimates-three-options-brief` v1.6.0; docs/backend.md
 * "Email me a copy (round 20)"). One request per tap with the same token form the page read the
 * quote with, and the address. The address is kept nowhere: not in storage, not in the query
 * cache (a plain call, not a mutation, so no cache holds its variables).
 */

export const EMAIL_COPY_FUNCTION = 'public-quote-email'

/** An unknown status reads as not available, never as sent. */
const TolerantResponse = z.preprocess(
  (raw) =>
    raw && typeof raw === 'object' && (raw as { status?: unknown }).status === 'sent'
      ? raw
      : { status: 'not_available' },
  PublicQuoteEmailResponseSchema,
)

export type EmailCopyOutcome =
  | { kind: 'sent'; maskedEmail: string }
  | { kind: 'bad_address' }
  | { kind: 'limit' }
  | { kind: 'not_sent' }
  | { kind: 'rate_limited' }
  | { kind: 'offline' }
  | { kind: 'unavailable' }
  | { kind: 'failed' }

export async function emailCopy(key: QuoteKey, email: string): Promise<EmailCopyOutcome> {
  // The server's own check first, so a slip never spends a request.
  const address = CopyEmailSchema.safeParse(email)
  if (!address.success) return { kind: 'bad_address' }
  try {
    const result = await callPublicFunction(
      EMAIL_COPY_FUNCTION,
      { ...key, email: address.data },
      TolerantResponse,
    )
    return result.status === 'sent'
      ? { kind: 'sent', maskedEmail: result.maskedEmail }
      : { kind: 'unavailable' }
  } catch (error) {
    if (!(error instanceof FunctionError)) return { kind: 'failed' }
    if (error.code === 'offline') return { kind: 'offline' }
    if (error.code === 'rate_limited') return { kind: 'rate_limited' }
    if (error.code === 'email_limit') return { kind: 'limit' }
    if (error.code === 'bad_email') return { kind: 'bad_address' }
    if (error.code === 'email_not_sent') return { kind: 'not_sent' }
    // A server without the function yet answers 404: said plainly, as not available.
    if (error.status === 404) return { kind: 'unavailable' }
    return { kind: 'failed' }
  }
}
