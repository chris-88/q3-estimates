// The private estimate draft: the scope the trader edits (stored as `estimates.draft`), the
// pricing inputs for both modes (kept side by side, so switching modes loses nothing), the
// delivery destination, and `canPublish`, the brief's "Before sharing" rule.
import { z } from 'zod'
import {
  calculatePrice,
  MAX_CENTS,
  taxLabel,
  type DetailedInput,
  type PriceError,
  type PriceInput,
  type PriceMode,
  type PriceQuote,
  type PriceTax,
  type SingleInput,
} from '../pricing/index.ts'

export const newItemId = (): string => crypto.randomUUID()

// ---------------------------------------------------------------------------------------------
// Scope (estimates.draft)
// ---------------------------------------------------------------------------------------------

export const ScopeItemSchema = z.object({
  id: z.string().min(1).max(64),
  text: z.string().trim().min(1).max(300),
  /** Only confirmed items are published; AI suggestions start unconfirmed. */
  confirmed: z.boolean(),
  /** 'ai' or 'trader'; a value from a newer release reads as 'trader'. */
  source: z.enum(['ai', 'trader']).catch('trader'),
})
export type ScopeItem = z.infer<typeof ScopeItemSchema>

const itemList = z.array(ScopeItemSchema).max(50)

export const ScopeDraftSchema = z.object({
  title: z.string().trim().max(120).nullable(),
  jobAddress: z.string().trim().max(300).nullable(),
  inclusions: itemList,
  exclusions: itemList,
  /** The trader's explicit "none specified" instead of listing exclusions. */
  exclusionsNoneSpecified: z.boolean(),
  assumptions: itemList,
  customerSupplied: itemList,
  /** Private review flags from the AI pass; never published. */
  reviewFlags: z.array(z.string().max(300)).max(20),
})
export type ScopeDraft = z.infer<typeof ScopeDraftSchema>

export const emptyScope = (): ScopeDraft => ({
  title: null,
  jobAddress: null,
  inclusions: [],
  exclusions: [],
  exclusionsNoneSpecified: false,
  assumptions: [],
  customerSupplied: [],
  reviewFlags: [],
})

/**
 * Read a stored draft without ever failing the screen: unknown keys are ignored, a malformed item
 * is dropped, and anything unreadable falls back to empty. (Writes use ScopeDraftSchema.)
 */
export function readScope(value: unknown): ScopeDraft {
  const base = emptyScope()
  if (!value || typeof value !== 'object') return base
  const v = value as Record<string, unknown>
  const str = (x: unknown, max: number) =>
    typeof x === 'string' && x.trim() ? x.trim().slice(0, max) : null
  const list = (x: unknown): ScopeItem[] =>
    Array.isArray(x)
      ? x.flatMap((item) => {
          const parsed = ScopeItemSchema.safeParse(item)
          return parsed.success ? [parsed.data] : []
        })
      : []
  return {
    title: str(v.title, 120),
    jobAddress: str(v.jobAddress, 300),
    inclusions: list(v.inclusions),
    exclusions: list(v.exclusions),
    exclusionsNoneSpecified: v.exclusionsNoneSpecified === true,
    assumptions: list(v.assumptions),
    customerSupplied: list(v.customerSupplied),
    reviewFlags: Array.isArray(v.reviewFlags)
      ? v.reviewFlags.filter((f): f is string => typeof f === 'string').slice(0, 20)
      : [],
  }
}

// ---------------------------------------------------------------------------------------------
// Pricing inputs (estimates.price_mode, detailed_inputs, single_inputs, range_pct)
// ---------------------------------------------------------------------------------------------

const cents = z.number().int().min(0).max(MAX_CENTS).nullable()
const pct = z.number().finite().min(0).max(999.99).nullable()

