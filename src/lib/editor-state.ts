import {
  ScopeDraftSchema,
  canPublish,
  readScope,
  type BusinessIdentity,
  type Channel,
  type EstimateForPublish,
  type PricingState,
  type PublishCheck,
  type ScopeDraft,
} from '@/lib/estimate'
import { ChannelSchema } from '@/lib/estimate'
import type { EstimatePatch } from '@/api/estimates'
import { readPricing, type EstimateRow } from './estimate-row'

/** Everything the review screen edits, in one value. */
export type EditorState = {
  scope: ScopeDraft
  customerName: string
  customerEmail: string
  customerPhone: string
  channel: Channel | null
  pricing: PricingState
  /** The estimate's own VAT choice; null uses the business default. */
  taxMode: string | null
  taxRatePct: number | null
}

export function editorFromRow(row: EstimateRow): EditorState {
  const channel = ChannelSchema.safeParse(row.channel)
  return {
    scope: readScope(row.draft),
    customerName: row.customer_name ?? '',
    customerEmail: row.customer_email ?? '',
    customerPhone: row.customer_phone ?? '',
    channel: channel.success ? channel.data : null,
    pricing: readPricing(row),
    taxMode: row.tax_mode,
    taxRatePct: row.tax_rate_pct,
  }
}

const blank = (value: string) => (value.trim() === '' ? null : value.trim())

/** The scope as stored: lines with no words are left out, text trimmed to the limits. */
export function cleanScope(scope: ScopeDraft): ScopeDraft {
  const list = (items: ScopeDraft['inclusions']) =>
    items
      .map((item) => ({ ...item, text: item.text.trim().slice(0, 300) }))
      .filter((item) => item.text.length > 0)
  const cleaned: ScopeDraft = {
    ...scope,
    title: scope.title?.trim().slice(0, 120) || null,
    jobAddress: scope.jobAddress?.trim().slice(0, 300) || null,
    inclusions: list(scope.inclusions),
    exclusions: list(scope.exclusions),
    assumptions: list(scope.assumptions),
    customerSupplied: list(scope.customerSupplied),
  }
  return ScopeDraftSchema.parse(cleaned)
}

/** The row update for a save. */
/** "Plus VAT" shows the rate; "VAT included" adds VAT at it (null: the default rate). */
const rateKept = (mode: string | null) => mode === 'plus' || mode === 'included'

export function editorToPatch(state: EditorState): EstimatePatch {
  return {
    draft: cleanScope(state.scope),
    customer_name: blank(state.customerName)?.slice(0, 120) ?? null,
    customer_email: blank(state.customerEmail)?.slice(0, 254) ?? null,
    customer_phone: blank(state.customerPhone)?.slice(0, 40) ?? null,
    channel: state.channel,
    price_mode: state.pricing.mode,
    detailed_inputs: state.pricing.detailed,
    single_inputs: state.pricing.single,
    range_pct: state.pricing.rangePct,
    tax_mode: state.taxMode,
    tax_rate_pct: rateKept(state.taxMode) ? state.taxRatePct : null,
  }
}

export function editorForPublish(state: EditorState): EstimateForPublish {
  return {
    scope: cleanScope(state.scope),
    pricing: state.pricing,
    delivery: {
      channel: state.channel,
      customerEmail: blank(state.customerEmail),
      customerPhone: blank(state.customerPhone),
    },
    taxMode: state.taxMode,
    taxRatePct: rateKept(state.taxMode) ? state.taxRatePct : null,
  }
}

export function checkEditor(state: EditorState, business: BusinessIdentity): PublishCheck {
  return canPublish(editorForPublish(state), business)
}
