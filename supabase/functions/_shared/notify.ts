// Tell the tradesman about a customer's answer by email (round 13): claimed at most once per
// answer, then sent; a failure is noted (without the token or the address) and never retried,
// and never reaches the customer. No mailer configured: nothing is claimed or sent.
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
    console.error('answer email failed:', e instanceof SmtpError ? e.code : 'error')
    return 'failed'
  }
}