export const DetailedInputSchema = z.object({
  materialsCents: cents,
  labour: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('days'),
      days: z.number().finite().min(0).max(1000).nullable(),
      dailyRateCents: cents,
    }),
    z.object({ kind: z.literal('total'), totalCents: cents }),
  ]),
  otherCostsCents: z.array(z.number().int().min(0).max(MAX_CENTS)).max(50).optional(),
  companyCostPct: pct,
  profitPct: pct,
}) satisfies z.ZodType<DetailedInput>

export const SingleInputSchema = z.object({ centralCents: cents }) satisfies z.ZodType<SingleInput>

export const PriceModeSchema = z.enum(['detailed', 'single'])

/** Both modes' inputs, kept together; `mode` picks the active one. */
export type PricingState = {
  mode: PriceMode
  detailed: DetailedInput
  single: SingleInput
  rangePct: number | null
}

export const emptyDetailed = (): DetailedInput => ({
  materialsCents: null,
  labour: { kind: 'days', days: null, dailyRateCents: null },
  otherCostsCents: [],
  companyCostPct: null,
  profitPct: null,
})

/** Switching mode changes only `mode`; the other mode's inputs are kept as they were. */
export function switchMode(state: PricingState, mode: PriceMode): PricingState {
  return { ...state, mode }
}

/** The active mode's inputs, in the shape the pricing engine takes. */
export function activePriceInput(state: PricingState): PriceInput {
  return state.mode === 'single'
    ? { mode: 'single', single: state.single, rangePct: state.rangePct }
    : { mode: 'detailed', detailed: state.detailed, rangePct: state.rangePct }
}

// ---------------------------------------------------------------------------------------------
// Delivery
// ---------------------------------------------------------------------------------------------

/** 'share' is the phone's share sheet: the trader picks the app, so no destination is needed. */
export const ChannelSchema = z.enum(['whatsapp', 'email', 'share'])
export type Channel = z.infer<typeof ChannelSchema>

export const EmailSchema = z.email().max(254)

/** 7 to 15 digits, with an optional leading + and spaces, dashes, dots or brackets. */
export function isValidPhone(phone: string | null | undefined): boolean {
  if (!phone) return false
  const trimmed = phone.trim()
  if (!/^\+?[\d\s\-().]+$/.test(trimmed)) return false
  const digits = trimmed.replace(/\D/g, '')
  return digits.length >= 7 && digits.length <= 15
}

/**
 * The number for a wa.me link: digits only, in international form. An Irish number written
 * locally (08x...) becomes 3538x...; a 00 prefix becomes the country code.
 */
export function whatsAppNumber(phone: string): string | null {
  if (!isValidPhone(phone)) return null
  const trimmed = phone.trim()
  const digits = trimmed.replace(/\D/g, '')
  if (trimmed.startsWith('+')) return digits
  if (digits.startsWith('00')) return digits.slice(2)
  if (digits.startsWith('0')) return `353${digits.slice(1)}`
  return digits
}

export type Delivery = {
  channel: string | null
  customerEmail: string | null
  customerPhone: string | null
}

// ---------------------------------------------------------------------------------------------
// canPublish
// ---------------------------------------------------------------------------------------------

/** The business fields an estimate needs (a businesses row, camel-cased). */
export type BusinessIdentity = {
  name: string | null
  email: string | null
  phone: string | null
  taxMode: string | null
  taxRatePct: number | null
}

export type EstimateForPublish = {
  scope: ScopeDraft
  pricing: PricingState
  delivery: Delivery
  /** The estimate's own tax choice; null uses the business default. */
  taxMode: string | null
  taxRatePct: number | null
}

export type MissingCode =
  | 'business_name'
  | 'business_contact'
  | 'title'
  | 'inclusion'
  | 'exclusions'
  | 'unconfirmed_items'
  | 'price'
  | 'price_zero'
  | 'tax'
  | 'channel'
  | 'destination'

export type Missing = { code: MissingCode; priceErrors?: PriceError[] }

