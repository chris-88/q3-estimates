import { z } from 'zod'
import {
  DetailedInputSchema,
  SingleInputSchema,
  emptyDetailed,
  readScope,
  type BusinessIdentity,
  type EstimateForPublish,
  type Missing,
  type PricingState,
  type ScopeDraft,
} from '@/lib/estimate'
import type { DetailedInput, PriceError, SingleInput } from '@/lib/pricing'
import type { BusinessRow } from './business'

/*
 * An `estimates` row as the app reads and writes it. Reads never fail on data a newer release
 * wrote: the scope goes through `readScope`, pricing inputs fall back to empty, an unknown state or
 * channel stays a plain string.
 */

const numeric = z.union([z.number(), z.string().transform(Number)]).pipe(z.number().finite())

export const estimateRowSchema = z.object({
  id: z.string(),
  state: z.string(),
  customer_name: z.string().nullable(),
  customer_email: z.string().nullable(),
  customer_phone: z.string().nullable(),
  channel: z.string().nullable(),
  draft: z.unknown(),
  price_mode: z.string(),
  detailed_inputs: z.unknown(),
  single_inputs: z.unknown(),
  range_pct: numeric.nullable(),
  tax_mode: z.string().nullable(),
  tax_rate_pct: numeric.nullable(),
  current_version_id: z.string().nullable(),
  published_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
})
export type EstimateRow = z.infer<typeof estimateRowSchema>

export const ESTIMATE_COLUMNS =
  'id, state, customer_name, customer_email, customer_phone, channel, draft, price_mode, detailed_inputs, single_inputs, range_pct, tax_mode, tax_rate_pct, current_version_id, published_at, created_at, updated_at'

export function readDetailed(value: unknown): DetailedInput {
  const parsed = DetailedInputSchema.safeParse(value)
  return parsed.success ? parsed.data : emptyDetailed()
}

export function readSingle(value: unknown): SingleInput {
  const parsed = SingleInputSchema.safeParse(value)
  return parsed.success ? parsed.data : { centralCents: null }
}

export function readPricing(row: EstimateRow): PricingState {
  return {
    mode: row.price_mode === 'single' ? 'single' : 'detailed',
    detailed: readDetailed(row.detailed_inputs),
    single: readSingle(row.single_inputs),
    rangePct: row.range_pct,
  }
}

export function estimateForPublish(row: EstimateRow): EstimateForPublish {
  return {
    scope: readScope(row.draft),
    pricing: readPricing(row),
    delivery: {
      channel: row.channel,
      customerEmail: row.customer_email,
      customerPhone: row.customer_phone,
    },
    taxMode: row.tax_mode,
    taxRatePct: row.tax_rate_pct,
  }
}

export function businessIdentity(business: BusinessRow): BusinessIdentity {
  return {
    name: business.name,
    email: business.email,
    phone: business.phone,
    taxMode: business.tax_mode,
    taxRatePct: business.tax_rate_pct,
  }
}

/** The columns a new estimate starts with: empty scope, the business's saved defaults. */
export function newEstimateInsert(business: BusinessRow | null, scope: ScopeDraft) {
  return {
    draft: scope,
    // Set at onboarding ("I put in one price for each job"); unknown or missing reads as detailed.
    price_mode: business?.default_price_mode === 'single' ? 'single' : 'detailed',
    detailed_inputs: {
      ...emptyDetailed(),
      labour: { kind: 'days', days: null, dailyRateCents: business?.daily_rate_cents ?? null },
      companyCostPct: business?.company_cost_pct ?? null,
      profitPct: business?.profit_pct ?? null,
    } satisfies DetailedInput,
    single_inputs: { centralCents: null } satisfies SingleInput,
    range_pct: business?.range_pct ?? null,
  }
}

const FIELD_NAMES: Record<string, string> = {
  materialsCents: 'Materials',
  'labour.days': 'Days',
  'labour.dailyRateCents': 'Daily pay',
  'labour.totalCents': 'Labour total',
  companyCostPct: 'Running costs',
  profitPct: 'Profit',
  rangePct: 'Range',
  centralCents: 'Price',
}

export function priceErrorText(error: PriceError): string {
  const other = /^otherCostsCents\.(\d+)$/.exec(error.field)
  const name = other
    ? `Other cost ${Number(other[1]) + 1}`
    : (FIELD_NAMES[error.field] ?? 'A figure')
  switch (error.code) {
    case 'required':
      return `${name}: fill this in`
    case 'profit_too_high':
      return `${name}: must be under 100%`
    case 'too_large':
      return `${name}: too large`
    case 'out_of_range':
      return `${name}: must be from 0 to 100%`
    default:
      return `${name}: not a valid figure`
  }
}

/** What the trader still has to do, in their words. Codes from a newer release still show. */
export function missingText(
  missing: { code: string; priceErrors?: Missing['priceErrors'] },
  channel: string | null,
): string {
  switch (missing.code) {
    case 'business_name':
      return 'Your business name (Your account, Business details)'
    case 'business_contact':
      return 'A phone number or email for your business, so the customer can reach you (Your account, Business details)'
    case 'title':
      return 'A job title'
    case 'inclusion':
      return "At least one ticked line under What's included"
    case 'exclusions':
      return "What's not included, or tick None specified"
    case 'unconfirmed_items':
      return 'Suggested lines still to check: tick each one to keep it, or remove it'
    case 'price': {
      const details = (missing.priceErrors ?? []).map(priceErrorText)
      return details.length ? `The price: ${details.join('; ')}` : 'A complete price'
    }
    case 'price_zero':
      return 'A price above €0'
    case 'tax':
      return 'The VAT line for this estimate'
    case 'channel':
      return 'How you will send it'
    case 'destination':
      return channel === 'email'
        ? "The customer's email address"
        : "The customer's mobile number, for WhatsApp"
    default:
      return 'Something else needs attention. Reload the app to see what.'
  }
}
