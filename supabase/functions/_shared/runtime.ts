// Wiring for the functions (Deno only): configuration from the functions container's
// environment (docker-compose.q3-estimates.yml in the infra repo), the trader check, and the
// concrete ports. Secrets are read here and never logged.
import { createExtractor, createTranscriber } from './ai.ts'
import { createBridge, type Bridge } from './bridge.ts'
import { createDb } from './db.ts'
import { createStorage } from './storage.ts'
import { createMailer, type Mailer } from './smtp.ts'
import { validVapid, type VapidConfig } from './webpush.ts'
import type { Storage } from './types.ts'

export const env = (name: string) => Deno.env.get(name)?.trim() || null

const supabaseUrl = env('SUPABASE_URL') ?? 'http://api-gw:8000'
const publicUrl = env('SUPABASE_PUBLIC_URL') ?? 'https://api.chrisquinn.ie/q3-estimates'
const anonKey = env('SUPABASE_ANON_KEY')
const serviceKey = env('SUPABASE_SERVICE_ROLE_KEY')

export const db = () => createDb()

export function storage(): Storage | null {
  return serviceKey ? createStorage({ url: supabaseUrl, publicUrl, serviceKey }) : null
}

/**
 * Round 13: the stack's own SMTP account (the one GoTrue sends sign-in codes with), passed to the
 * functions container as Q3E_SMTP_*; null (no email) until it is.
 */
export function mailer(): Mailer | null {
  const host = env('Q3E_SMTP_HOST')
  const from = env('Q3E_SMTP_FROM')
  const port = Number(env('Q3E_SMTP_PORT') ?? '587')
  if (!host || !from || !Number.isInteger(port) || port < 1) return null
  return createMailer({
    host,
    port,
    user: env('Q3E_SMTP_USER'),
    pass: env('Q3E_SMTP_PASS'),
    from,
    fromName: env('Q3E_SMTP_SENDER_NAME') ?? 'Q3 Estimates',
  })
}

/**
 * Round 14: whether customers may answer a quote on its page. On unless Q3E_QUOTE_ACCEPT_ENABLED
 * is "false"; when off, the page shows no answers and public-quote-respond refuses with
 * quote_answers_off (send-and-see only).
 */
export const quoteAnswersEnabled = () => env('Q3E_QUOTE_ACCEPT_ENABLED') !== 'false'

/**
 * Round 17: the VAPID keys for web push (see webpush.ts for the format), or null (no pushes) when
 * any is unset or malformed.
 */
export function vapid(): VapidConfig | null {
  const publicKey = env('Q3E_VAPID_PUBLIC_KEY')
  const privateKey = env('Q3E_VAPID_PRIVATE_KEY')
  const subject = env('Q3E_VAPID_SUBJECT')
  if (!publicKey || !privateKey || !subject) return null
  const config = { publicKey, privateKey, subject }
  return validVapid(config) ? config : null
}

export const extractor = () => createExtractor(env)
/** Audio processing is off unless Q3E_AUDIO_ENABLED=true (off for the first release). */
export const audioEnabled = () => env('Q3E_AUDIO_ENABLED') === 'true'
export const transcriber = () => (audioEnabled() ? createTranscriber(env) : null)

/**
 * The secret that keys the address hash for the public rate limits. Q3E_ADDRESS_SECRET when set;
 * otherwise the service key, which is secret and stable, so the hashes still cannot be reversed.
 */
export const addressSecret = () => env('Q3E_ADDRESS_SECRET') ?? serviceKey ?? 'unset'

/** Sales are off unless Q3E_SALES_ENABLED=true and the Stripe keys are set. */
export const commerceConfig = () => ({
  salesEnabled: env('Q3E_SALES_ENABLED') === 'true',
  secretKey: env('Q3E_STRIPE_SECRET_KEY'),
  webhookSecret: env('Q3E_STRIPE_WEBHOOK_SECRET'),
})

/** The booking system's estimates-bridge, or null when it is not configured. */
export function bridge(): Bridge | null {
  const url = env('Q3E_BRIDGE_URL')
  const secret = env('Q3E_BRIDGE_SECRET')
  const anonKey = env('Q3E_BRIDGE_ANON_KEY')
  return url && secret && anonKey ? createBridge({ url, secret, anonKey }) : null
}

/**
 * Run work after the response when the runtime allows it (Supabase Edge Runtime's
 * EdgeRuntime.waitUntil); otherwise start it and let it finish on its own. Never throws.
 */
export function afterResponse(work: () => Promise<unknown>): void {
  const p = work().catch(() => undefined)
  const runtime = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } })
    .EdgeRuntime
  runtime?.waitUntil?.(p)
}

/** The signed-in trader with their verified email (GoTrue), or null. */
export async function trader(req: Request): Promise<{ id: string; email: string | null } | null> {
  const auth = req.headers.get('authorization')
  if (!auth?.startsWith('Bearer ') || !anonKey) return null
  const res = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: { Authorization: auth, apikey: anonKey },
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) {
    await res.body?.cancel()
    return null
  }
  const user = (await res.json()) as {
    id?: string
    role?: string
    email?: string
    email_confirmed_at?: string | null
  }
  if (!user.id || user.role !== 'authenticated') return null
  // Only an email the sign-in code proved counts.
  const email = user.email && user.email_confirmed_at ? user.email.toLowerCase() : null
  return { id: user.id, email }
}

/** The signed-in trader behind the request's bearer token, checked with GoTrue, or null. */
export async function traderId(req: Request): Promise<string | null> {
  const auth = req.headers.get('authorization')
  if (!auth?.startsWith('Bearer ') || !anonKey) return null
  const res = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: { Authorization: auth, apikey: anonKey },
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) {
    await res.body?.cancel()
    return null
  }
  const user = (await res.json()) as { id?: string; role?: string }
  return user.id && user.role === 'authenticated' ? user.id : null
}