export type PublishCheck =
  { ok: true; quote: PriceQuote; taxLabel: string } | { ok: false; missing: Missing[] }

/** The effective tax choice: the estimate's own, else the business default. */
export function effectiveTax(estimate: EstimateForPublish, business: BusinessIdentity) {
  return estimate.taxMode && estimate.taxMode !== 'unset'
    ? { mode: estimate.taxMode, ratePct: estimate.taxRatePct }
    : { mode: business.taxMode, ratePct: business.taxRatePct }
}

/**
 * The tax to price with (pass it as `tax` to calculatePrice): the effective mode, and for "VAT
 * included" the estimate's own rate, else the business's when the business is also "VAT
 * included", else none (so 13.5% is used). A business's "plus VAT" rate is never added.
 */
export function priceTax(
  estimate: Pick<EstimateForPublish, 'taxMode' | 'taxRatePct'>,
  business: Pick<BusinessIdentity, 'taxMode' | 'taxRatePct'>,
): PriceTax {
  const tax = effectiveTax(estimate as EstimateForPublish, business as BusinessIdentity)
  if (tax.mode !== 'included') return { mode: tax.mode, ratePct: tax.ratePct }
  const businessRate = business.taxMode === 'included' ? business.taxRatePct : null
  return { mode: 'included', ratePct: estimate.taxRatePct ?? businessRate ?? null }
}

/**
 * What is still missing before this estimate can be shared (the brief's "Before sharing" rule):
 * business identity and contact, a job title, at least one confirmed inclusion, confirmed
 * exclusions or an explicit "none specified", no unchecked AI suggestions left in the lists, a
 * valid price and range in the active mode, a tax treatment, and a valid destination for the
 * channel. A detailed breakdown is never required in single-price mode.
 */
export function canPublish(estimate: EstimateForPublish, business: BusinessIdentity): PublishCheck {
  const missing: Missing[] = []
  const { scope, delivery } = estimate

  if (!business.name?.trim()) missing.push({ code: 'business_name' })
  const contactOk =
    EmailSchema.safeParse(business.email?.trim() ?? '').success || isValidPhone(business.phone)
  if (!contactOk) missing.push({ code: 'business_contact' })

  if (!scope.title?.trim()) missing.push({ code: 'title' })
  if (!scope.inclusions.some((i) => i.confirmed)) missing.push({ code: 'inclusion' })
  const hasConfirmedExclusion = scope.exclusions.some((i) => i.confirmed)
  if (!hasConfirmedExclusion && !scope.exclusionsNoneSpecified) missing.push({ code: 'exclusions' })
  // An unchecked line would silently drop off the customer page; make the trader decide.
  const lists = [scope.inclusions, scope.exclusions, scope.assumptions, scope.customerSupplied]
  if (lists.some((l) => l.some((i) => !i.confirmed))) missing.push({ code: 'unconfirmed_items' })

  const priced = calculatePrice({
    ...activePriceInput(estimate.pricing),
    tax: priceTax(estimate, business),
  })
  if (!priced.ok) missing.push({ code: 'price', priceErrors: priced.errors })
  else if (priced.quote.centralCents <= 0) missing.push({ code: 'price_zero' })

  const tax = effectiveTax(estimate, business)
  const label = taxLabel(tax.mode, tax.ratePct)
  if (!label.ok) missing.push({ code: 'tax' })

  const channel = ChannelSchema.safeParse(delivery.channel)
  if (!channel.success) missing.push({ code: 'channel' })
  else if (
    (channel.data === 'email' && !EmailSchema.safeParse(delivery.customerEmail?.trim()).success) ||
    (channel.data === 'whatsapp' && !isValidPhone(delivery.customerPhone))
  )
    missing.push({ code: 'destination' })

  if (missing.length > 0 || !priced.ok || !label.ok) return { ok: false, missing }
  return { ok: true, quote: priced.quote, taxLabel: label.label }
}
