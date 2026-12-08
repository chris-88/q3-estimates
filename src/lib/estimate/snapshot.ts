// The public snapshot: the only estimate data a customer ever receives. A strict allowlist built
// from named fields (never by copying the draft), validated with a strict schema so an extra key
// is an error rather than a leak. Never: internal costs, rates, margin, the central price, the
// customer's contact details or the trader's private review flags.
import { z } from 'zod'
import type { BusinessIdentity, ScopeDraft } from './draft.ts'

export const ESTIMATE_NOTICE =
  'This is an estimate, not a fixed-price quotation. The final price depends on the work confirmed with you.'

const line = z.string().min(1).max(300)
const lines = z.array(line).max(50)

export const PublicSnapshotSchema = z.strictObject({
  schemaVersion: z.literal(1),
  business: z.strictObject({
    name: z.string().min(1).max(120),
    /** A short-lived signed URL, filled in when served; always null in the stored copy. */
    logoUrl: z.url().nullable(),
    initials: z.string().max(3).nullable(),
    phone: z.string().max(40).nullable(),
    email: z.string().max(254).nullable(),
  }),
  jobTitle: z.string().min(1).max(120),
  inclusions: lines.min(1),
  exclusions: lines,
  exclusionsNoneSpecified: z.boolean(),
  assumptions: lines,
  customerSupplied: lines,
  range: z.strictObject({
    lowerCents: z.number().int().min(0),
    upperCents: z.number().int().min(0),
  }),
  taxLabel: z.string().min(1).max(60),
  /** YYYY-MM-DD, Europe/Dublin, the day it was published. */
  estimateDate: z.iso.date(),
  notice: z.string().min(1).max(300),
  /** Round 3: sent by Q3 Interiors staff. Show the bundled Q3 Interiors wordmark. */
  house: z.literal(true).optional(),
  /**
   * Round 3: the customer's next step ("Get my quote"). Never stored in the snapshot: served
   * beside it by public-estimate-view, and only ever a https://book.q3interiors.ie/ link.
   */
  nextStep: z
    .strictObject({ label: z.string().min(1).max(60), url: z.url() })
    .refine((s) => isNextStepUrl(s.url))
    .optional(),
})
export type PublicSnapshot = z.infer<typeof PublicSnapshotSchema>

export const NEXT_STEP_HOST = 'book.q3interiors.ie'

/** Only an https link on the booking site may be offered to a customer as a next step. */
export function isNextStepUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 500) return false
  try {
    const url = new URL(value)
    return (
      url.protocol === 'https:' &&
      url.hostname === NEXT_STEP_HOST &&
      url.port === '' &&
      url.username === '' &&
      url.password === ''
    )
  } catch {
    return false
  }
}

/** The house (Q3 Interiors) as the sender: what house-status returns. */
export type House = { name: string; phone: string | null; email: string | null }

/** House estimates always say "VAT included" (the agreed Q3 meaning of an estimate). */
export const HOUSE_TAX_MODE = 'included'

/** A house member's sender identity for canPublish: the house details, VAT included. */
export function houseIdentity(house: House) {
  return {
    name: house.name,
    email: house.email,
    phone: house.phone,
    taxMode: HOUSE_TAX_MODE,
    taxRatePct: null,
  }
}

/**
 * A house member's estimate as publish prices it: VAT included at the default rate (13.5%),
 * whatever the estimate itself says. Previews use it too, so they match the server.
 */
export function asHouseEstimate<T extends { taxMode: string | null; taxRatePct: number | null }>(
  estimate: T,
): T {
  return { ...estimate, taxMode: HOUSE_TAX_MODE, taxRatePct: null }
}

export type SnapshotBusiness = BusinessIdentity & { initials: string | null }

/** Initials from a business name when the trader set none: "Doyle Plumbing" -> "DP". */
export function initialsFor(name: string): string {
  const letters = name
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/[^\p{L}\p{N}]/gu, '').charAt(0))
    .filter(Boolean)
  return letters.slice(0, 2).join('').toUpperCase() || '?'
}

/** The calendar date in Dublin for a moment, as YYYY-MM-DD. */
export function dublinDate(at: Date): string {
  return at.toLocaleDateString('en-CA', { timeZone: 'Europe/Dublin' })
}

const confirmedTexts = (items: ScopeDraft['inclusions']) =>
  items.filter((i) => i.confirmed).map((i) => i.text)

/** Build the stored snapshot from a draft that passed `canPublish`. Throws if it does not fit. */
export function buildPublicSnapshot(args: {
  scope: ScopeDraft
  business: SnapshotBusiness
  range: { lowerCents: number; upperCents: number }
  taxLabel: string
  publishedAt: Date
  /** Round 3: a house estimate (logo comes from the app, not storage). */
  house?: boolean
}): PublicSnapshot {
  const { scope, business } = args
  const name = (business.name ?? '').trim()
  const exclusions = confirmedTexts(scope.exclusions)
  return PublicSnapshotSchema.parse({
    schemaVersion: 1,
    business: {
      name,
      logoUrl: null,
      initials: business.initials?.trim() || initialsFor(name),
      phone: business.phone?.trim() || null,
      email: business.email?.trim() || null,
    },
    jobTitle: (scope.title ?? '').trim(),
    inclusions: confirmedTexts(scope.inclusions),
    exclusions,
    exclusionsNoneSpecified: exclusions.length === 0 && scope.exclusionsNoneSpecified,
    assumptions: confirmedTexts(scope.assumptions),
    customerSupplied: confirmedTexts(scope.customerSupplied),
    range: { lowerCents: args.range.lowerCents, upperCents: args.range.upperCents },
    taxLabel: args.taxLabel,
    estimateDate: dublinDate(args.publishedAt),
    notice: ESTIMATE_NOTICE,
    ...(args.house ? { house: true } : {}),
  })
}
