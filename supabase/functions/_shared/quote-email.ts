// POST public-quote-email (anon key; round 20): "Email me a copy". The customer types an address
// and the stored quote is emailed to it once, from "<Business> via Q3", Reply-To the tradesman.
// The address is used for the one send only: never stored, never logged (a refusal is logged
// with addresses cut to their domain). 3 sends per link, counted without the address.
import {
  maskEmail,
  PublicQuoteEmailRequestSchema,
  QUOTE_EMAIL_LIMIT,
  QuoteSnapshotSchema,
  formatQuoteNumber,
} from '../_lib/estimate/index.ts'
import { clientAddress, hmacHex, sha256Hex } from './crypto.ts'
import { fail, ok, type HandlerResult } from './http.ts'
import { LINK_ORIGIN } from './link.ts'
import { quoteCopyEmail } from './quote-copy-email.ts'
import { maskReply, SmtpError, type Mailer } from './smtp.ts'
import type { Db } from './types.ts'

export type QuoteEmailDeps = { db: Db; mailer: Mailer | null; addressSecret: string }

/** Per address per hour: a burst guard on top of the per-link count. */
export const QUOTE_EMAIL_RATE = 20
const NOT_AVAILABLE = { status: 'not_available' } as const

export async function handlePublicQuoteEmail(
  req: Request,
  body: unknown,
  deps: QuoteEmailDeps,
): Promise<HandlerResult> {
  const address = await hmacHex(clientAddress(req.headers), deps.addressSecret)
  if (!(await deps.db.rateLimitTake('public_quote_email', address, QUOTE_EMAIL_RATE)))
    return fail('rate_limited', 429)
  const parsed = PublicQuoteEmailRequestSchema.safeParse(body)
  if (!parsed.success) {
    const badEmail = parsed.error.issues.some((i) => i.path.at(-1) === 'email')
    const raw = body as { email?: unknown } | null
    return typeof raw?.email === 'string' && badEmail
      ? fail('bad_email', 400)
      : fail('bad_request', 400)
  }
  const { email } = parsed.data
  const token = 'token' in parsed.data ? parsed.data.token : parsed.data.estimateToken
  const linkId = await deps.db.resolveQuoteLink(await sha256Hex(token), !('token' in parsed.data))
  if (!linkId) return ok(NOT_AVAILABLE)
  // Read only: asking for a copy is not a view.
  const read = await deps.db.readQuoteLink(linkId, false)
  if (!read || read.state !== 'live') return ok(NOT_AVAILABLE)
  const snapshot = QuoteSnapshotSchema.safeParse(read.snapshot)
  if (!snapshot.success) return ok(NOT_AVAILABLE)
  if (!deps.mailer) return fail('email_not_sent', 422)
  if (!(await deps.db.claimQuoteEmail(linkId, QUOTE_EMAIL_LIMIT))) return fail('email_limit', 409)

  const mail = quoteCopyEmail(email, {
    snapshot: snapshot.data,
    quoteNumber: formatQuoteNumber(read.quoteNumber),
    option: read.option ?? null,
    deposit: read.deposit ?? null,
    paymentPlan: plan(read.paymentPlan),
    depositTakenOn: read.depositTakenOn ?? null,
    startDate: read.startDate ?? null,
    link: `${LINK_ORIGIN}/${token}`,
  })
  try {
    await deps.mailer.send(mail)
  } catch (e) {
    const reason = e instanceof SmtpError ? `${e.code}${e.reason ? `: ${e.reason}` : ''}` : 'error'
    console.error('quote copy email failed:', maskReply([reason], [email]))
    return fail('email_not_sent', 422)
  }
  return ok({ status: 'sent', maskedEmail: maskEmail(email) })
}

function plan(stored: unknown): { lines: { key: string; cents: number }[] } | null {
  const lines = (stored as { lines?: unknown } | null)?.lines
  if (!Array.isArray(lines)) return null
  const ok = lines.filter(
    (l): l is { key: string; cents: number } =>
      typeof (l as { key?: unknown }).key === 'string' &&
      Number.isSafeInteger((l as { cents?: unknown }).cents),
  )
  return ok.length > 0 ? { lines: ok } : null
}
