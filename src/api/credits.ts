import { useMutation, useQuery } from '@tanstack/react-query'
import { z } from 'zod'
import {
  CheckoutResponseSchema,
  CreditSummarySchema,
  readScope,
  type CreditSummary,
} from '@/lib/estimate'
import { supabase } from '@/lib/supabase'
import { toApiError } from './errors'
import { callTraderFunction } from './functions'

export type Summary = CreditSummary & {
  /** Whether top-ups are on, when the server says (a newer field); null when it does not. */
  salesEnabled: boolean | null
}

export const creditSummaryKey = ['credit-summary'] as const

export function useCreditSummary(options: { enabled?: boolean; pollMs?: number | false } = {}) {
  return useQuery({
    queryKey: creditSummaryKey,
    enabled: options.enabled ?? true,
    refetchInterval: options.pollMs ?? false,
    queryFn: async (): Promise<Summary> => {
      const { data, error } = await supabase.rpc('credit_summary')
      if (error) throw toApiError(error)
      const summary = CreditSummarySchema.parse(data)
      const raw = (data ?? {}) as { salesEnabled?: unknown }
      return {
        ...summary,
        salesEnabled: typeof raw.salesEnabled === 'boolean' ? raw.salesEnabled : null,
      }
    },
  })
}

const micros = z.union([z.number(), z.string().transform(Number)]).pipe(z.number().int())

const ledgerRowSchema = z.object({
  id: z.union([z.number(), z.string()]),
  event_type: z.string(),
  amount_micros: micros,
  version_id: z.string().nullable(),
  created_at: z.string(),
})

export type LedgerLine = {
  id: string
  kind: string
  amountMicros: number
  createdAt: string
  /** "Bathroom refit, Aoife Byrne" for lines tied to an estimate. */
  estimate: string | null
}

/** The latest ledger lines, with the estimate each one is about. */
export function useLedger(enabled = true) {
  return useQuery({
    queryKey: ['credit-ledger'],
    enabled,
    queryFn: async (): Promise<LedgerLine[]> => {
      const { data, error } = await supabase
        .from('credit_ledger')
        .select('id, event_type, amount_micros, version_id, created_at')
        .order('id', { ascending: false })
        .limit(20)
      if (error) throw toApiError(error)
      const rows = (Array.isArray(data) ? data : []).flatMap((row) => {
        const parsed = ledgerRowSchema.safeParse(row)
        return parsed.success ? [parsed.data] : []
      })
      const versionIds = [...new Set(rows.flatMap((r) => (r.version_id ? [r.version_id] : [])))]
      const label = new Map<string, string>()
      if (versionIds.length) {
        const versions = await supabase
          .from('estimate_versions')
          .select('id, estimate_id')
          .in('id', versionIds)
        const pairs = (versions.data ?? []) as { id: string; estimate_id: string }[]
        const estimateIds = [...new Set(pairs.map((p) => p.estimate_id))]
        const estimates = estimateIds.length
          ? await supabase
              .from('estimates')
              .select('id, draft, customer_name')
              .in('id', estimateIds)
          : { data: [] }
        const byId = new Map(
          (
            (estimates.data ?? []) as { id: string; draft: unknown; customer_name: string | null }[]
          ).map((e) => [
            e.id,
            [readScope(e.draft).title ?? 'Untitled estimate', e.customer_name]
              .filter(Boolean)
              .join(', '),
          ]),
        )
        for (const p of pairs) {
          const text = byId.get(p.estimate_id)
          if (text) label.set(p.id, text)
        }
      }
      return rows.map((r) => ({
        id: String(r.id),
        kind: r.event_type,
        amountMicros: r.amount_micros,
        createdAt: r.created_at,
        estimate: r.version_id ? (label.get(r.version_id) ?? null) : null,
      }))
    },
  })
}

export function useCheckout() {
  return useMutation({
    mutationFn: () =>
      callTraderFunction('checkout', { product: 'founding_pack' }, CheckoutResponseSchema),
  })
}
