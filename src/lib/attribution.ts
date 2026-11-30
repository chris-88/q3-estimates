import { captureAttribution, type Attribution } from '@/lib/profile'

/*
 * Where a sign-up came from: captured on the first load of the landing page or sign-in (the
 * campaign tags, the referrer's host only, the landing path), kept for this tab in sessionStorage,
 * and written once after the first sign-in (`record_signup_attribution`). The tags are then
 * removed from the address bar. No cookies, no third-party scripts.
 */
const KEY = 'q3.estimates.attribution'
const TAGS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'utm_id']

export function readAttribution(): Attribution | null {
  try {
    const raw = window.sessionStorage.getItem(KEY)
    return raw ? (JSON.parse(raw) as Attribution) : null
  } catch {
    return null
  }
}

export function forgetAttribution() {
  try {
    window.sessionStorage.removeItem(KEY)
  } catch {
    // Nothing to forget.
  }
}

/** The address without campaign tags, before or after the #. */
export function withoutTags(href: string): string {
  const url = new URL(href)
  for (const tag of TAGS) url.searchParams.delete(tag)
  const [route, query] = url.hash.split('?')
  if (query !== undefined) {
    const params = new URLSearchParams(query)
    for (const tag of TAGS) params.delete(tag)
    const rest = params.toString()
    url.hash = rest ? `${route}?${rest}` : (route ?? '')
  }
  return url.toString()
}

/** On the first load in this tab only: keep where the visit came from, then tidy the address. */
export function captureOnce(now = new Date()) {
  if (typeof window === 'undefined') return
  try {
    if (window.sessionStorage.getItem(KEY) === null) {
      const attribution = captureAttribution(window.location.href, document.referrer, now)
      window.sessionStorage.setItem(KEY, JSON.stringify(attribution))
    }
  } catch {
    // Storage blocked: nothing is kept.
  }
  const tidy = withoutTags(window.location.href)
  if (tidy !== window.location.href) window.history.replaceState(window.history.state, '', tidy)
}
