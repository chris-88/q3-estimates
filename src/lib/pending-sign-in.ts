import { z } from 'zod'

/*
 * The email a code was sent to, kept across the app being closed while the trader checks their
 * mail (an installed iPhone app is often unloaded in the background). Codes last an hour, so the
 * pending step does too. Stored per device in localStorage; never the code itself.
 */
const KEY = 'q3.estimates.pendingSignIn'
const LIFETIME_MS = 60 * 60_000

const pendingSchema = z.object({ email: z.string(), sentAt: z.number() })
export type PendingSignIn = z.infer<typeof pendingSchema>

export function readPendingSignIn(now = Date.now()): PendingSignIn | null {
  try {
    const raw = window.localStorage.getItem(KEY)
    if (!raw) return null
    const parsed = pendingSchema.safeParse(JSON.parse(raw))
    if (!parsed.success || now - parsed.data.sentAt > LIFETIME_MS) return null
    return parsed.data
  } catch {
    return null
  }
}

export function savePendingSignIn(pending: PendingSignIn) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(pending))
  } catch {
    // Storage blocked: the code step still works until the page is closed.
  }
}

export function clearPendingSignIn() {
  try {
    window.localStorage.removeItem(KEY)
  } catch {
    // Nothing to clear.
  }
}
