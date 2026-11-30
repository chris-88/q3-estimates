// What we learn about each tradesman (vault: q3-estimates-trader-profile-brief): the fixed lists,
// the write schemas for the trader's own profile and sign-up attribution, and the reader for the
// Q3-admin-only list. Pure (Zod only); the database checks the same key shapes, and every reader
// tolerates a key it does not know (lists may grow), showing it as the raw key.
import { z } from 'zod'

type Option = { readonly key: string; readonly label: string }

const labels = <T extends readonly Option[]>(list: T) =>
  Object.fromEntries(list.map((o) => [o.key, o.label])) as Record<string, string>

/** Trades: about 20 Irish building trades, plus `other` with free text (`tradeOther`). */
export const TRADES = [
  { key: 'general_builder', label: 'General builder' },
  { key: 'carpenter', label: 'Carpenter / joiner' },
  { key: 'electrician', label: 'Electrician' },
  { key: 'plumber', label: 'Plumber' },
  { key: 'heating', label: 'Heating / gas engineer' },
  { key: 'heat_pumps_solar', label: 'Heat pumps / solar' },
  { key: 'plasterer', label: 'Plasterer' },
  { key: 'drylining', label: 'Drylining / partitions' },
  { key: 'painter', label: 'Painter / decorator' },
  { key: 'tiler', label: 'Tiler' },
  { key: 'flooring', label: 'Flooring' },
  { key: 'roofer', label: 'Roofer' },
  { key: 'bricklayer', label: 'Bricklayer / stonemason' },
  { key: 'kitchen_fitter', label: 'Kitchen fitter' },
  { key: 'bathroom_fitter', label: 'Bathroom fitter' },
  { key: 'windows_doors', label: 'Windows and doors' },
  { key: 'insulation', label: 'Insulation / retrofit' },
  { key: 'groundworks', label: 'Groundworks / drainage' },
  { key: 'landscaping', label: 'Landscaping / paving' },
  { key: 'handyman', label: 'Handyman / maintenance' },
  { key: 'other', label: 'Other' },
] as const

/** The 26 counties of Ireland and the 6 of Northern Ireland, alphabetical. */
export const COUNTIES = [
  { key: 'antrim', label: 'Antrim' },
  { key: 'armagh', label: 'Armagh' },
  { key: 'carlow', label: 'Carlow' },
  { key: 'cavan', label: 'Cavan' },
  { key: 'clare', label: 'Clare' },
  { key: 'cork', label: 'Cork' },
  { key: 'derry', label: 'Derry / Londonderry' },
  { key: 'donegal', label: 'Donegal' },
  { key: 'down', label: 'Down' },
  { key: 'dublin', label: 'Dublin' },
  { key: 'fermanagh', label: 'Fermanagh' },
  { key: 'galway', label: 'Galway' },
  { key: 'kerry', label: 'Kerry' },
  { key: 'kildare', label: 'Kildare' },
  { key: 'kilkenny', label: 'Kilkenny' },
  { key: 'laois', label: 'Laois' },
  { key: 'leitrim', label: 'Leitrim' },
  { key: 'limerick', label: 'Limerick' },
  { key: 'longford', label: 'Longford' },
  { key: 'louth', label: 'Louth' },
  { key: 'mayo', label: 'Mayo' },
  { key: 'meath', label: 'Meath' },
  { key: 'monaghan', label: 'Monaghan' },
  { key: 'offaly', label: 'Offaly' },
  { key: 'roscommon', label: 'Roscommon' },
  { key: 'sligo', label: 'Sligo' },
  { key: 'tipperary', label: 'Tipperary' },
  { key: 'tyrone', label: 'Tyrone' },
  { key: 'waterford', label: 'Waterford' },
  { key: 'westmeath', label: 'Westmeath' },
  { key: 'wexford', label: 'Wexford' },
  { key: 'wicklow', label: 'Wicklow' },
] as const

export const YEARS_TRADING_BANDS = [
  { key: 'lt_2', label: 'Under 2 years' },
  { key: '2_to_5', label: '2 to 5 years' },
  { key: '6_to_10', label: '6 to 10 years' },
  { key: '11_to_20', label: '11 to 20 years' },
  { key: 'gt_20', label: 'Over 20 years' },
] as const

export const TEAM_SIZE_BANDS = [
  { key: 'just_me', label: 'Just me' },
  { key: '2_to_3', label: '2 to 3' },
  { key: '4_plus', label: '4 or more' },
] as const

export const BUSINESS_TYPES = [
  { key: 'sole_trader', label: 'Sole trader' },
  { key: 'limited_company', label: 'Limited company' },
  { key: 'other', label: 'Other' },
] as const

