import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { z } from 'zod'
import {
  ProcessResponseSchema,
  PublishResponseSchema,
  RevokeResponseSchema,
  emptyScope,
  type Channel,
  type ProcessRequest,
} from '@/lib/estimate'
import type { BusinessRow } from '@/lib/business'
import {
  ESTIMATE_COLUMNS,
  estimateRowSchema,
  newEstimateInsert,
  type EstimateRow,
} from '@/lib/estimate-row'
import { parseOne } from '@/lib/tolerant'
import { supabase } from '@/lib/supabase'
import { toApiError } from './errors'
import { callTraderFunction } from './functions'

const numeric = z.union([z.number(), z.string().transform(Number)]).pipe(z.number().finite())

export const versionSchema = z.object({
  id: z.string(),
  estimate_id: z.string(),
  version_number: z.number().int(),
  lower_cents: numeric,
  upper_cents: numeric,
  created_at: z.string(),
})
export type VersionRow = z.infer<typeof versionSchema>

export const linkSchema = z.object({
  id: z.string(),
  estimate_id: z.string(),
  version_id: z.string(),
  created_at: z.string(),
  expires_at: z.string().nullable(),
  revoked_at: z.string().nullable(),
  first_viewed_at: z.string().nullable(),
  view_count: z.number().int().nullable(),
})
export type LinkRow = z.infer<typeof linkSchema>

const LINK_COLUMNS =
  'id, estimate_id, version_id, created_at, expires_at, revoked_at, first_viewed_at, view_count'

/** Rows parsed one by one: a row this build cannot read is left out, never the whole list. */
function rows<S extends z.ZodType>(schema: S, data: unknown, where: string): z.output<S>[] {
  if (!Array.isArray(data)) return []
  return data.flatMap((row) => {
    const parsed = schema.safeParse(row)
    if (parsed.success) return [parsed.data]
    console.warn(`Q3: left out a ${where} row this version cannot read`)
    return []
  })
}

export type HistoryEntry = {
  estimate: EstimateRow
  version: VersionRow | null
  link: LinkRow | null
}

/** Home's list: estimates, newest first, with their current version's range and latest link. */
export function useEstimateHistory(userId: string) {
  return useQuery({
    queryKey: ['estimates', userId],
    queryFn: async (): Promise<HistoryEntry[]> => {
      const { data, error } = await supabase
        .from('estimates')
        .select(ESTIMATE_COLUMNS)
        .order('updated_at', { ascending: false })
        .limit(100)
      if (error) throw toApiError(error)
      const estimates = rows(estimateRowSchema, data, 'estimate')
      const versionIds = estimates.flatMap((e) =>
        e.current_version_id ? [e.current_version_id] : [],
      )
      const ids = estimates.filter((e) => e.current_version_id).map((e) => e.id)
      const [versions, links] = await Promise.all([
        versionIds.length
          ? supabase
              .from('estimate_versions')
              .select('id, estimate_id, version_number, lower_cents, upper_cents, created_at')
              .in('id', versionIds)
          : Promise.resolve({ data: [], error: null }),
        ids.length
          ? supabase
              .from('share_links')
              .select(LINK_COLUMNS)
              .in('estimate_id', ids)
              .order('created_at', { ascending: false })
          : Promise.resolve({ data: [], error: null }),
      ])
      if (versions.error) throw toApiError(versions.error)
      if (links.error) throw toApiError(links.error)
      const versionById = new Map(
        rows(versionSchema, versions.data, 'version').map((v) => [v.id, v]),
      )
      const latestLink = new Map<string, LinkRow>()
      for (const link of rows(linkSchema, links.data, 'link')) {
        if (!latestLink.has(link.estimate_id)) latestLink.set(link.estimate_id, link)
      }
      return estimates.map((estimate) => ({
        estimate,
        version: estimate.current_version_id
          ? (versionById.get(estimate.current_version_id) ?? null)
          : null,
        link: latestLink.get(estimate.id) ?? null,
      }))
    },
  })
}

export const estimateKey = (id: string) => ['estimate', id] as const

