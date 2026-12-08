// Tell the tradesman about a customer's answer by email (round 13): claimed at most once per
// answer, then sent; a failure is never retried and never reaches the customer. When the mail
// server refuses, its code and masked reply (smtp.ts maskReply: no address beyond its domain, no
// SMTP setting, no body, no token) go to the functions log and beside email_claimed_at
// (estimate_responses.email_error). No mailer configured: nothing is claimed or sent.
import { responseEmail } from './response-email.ts'
import { SmtpError, type Mailer } from './smtp.ts'
import type { Db } from './types.ts'

export async function notifyAnswer(
  db: Db,
  mailer: Mailer | null,
  responseId: string,
): Promise<'sent' | 'not_configured' | 'not_sent' | 'failed'> {
  if (!mailer) return 'not_configured'
  try {
    const claim = await db.claimResponseEmail(responseId)
    if (!claim) return 'not_sent'
    await mailer.send(responseEmail(claim))
    return 'sent'
  } catch (e) {
    const reason = e instanceof SmtpError ? (e.reason ? `${e.code}: ${e.reason}` : e.code) : 'error'
    console.error('answer email failed:', reason)
    await db.noteResponseEmailError(responseId, reason).catch(() => undefined)
    return 'failed'
  }
}