/** The usual job size the trader takes (self-declared) and the size worked out from estimates. */
export const JOB_SIZE_BANDS = [
  { key: 'under_1k', label: 'Under €1,000' },
  { key: '1k_to_5k', label: '€1,000 to €5,000' },
  { key: '5k_to_20k', label: '€5,000 to €20,000' },
  { key: 'over_20k', label: 'Over €20,000' },
] as const

export const HEARD_FROM = [
  { key: 'q3_interiors', label: 'Q3 Interiors' },
  { key: 'friend_or_colleague', label: 'A friend or another tradesman' },
  { key: 'whatsapp_group', label: 'A WhatsApp group' },
  { key: 'facebook', label: 'Facebook' },
  { key: 'instagram', label: 'Instagram' },
  { key: 'tiktok', label: 'TikTok' },
  { key: 'google', label: 'Google' },
  { key: 'trade_supplier', label: 'A builders merchant or supplier' },
  { key: 'other', label: 'Other' },
] as const

/** Job kinds worked out from estimate titles (private.job_kind in SQL keeps the same keys). */
export const JOB_KINDS = [
  { key: 'bathroom', label: 'Bathroom' },
  { key: 'kitchen', label: 'Kitchen' },
  { key: 'extension', label: 'Extension' },
  { key: 'attic', label: 'Attic' },
  { key: 'roofing', label: 'Roofing' },
  { key: 'windows_doors', label: 'Windows and doors' },
  { key: 'electrical', label: 'Electrical' },
  { key: 'plumbing', label: 'Plumbing' },
  { key: 'tiling', label: 'Tiling' },
  { key: 'flooring', label: 'Flooring' },
  { key: 'painting', label: 'Painting' },
  { key: 'garden', label: 'Garden' },
  { key: 'other', label: 'Other' },
] as const

const LABELS = {
  trade: labels(TRADES),
  county: labels(COUNTIES),
  yearsTrading: labels(YEARS_TRADING_BANDS),
  teamSize: labels(TEAM_SIZE_BANDS),
  businessType: labels(BUSINESS_TYPES),
  jobSize: labels(JOB_SIZE_BANDS),
  heardFrom: labels(HEARD_FROM),
  jobKind: labels(JOB_KINDS),
}

/** The label for a key, or the key itself when a newer release added it. */
export function labelFor(list: keyof typeof LABELS, key: string | null | undefined): string | null {
  if (!key) return null
  return LABELS[list][key] ?? key
}

const keysOf = <T extends readonly Option[]>(list: T) =>
  list.map((o) => o.key) as unknown as [T[number]['key'], ...T[number]['key'][]]

