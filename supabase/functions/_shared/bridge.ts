// The booking system's estimates-bridge (q3-interiors), server to server, as documented in
// q3-interiors docs/estimates-bridge.md. Every call is a POST of { action, ... } (snake_case
// fields) with the shared secret in `x-q3-bridge-secret` and the booking stack's anon key as
// `apikey` and `Authorization: Bearer` (its router requires a JWT). No Origin is sent.
// Answers are read defensively: camelCase or snake_case, extra fields ignored, anything
// unreadable treated as a failure (never as "staff").
import { isNextStepUrl, type House } from '../_lib/estimate/index.ts'

export type BridgeConfig = { url: string; secret: string; anonKey: string }

/** `admin` (round 6): a Q3 admin may read the tradesmen list. Absent counts as false. */
export type StaffCheck = { staff: false } | { staff: true; house: House; admin: boolean }

export type Prefill = {
  customerName: string | null
  area: string | null
  projectType: string | null
  description: string | null
  phone: string | null
  email: string | null
  /** The "Get my quote" link, only if it is on book.q3interiors.ie. */
  quoteRequestUrl: string | null
}

export type EstimateEvent = {
  enquiryId: string
  staffEmail: string
  kind: 'sent' | 'viewed' | 'withdrawn' | 'answered'
  estimateId: string
  version: number
  rangeLowCents: number
  rangeHighCents: number
  vatLabel: string | null
  at: string
  /** Round 13, kind 'answered': the customer's answer ('wants_quote' | 'declined') and message. */
  answer?: string
  message?: string | null
}

export class BridgeError extends Error {
  constructor(readonly code: string) {
    super(code)
  }
  /** The bridge refused the request itself (404 not found, 400 bad request or range): a retry
   *  cannot succeed. */
  get permanent(): boolean {
    return this.code === 'status_404' || this.code === 'status_400'
  }
}

export interface Bridge {
  staffCheck(email: string): Promise<StaffCheck>
  /** null when the enquiry does not exist (or is not visible to this staff member). */
  enquiryPrefill(enquiryId: string, staffEmail: string): Promise<Prefill | null>
  /** Returns the "Get my quote" link the bridge mints on `sent` (null otherwise). */
  estimateEvent(event: EstimateEvent): Promise<{ quoteRequestUrl: string | null }>
}

type Json = Record<string, unknown>

const pick = (o: Json | undefined, ...keys: string[]): unknown => {
  if (!o) return undefined
  for (const k of keys) if (o[k] !== undefined) return o[k]
  return undefined
}
const text = (v: unknown, max = 2000): string | null =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null
const obj = (v: unknown): Json | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : undefined

export function readStaffCheck(body: unknown): StaffCheck {
  const b = obj(body)
  const staff = pick(b, 'staff', 'isStaff', 'is_staff', 'active')
  if (staff !== true) {
    if (staff === false) return { staff: false }
    throw new BridgeError('bad_answer')
  }
  const h = obj(pick(b, 'house', 'business')) ?? b
  const name = text(
    pick(h, 'name', 'houseName', 'house_name', 'businessName', 'business_name'),
    120,
  )
  return {
    staff: true,
    admin: pick(b, 'admin', 'is_admin', 'isAdmin') === true,
    house: {
      name: name ?? 'Q3 Interiors',
      phone: text(pick(h, 'phone', 'housePhone', 'house_phone'), 40),
      email: text(pick(h, 'email', 'houseEmail', 'house_email'), 254),
    },
  }
}

export function readPrefill(body: unknown): Prefill {
  const b = obj(body)
  const e = obj(pick(b, 'enquiry', 'prefill')) ?? b
  if (!e) throw new BridgeError('bad_answer')
  const url = pick(
    e,
    'quoteRequestUrl',
    'quote_request_url',
    'getMyQuoteUrl',
    'quoteUrl',
    'quote_url',
  )
  return {
    customerName: text(pick(e, 'customerName', 'customer_name', 'name'), 120),
    area: text(pick(e, 'where', 'area', 'location'), 300),
    projectType: text(pick(e, 'project_type', 'projectType'), 120),
    description: text(pick(e, 'summary', 'description'), 5000),
    phone: text(pick(e, 'phone'), 40),
    email: text(pick(e, 'email'), 254),
    quoteRequestUrl: isNextStepUrl(url) ? url : null,
  }
}

export function createBridge(config: BridgeConfig, fetcher: typeof fetch = fetch): Bridge {
  async function call(action: string, payload: Json): Promise<{ status: number; body: unknown }> {
    let res: Response
    try {
      res = await fetcher(config.url, {
        method: 'POST',
        headers: {
          apikey: config.anonKey,
          Authorization: `Bearer ${config.anonKey}`,
          'x-q3-bridge-secret': config.secret,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action, ...payload }),
        signal: AbortSignal.timeout(5_000),
      })
    } catch {
      throw new BridgeError('unreachable')
    }
    let body: unknown = null
    try {
      body = await res.json()
    } catch {
      // A non-JSON answer is read as an error below.
    }
    return { status: res.status, body }
  }

  return {
    async staffCheck(email) {
      const r = await call('staff_check', { email })
      if (r.status !== 200) throw new BridgeError(`status_${r.status}`)
      return readStaffCheck(r.body)
    },
    async enquiryPrefill(enquiryId, staffEmail) {
      const r = await call('enquiry_prefill', { enquiry_id: enquiryId, staff_email: staffEmail })
      if (r.status === 404) return null
      if (r.status !== 200) throw new BridgeError(`status_${r.status}`)
      const b = obj(r.body)
      if (b && (b.error === 'not_found' || b.found === false)) return null
      return readPrefill(r.body)
    },
    async estimateEvent(event) {
      const r = await call('estimate_event', {
        enquiry_id: event.enquiryId,
        staff_email: event.staffEmail,
        kind: event.kind,
        estimate_id: event.estimateId,
        version: event.version,
        ...(event.kind === 'sent'
          ? { low_cents: event.rangeLowCents, high_cents: event.rangeHighCents }
          : {}),
        ...(event.vatLabel ? { vat_label: event.vatLabel.slice(0, 60) } : {}),
        ...(event.kind === 'answered'
          ? { answer: event.answer, message: event.message?.slice(0, 500) ?? null }
          : {}),
        at: event.at,
      })
      // A repeat of the same estimate, version and kind is a no-op there (duplicate: true).
      if (r.status < 200 || r.status >= 300) throw new BridgeError(`status_${r.status}`)
      const url = pick(obj(r.body), 'quote_request_url', 'quoteRequestUrl')
      return { quoteRequestUrl: isNextStepUrl(url) ? url : null }
    },
  }
}
