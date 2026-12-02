import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { z } from 'zod'
import {
  TraderProfileRowSchema,
  TraderProfileWriteSchema,
  readAdminTraders,
  type AdminTraderRow,
  type Attribution,
} from '@/lib/profile'
import { supabase } from '@/lib/supabase'
import { toApiError } from './errors'

/*
 * The trader's own profile (trader_profiles), the one-time sign-up attribution write, and the
 * Q3-admin list (admin_traders). docs/backend.md, "Trader profile and admin list".
 */

export const profileKey = (userId: string) => ['trader-profile', userId] as const

export type ProfileRow = z.infer<typeof TraderProfileRowSchema> & Record<string, unknown>

/** The trader's profile, or null before setup asked for it (accounts from before round 6). */
export function useTraderProfile(userId: string, enabled = true) {
  return useQuery({
    queryKey: profileKey(userId),
    enabled,
    queryFn: async (): Promise<ProfileRow | null> => {
      const { data, error } = await supabase
        .from('trader_profiles')
        .select('*')
        .eq('owner_id', userId)
        .maybeSingle()
      if (error) throw toApiError(error)
      if (data === null) return null
      const parsed = TraderProfileRowSchema.safeParse(data)
      // A row this build cannot read: trust the server's own completeness flag.
      if (!parsed.success)
        return {
          trades: null,
          counties: null,
          q3_work_interest: false,
          product_emails: false,
          profile_complete: (data as { profile_complete?: unknown }).profile_complete === true,
        }
      return parsed.data as ProfileRow
    },
  })
}

const PicksSchema = TraderProfileWriteSchema.pick({
  trades: true,
  counties: true,
  trade_other: true,
})
/** As the screen holds them; checked against the lists before writing. */
export type Picks = { trades: string[]; counties: string[]; trade_other: string | null }

/**
 * Setup's two required answers: updates the row, or creates it. Not an upsert: the trader may
 * update their answers but never the row's owner, which an upsert would also set.
 */
export async function savePicks(userId: string, picks: Picks) {
  const value = PicksSchema.parse(picks)
  const updated = await supabase
    .from('trader_profiles')
    .update(value)
    .eq('owner_id', userId)
    .select('owner_id')
  if (updated.error) throw toApiError(updated.error)
  if ((updated.data ?? []).length > 0) return
  const { error } = await supabase.from('trader_profiles').insert({ owner_id: userId, ...value })
  if (error) throw toApiError(error)
}

const TradesSchema = TraderProfileWriteSchema.pick({ trades: true, trade_other: true })

/**
 * Onboarding's trade question on its own, before the area is known: the table takes a profile
 * with no counties yet (null, never an empty list), so leaving after this step resumes at the area.
 */
export async function saveTrades(
  userId: string,
  picks: { trades: string[]; trade_other: string | null },
) {
  const value = TradesSchema.parse(picks)
  const updated = await supabase
    .from('trader_profiles')
    .update(value)
    .eq('owner_id', userId)
    .select('owner_id')
  if (updated.error) throw toApiError(updated.error)
  if ((updated.data ?? []).length > 0) return
  const { error } = await supabase.from('trader_profiles').insert({ owner_id: userId, ...value })
  if (error) throw toApiError(error)
}

const AboutSchema = TraderProfileWriteSchema.omit({ trades: true, counties: true }).partial()
export type AboutPatch = z.infer<typeof AboutSchema>

/** One optional answer (or a tick) at a time, from "About your business". */
export function useSaveAbout(userId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (patch: AboutPatch) => {
      const value = AboutSchema.parse(patch)
      const { error } = await supabase.from('trader_profiles').update(value).eq('owner_id', userId)
      if (error) throw toApiError(error)
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: profileKey(userId) }),
  })
}

/** Where the sign-up came from: stored by the first call per account, ignored after. */
export async function recordAttribution(a: Attribution): Promise<boolean> {
  const { data, error } = await supabase.rpc('record_signup_attribution', {
    p_utm_source: a.utm_source,
    p_utm_medium: a.utm_medium,
    p_utm_campaign: a.utm_campaign,
    p_utm_content: a.utm_content,
    p_referrer_host: a.referrer_host,
    p_landing_path: a.landing_path,
    p_first_seen: a.first_seen,
  })
  if (error) throw toApiError(error)
  return data === true
}

export type AdminFilters = {
  trade: string | null
  county: string | null
  interest: boolean
  paying: boolean | null
  sort: 'last_active' | 'estimates_sent'
}

export const ADMIN_PAGE = 25

/** The tradesmen list, a page at a time (house admins only; anyone else gets 42501). */
export function useAdminTraders(filters: AdminFilters) {
  return useInfiniteQuery({
    queryKey: ['admin-traders', filters],
    initialPageParam: 0,
    queryFn: async ({ pageParam }): Promise<{ rows: AdminTraderRow[]; total: number }> => {
      const { data, error } = await supabase.rpc('admin_traders', {
        p_trade: filters.trade,
        p_county: filters.county,
        p_interest: filters.interest ? true : null,
        p_paying: filters.paying,
        p_sort: filters.sort,
        p_limit: ADMIN_PAGE,
        p_offset: pageParam,
      })
      if (error) throw toApiError(error)
      const rows = readAdminTraders(data)
      return { rows, total: rows[0]?.total_count ?? 0 }
    },
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((n, p) => n + p.rows.length, 0)
      return last.rows.length === ADMIN_PAGE && loaded < last.total ? loaded : undefined
    },
  })
}