/** Websites and Instagram links: https only, 200 characters at most. */
export const WebsiteSchema = z
  .string()
  .trim()
  .max(200)
  .regex(/^https:\/\/[^\s<>"']+$/, 'Start the address with https://')

/**
 * The trader's own profile, as the app writes it to `trader_profiles` (snake_case columns). Trades
 * and counties are required by the app at setup (`profileComplete`); everything else is optional.
 * The tick timestamps and `completed_at` are set by the database, never written by the app.
 */
export const TraderProfileWriteSchema = z.object({
  trades: z
    .array(z.enum(keysOf(TRADES)))
    .min(1)
    .max(TRADES.length),
  trade_other: z.string().trim().max(80).nullable().optional(),
  counties: z
    .array(z.enum(keysOf(COUNTIES)))
    .min(1)
    .max(COUNTIES.length),
  years_trading_band: z.enum(keysOf(YEARS_TRADING_BANDS)).nullable().optional(),
  team_size_band: z.enum(keysOf(TEAM_SIZE_BANDS)).nullable().optional(),
  business_type: z.enum(keysOf(BUSINESS_TYPES)).nullable().optional(),
  vat_registered: z.boolean().nullable().optional(),
  insured: z.boolean().nullable().optional(),
  registrations: z.string().trim().max(200).nullable().optional(),
  job_size_band: z.enum(keysOf(JOB_SIZE_BANDS)).nullable().optional(),
  website: WebsiteSchema.nullable().optional(),
  heard_from: z.enum(keysOf(HEARD_FROM)).nullable().optional(),
  heard_from_other: z.string().trim().max(80).nullable().optional(),
  q3_work_interest: z.boolean().optional(),
  product_emails: z.boolean().optional(),
})
export type TraderProfileWrite = z.infer<typeof TraderProfileWriteSchema>

/** Reading a stored profile: any key is kept (a newer release may add some). */
export const TraderProfileRowSchema = z.looseObject({
  trades: z.array(z.string()).nullable(),
  counties: z.array(z.string()).nullable(),
  q3_work_interest: z.boolean(),
  product_emails: z.boolean(),
  profile_complete: z.boolean(),
})

/** Setup is complete once at least one trade and one county are saved. */
export const profileComplete = (
  p: { trades?: unknown[] | null; counties?: unknown[] | null } | null,
) => !!p && (p.trades?.length ?? 0) > 0 && (p.counties?.length ?? 0) > 0

// ---------------------------------------------------------------------------------------------
// Sign-up attribution: captured on landing, sent once at the first sign-in
// ---------------------------------------------------------------------------------------------

const UTM = /^[A-Za-z0-9 ._~+-]{1,100}$/
const HOST = /^[a-z0-9.-]{1,253}$/
const PATH = /^\/[A-Za-z0-9/_.~#-]{0,199}$/

const clean = (value: string | null | undefined, pattern: RegExp, max: number): string | null => {
  if (!value) return null
  const v = value.trim().slice(0, max)
  return pattern.test(v) ? v : null
}

export type Attribution = {
  utm_source: string | null
  utm_medium: string | null
  utm_campaign: string | null
  utm_content: string | null
  referrer_host: string | null
  landing_path: string | null
  first_seen: string
}

/**
 * What the landing page keeps for attribution: the campaign tags, the referrer's host only (never
 * the full referrer), and the path. Anything that does not match the allowed characters is
 * dropped, not repaired. Our own host is not a referrer.
 */
export function captureAttribution(href: string, referrer: string, now: Date): Attribution {
  let url: URL | null = null
  try {
    url = new URL(href)
  } catch {
    url = null
  }
  // The hash router keeps query strings after the #, as well as before it.
  const params = new URLSearchParams(url?.search ?? '')
  const hashQuery = url?.hash.includes('?') ? url.hash.slice(url.hash.indexOf('?') + 1) : ''
  for (const [k, v] of new URLSearchParams(hashQuery)) if (!params.has(k)) params.set(k, v)
  let host: string | null = null
  try {
    host = referrer ? new URL(referrer).hostname.toLowerCase() : null
  } catch {
    host = null
  }
  if (host && url && host === url.hostname.toLowerCase()) host = null
  const path = url ? `${url.pathname}${url.hash.split('?')[0] ?? ''}` : null
  return {
    utm_source: clean(params.get('utm_source'), UTM, 100),
    utm_medium: clean(params.get('utm_medium'), UTM, 100),
    utm_campaign: clean(params.get('utm_campaign'), UTM, 100),
    utm_content: clean(params.get('utm_content'), UTM, 100),
    referrer_host: clean(host, HOST, 253),
    landing_path: clean(path, PATH, 200),
    first_seen: now.toISOString(),
  }
}

// ---------------------------------------------------------------------------------------------
// The Q3-admin-only list (RPC admin_traders)
// ---------------------------------------------------------------------------------------------

export const ADMIN_SORTS = ['last_active', 'estimates_sent'] as const

/** One row of `admin_traders`. Counts, kinds and bands only; contact only with a tick. */
export const AdminTraderRowSchema = z.looseObject({
  trader_id: z.string(),
  business_name: z.string().nullable(),
  trades: z.array(z.string()).nullable(),
  trade_other: z.string().nullable(),
  counties: z.array(z.string()).nullable(),
  years_trading_band: z.string().nullable(),
  team_size_band: z.string().nullable(),
  business_type: z.string().nullable(),
  vat_registered: z.boolean().nullable(),
  insured: z.boolean().nullable(),
  registrations: z.string().nullable(),
  job_size_band: z.string().nullable(),
  website: z.string().nullable(),
  heard_from: z.string().nullable(),
  heard_from_other: z.string().nullable(),
  q3_work_interest: z.boolean(),
  q3_work_interest_at: z.string().nullable(),
  product_emails: z.boolean(),
  product_emails_at: z.string().nullable(),
  profile_complete: z.boolean(),
  utm_source: z.string().nullable(),
  utm_medium: z.string().nullable(),
  utm_campaign: z.string().nullable(),
  utm_content: z.string().nullable(),
  referrer_host: z.string().nullable(),
  landing_path: z.string().nullable(),
  signed_up_at: z.string(),
  last_active_at: z.string().nullable(),
  estimates_sent: z.number().int(),
  opened_pct: z.number().int().nullable(),
  paying: z.boolean(),
  topups: z.number().int(),
  job_kinds: z.array(z.string()),
  usual_size_band: z.string().nullable(),
  contact_email: z.string().nullable(),
  contact_phone: z.string().nullable(),
  total_count: z.number().int(),
})
export type AdminTraderRow = z.infer<typeof AdminTraderRowSchema>

/** Read the list: a malformed row is dropped rather than failing the screen. */
export function readAdminTraders(rows: unknown): AdminTraderRow[] {
  if (!Array.isArray(rows)) return []
  return rows.flatMap((r) => {
    const parsed = AdminTraderRowSchema.safeParse(r)
    return parsed.success ? [parsed.data] : []
  })
}
