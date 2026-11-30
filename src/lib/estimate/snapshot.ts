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
})
export type PublicSnapshot = z.infer<typeof PublicSnapshotSchema>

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
  })
}
