import { useSyncExternalStore } from 'react'
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { z } from 'zod'
import {
  ProcessResponseSchema,
  PublishResponseSchema,
  RevokeResponseSchema,
  SuggestedFiguresSchema,
  emptyScope,
  type Channel,
  type OptionWords,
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
import type { DepositRule } from '@/lib/deposit'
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

/*
 * Writes from the editor still on their way to the server, per estimate. Leaving the editor
 * writes what is pending in the background (use-autosave); coming back must not read, or start
 * from, the row as it was before that write (UX review 6, finding 2: the edits looked lost, and
 * the next edit then overwrote them with the old values).
 */
const inFlight = new Map<string, Promise<unknown>>()
const writeListeners = new Set<() => void>()
const subscribeWrites = (listener: () => void) => {
  writeListeners.add(listener)
  return () => void writeListeners.delete(listener)
}

/** True while an editor write for this estimate is on its way. */
export function useEstimateWriting(id: string): boolean {
  return useSyncExternalStore(
    subscribeWrites,
    () => inFlight.has(id),
    () => false,
  )
}

/**
 * The editor's save: writes the patch, then puts the row the server now holds into the cache, so
 * the editor opened again starts from what was saved. Tracked while on its way.
 */
export async function saveEstimateDraft(
  queryClient: QueryClient,
  id: string,
  patch: EstimatePatch,
): Promise<void> {
  const write = (async () => {
    const { data, error } = await supabase
      .from('estimates')
      .update(patch)
      .eq('id', id)
      .select(ESTIMATE_COLUMNS)
      .single()
    if (error) throw toApiError(error)
    queryClient.setQueryData(estimateKey(id), parseOne(estimateRowSchema, data, 'this estimate'))
  })()
  inFlight.set(id, write)
  writeListeners.forEach((listener) => listener())
  try {
    await write
  } finally {
    if (inFlight.get(id) === write) inFlight.delete(id)
    writeListeners.forEach((listener) => listener())
  }
}

export function useEstimate(id: string) {
  return useQuery({
    queryKey: estimateKey(id),
    queryFn: async (): Promise<EstimateRow | null> => {
      // Read after any write on its way, never before it.
      await inFlight.get(id)?.catch(() => undefined)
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

export type NewEstimateExtras = {
  /** House members only, at creation only: the staff console enquiry this estimate is for. */
  enquiryRef?: string | null
  customerName?: string | null
  jobAddress?: string | null
  customerPhone?: string | null
  customerEmail?: string | null
}

/** The send-to channel an enquiry's contact details suggest. */
function channelFor(extras: NewEstimateExtras): 'whatsapp' | 'email' | null {
  if (extras.customerPhone) return 'whatsapp'
  if (extras.customerEmail) return 'email'
  return null
}

/** A new estimate with the business's defaults (none for a house member without one). */
export async function createEstimate(
  business: BusinessRow | null,
  extras: NewEstimateExtras = {},
): Promise<string> {
  const scope = { ...emptyScope(), jobAddress: extras.jobAddress?.trim().slice(0, 300) || null }
  const channel = channelFor(extras)
  const { data, error } = await supabase
    .from('estimates')
    .insert({
      ...newEstimateInsert(business, scope),
      ...(extras.enquiryRef ? { enquiry_ref: extras.enquiryRef } : {}),
      ...(extras.customerName ? { customer_name: extras.customerName.trim().slice(0, 120) } : {}),
      ...(extras.customerPhone ? { customer_phone: extras.customerPhone.trim().slice(0, 40) } : {}),
      ...(extras.customerEmail
        ? { customer_email: extras.customerEmail.trim().slice(0, 254) }
        : {}),
      ...(channel ? { channel } : {}),
    })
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
      /** Round 15: three options (a tradesman's estimate); absent: the range, as before. */
      presentation?: 'options'
      options?: { trade: string; words: OptionWords[] }
      /** Round 16: the deposit rule (absent: 10%, as before). */
      deposit?: DepositRule
      /** Round 19: the job length in weeks (null or absent: 4 weeks or less). */
      jobWeeks?: number | null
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

const serverNotesSchema = z.object({
  notes: z.string().nullable().optional(),
  suggested_figures: z.unknown().optional(),
  enquiry_ref: z.string().nullable().optional(),
})

/**
 * The trader's notes and the figures the reading found, kept on the estimate (so another device
 * shows them). Read on their own so a server without those columns yet only loses this, not the
 * screen: any error reads as nothing, and the copy on this phone is used instead.
 */
export function useServerNotes(id: string) {
  return useQuery({
    queryKey: ['estimate-notes', id],
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('estimates')
        .select('notes, suggested_figures, enquiry_ref')
        .eq('id', id)
        .maybeSingle()
      const none = { notes: null, figures: null, enquiryRef: null }
      if (error || !data) return none
      const row = serverNotesSchema.safeParse(data)
      if (!row.success) return none
      const figures = SuggestedFiguresSchema.safeParse(row.data.suggested_figures)
      return {
        notes: row.data.notes ?? null,
        figures: figures.success ? figures.data : null,
        enquiryRef: row.data.enquiry_ref ?? null,
      }
    },
  })
}

/** Best effort: the phone keeps its own copy, so a failure here loses nothing. */
export async function saveServerNotes(
  id: string,
  patch: { notes?: string | null; suggested_figures?: null },
): Promise<void> {
  try {
    await supabase.from('estimates').update(patch).eq('id', id)
  } catch {
    // Kept on the phone.
  }
}
