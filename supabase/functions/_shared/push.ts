// Push notifications to the tradesman (round 17; vault q3-estimates-push-brief), sent after the
// customer's action has been answered (afterResponse), so a push never fails or delays it. Each
// event is claimed once (private.push_claim); a subscription the push service reports as gone
// (404 or 410) is removed. The words live in PUSH_COPY; the payload carries the customer's first
// name, the action, the price where there is one and the job title, and nothing else about him.
import { formatEuro, formatEuroWhole } from '../_lib/pricing/index.ts'
import type { Db } from './types.ts'
import { sendWebPush, type VapidConfig } from './webpush.ts'

export type PushKind = 'viewed' | 'answer' | 'quote_answer'

/** What push_claim returns for an event. */
export type PushInfo = {
  estimateId: string
  customerName: string | null
  jobTitle: string | null
  answer: string | null
  optionName: string | null
  priceCents: number | null
  subscriptions: { id: string; endpoint: string; p256dh: string; auth: string }[]
}

/** The notification as the app's service worker reads it. */
export type PushPayload = { title: string; body: string; estimateId: string; url: string }

const money = (cents: number) => (cents % 100 === 0 ? formatEuroWhole(cents) : formatEuro(cents))

export const PUSH_COPY = {
  someone: 'Your customer',
  openJob: 'Open the job',
  viewed: (who: string) => `${who} opened your estimate`,
  wantsQuote: (who: string) => `${who} would like a quote`,
  declined: (who: string) => `${who} said no to your estimate`,
  chose: (who: string, option: string, price: string) => `${who} chose ${option}: ${price}`,
  quoteAccepted: (who: string, price: string) => `${who} accepted your quote: ${price}`,
  quoteDeclined: (who: string) => `${who} said no to your quote`,
  answered: (who: string) => `${who} answered`,
} as const

/** The customer's first name only, else "Your customer". */
export function firstName(name: string | null): string {
  const first = (name ?? '').trim().split(/\s+/)[0] ?? ''
  return first.slice(0, 40) || PUSH_COPY.someone
}

export function pushPayload(kind: PushKind, info: PushInfo): PushPayload {
  const who = firstName(info.customerName)
  const price = info.priceCents !== null ? money(info.priceCents) : null
  let title: string
  if (kind === 'viewed') title = PUSH_COPY.viewed(who)
  else if (kind === 'quote_answer')
    title =
      info.answer === 'accepted' && price
        ? PUSH_COPY.quoteAccepted(who, price)
        : info.answer === 'declined'
          ? PUSH_COPY.quoteDeclined(who)
          : PUSH_COPY.answered(who)
  else if (info.answer === 'chose' && info.optionName && price)
    title = PUSH_COPY.chose(who, info.optionName, price)
  else if (info.answer === 'wants_quote') title = PUSH_COPY.wantsQuote(who)
  else if (info.answer === 'declined') title = PUSH_COPY.declined(who)
  else title = PUSH_COPY.answered(who)
  return {
    title,
    body: info.jobTitle?.trim() || PUSH_COPY.openJob,
    estimateId: info.estimateId,
    url: `/#/estimates/${info.estimateId}`,
  }
}

/**
 * Push one event to every phone of the estimate's owner. Returns what each push service answered.
 * Without VAPID keys, nothing is claimed or sent. Never throws.
 */
export async function notifyPush(
  db: Db,
  config: VapidConfig | null,
  kind: PushKind,
  ref: string,
  fetcher: typeof fetch = fetch,
): Promise<number[]> {
  if (!config) return []
  try {
    const info = await db.pushClaim(kind, ref)
    if (!info || info.subscriptions.length === 0) return []
    const payload = pushPayload(kind, info)
    return await Promise.all(
      info.subscriptions.map(async (sub) => {
        const status = await sendWebPush(config, sub, payload, fetcher)
        await db.pushResult(sub.id, status).catch(() => undefined)
        return status
      }),
    )
  } catch {
    console.error('push failed')
    return []
  }
}
