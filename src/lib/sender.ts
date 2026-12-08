import { asHouseEstimate, houseIdentity, type BusinessIdentity, type House } from '@/lib/estimate'
import type { BusinessRow } from './business'
import { businessIdentity } from './estimate-row'

/*
 * Who an estimate is sent as. A trader sends as their own business; Q3 Interiors staff ("house"
 * members, decided by the booking system) send as Q3 Interiors, need no business setup, and are
 * never charged. Their own business row, if they have one, only supplies pricing defaults.
 */
export type Sender =
  | { kind: 'business'; business: BusinessRow }
  | { kind: 'house'; house: House; business: BusinessRow | null; admin: boolean }

/**
 * An estimate as publish will price it: a house member's always "VAT included" at the default
 * rate (`asHouseEstimate`), whatever its own tax mode says, so a preview never differs from the
 * server's figure (a stale mode on a house draft used to bring `price_changed`).
 */
export function asSent<T extends { taxMode: string | null; taxRatePct: number | null }>(
  sender: Sender,
  estimate: T,
): T {
  return sender.kind === 'house' ? asHouseEstimate(estimate) : estimate
}

export function senderIdentity(sender: Sender): BusinessIdentity {
  return sender.kind === 'house' ? houseIdentity(sender.house) : businessIdentity(sender.business)
}

export function senderName(sender: Sender): string {
  return sender.kind === 'house' ? sender.house.name : sender.business.name
}

/** The business row for pricing defaults, when there is one. */
export function defaultsRow(sender: Sender): BusinessRow | null {
  return sender.business
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function readEnquiryId(value: string | null): string | null {
  return value && UUID.test(value) ? value.toLowerCase() : null
}

/*
 * An enquiry link opened while signed out is kept for this tab only (sessionStorage), so the
 * trader lands back on it after the sign-in code.
 */
const PENDING_KEY = 'q3.estimates.pendingEnquiry'

export function rememberPendingEnquiry(id: string) {
  try {
    window.sessionStorage.setItem(PENDING_KEY, id)
  } catch {
    // Not kept: they open the link again.
  }
}

export function pendingEnquiry(): string | null {
  try {
    return readEnquiryId(window.sessionStorage.getItem(PENDING_KEY))
  } catch {
    return null
  }
}

export function clearPendingEnquiry() {
  try {
    window.sessionStorage.removeItem(PENDING_KEY)
  } catch {
    // Nothing to clear.
  }
}

/** Where to go after signing in: back to a pending enquiry link, else home. */
export function afterSignInPath(): string {
  const id = pendingEnquiry()
  return id ? `/new?enquiry=${id}` : '/home'
}

/** The staff console page of an enquiry. */
export function enquiryConsoleUrl(enquiryId: string): string {
  return `https://staff.q3interiors.ie/#/enquiries/${enquiryId}`
}