export function useEstimate(id: string) {
  return useQuery({
    queryKey: estimateKey(id),
    queryFn: async (): Promise<EstimateRow | null> => {
      const { data, error } = await supabase
        .from('estimates')
        .select(ESTIMATE_COLUMNS)
        .eq('id', id)
        .maybeSingle()
      if (error) throw toApiError(error)
      return data === null ? null : parseOne(estimateRowSchema, data, 'this estimate')
    },
  })
}

/** The current version and the latest link of a published estimate. */
export function useDelivery(estimate: EstimateRow | null | undefined) {
  const id = estimate?.id ?? ''
  const versionId = estimate?.current_version_id ?? null
  return useQuery({
    queryKey: ['delivery', id, versionId],
    enabled: versionId !== null,
    queryFn: async () => {
      const [version, links] = await Promise.all([
        supabase
          .from('estimate_versions')
          .select('id, estimate_id, version_number, lower_cents, upper_cents, created_at')
          .eq('id', versionId ?? '')
          .maybeSingle(),
        supabase
          .from('share_links')
          .select(LINK_COLUMNS)
          .eq('estimate_id', id)
          .order('created_at', { ascending: false })
          .limit(1),
      ])
      if (version.error) throw toApiError(version.error)
      if (links.error) throw toApiError(links.error)
      return {
        version: version.data ? parseOne(versionSchema, version.data, 'the sent version') : null,
        link: rows(linkSchema, links.data, 'link')[0] ?? null,
      }
    },
  })
}

/** A new estimate with the business's defaults. */
export async function createEstimate(business: BusinessRow): Promise<string> {
  const { data, error } = await supabase
    .from('estimates')
    .insert(newEstimateInsert(business, emptyScope()))
    .select('id')
    .single()
  if (error) throw toApiError(error)
  return parseOne(z.object({ id: z.string() }), data, 'the new estimate').id
}

export type EstimatePatch = Partial<{
  customer_name: string | null
  customer_email: string | null
  customer_phone: string | null
  channel: Channel | null
  draft: unknown
  price_mode: 'detailed' | 'single'
  detailed_inputs: unknown
  single_inputs: unknown
  range_pct: number | null
  tax_mode: string | null
  tax_rate_pct: number | null
}>

export async function saveEstimate(id: string, patch: EstimatePatch) {
  const { error } = await supabase.from('estimates').update(patch).eq('id', id)
  if (error) throw toApiError(error)
}

/** Uploads a recording to the private `audio` bucket; returns its path. */
export async function uploadRecording(args: {
  userId: string
  estimateId: string
  operationId: string
  blob: Blob
}): Promise<string> {
  const type = (args.blob.type.split(';')[0] ?? '').trim() || 'audio/webm'
  const extension = type.split('/')[1]?.replace('mpeg', 'mp3') ?? 'webm'
  const path = `${args.userId}/${args.estimateId}/${args.operationId}.${extension}`
  const { error } = await supabase.storage
    .from('audio')
    .upload(path, args.blob, { contentType: type, upsert: true })
  if (error) throw toApiError(error)
  return path
}

export async function discardRecording(path: string) {
  await supabase.storage.from('audio').remove([path])
}

export function processNotes(request: ProcessRequest) {
  return callTraderFunction('process', request, ProcessResponseSchema)
}

export function usePublish() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (request: {
      estimateId: string
      idempotencyKey: string
      confirmedLowerCents: number
      confirmedUpperCents: number
      channel: Channel
    }) => callTraderFunction('publish', request, PublishResponseSchema),
    onSuccess: (_data, request) => {
      void queryClient.invalidateQueries({ queryKey: estimateKey(request.estimateId) })
      void queryClient.invalidateQueries({ queryKey: ['estimates'] })
    },
  })
}

export function useRevoke() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (estimateId: string) =>
      callTraderFunction('revoke', { estimateId }, RevokeResponseSchema),
    onSuccess: (_data, estimateId) => {
      void queryClient.invalidateQueries({ queryKey: estimateKey(estimateId) })
      void queryClient.invalidateQueries({ queryKey: ['delivery', estimateId] })
      void queryClient.invalidateQueries({ queryKey: ['estimates'] })
    },
  })
}

/** After the share sheet, WhatsApp or the email draft opened. Not delivery evidence. */
export async function markShared(estimateId: string) {
  const { error } = await supabase.rpc('mark_estimate_shared', { p_estimate_id: estimateId })
  if (error) throw toApiError(error)
}
