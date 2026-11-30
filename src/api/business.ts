import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import {
  BUSINESS_COLUMNS,
  businessRowSchema,
  formToWrite,
  type BusinessFormValues,
  type BusinessRow,
} from '@/lib/business'
import type { PreparedLogo } from '@/lib/logo-image'
import { parseOne } from '@/lib/tolerant'
import { toApiError } from './errors'

export const businessKey = (userId: string) => ['business', userId] as const

/** The signed-in trader's business, or null before first setup. */
export function useBusiness(userId: string) {
  return useQuery({
    queryKey: businessKey(userId),
    queryFn: async (): Promise<BusinessRow | null> => {
      const { data, error } = await supabase
        .from('businesses')
        .select(BUSINESS_COLUMNS)
        .eq('owner_id', userId)
        .maybeSingle()
      if (error) throw toApiError(error)
      return data === null ? null : parseOne(businessRowSchema, data, 'your business')
    },
  })
}

export type LogoChange = { kind: 'keep' } | { kind: 'remove' } | { kind: 'new'; logo: PreparedLogo }

/** Uploads a new logo when there is one, then creates or updates the business row. */
export function useSaveBusiness(userId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      values,
      logo,
      currentLogoPath,
    }: {
      values: BusinessFormValues
      logo: LogoChange
      currentLogoPath: string | null
    }): Promise<BusinessRow> => {
      let logoPath = currentLogoPath
      if (logo.kind === 'remove') logoPath = null
      if (logo.kind === 'new') {
        // A new name each time: a published estimate can keep pointing at the logo it was sent with.
        const path = `${userId}/logo-${Date.now()}.${logo.logo.extension}`
        const { error } = await supabase.storage
          .from('logos')
          .upload(path, logo.logo.blob, { contentType: logo.logo.type, upsert: false })
        if (error) throw toApiError(error)
        logoPath = path
      }
      const { data, error } = await supabase
        .from('businesses')
        .upsert({ ...formToWrite(values), owner_id: userId, logo_path: logoPath })
        .select(BUSINESS_COLUMNS)
        .single()
      if (error) throw toApiError(error)
      return parseOne(businessRowSchema, data, 'your business')
    },
    onSuccess: (row) => queryClient.setQueryData(businessKey(userId), row),
  })
}

/** A short-lived link to a logo in the private bucket. */
export function useLogoUrl(path: string | null) {
  return useQuery({
    queryKey: ['logo-url', path],
    enabled: path !== null,
    staleTime: 50 * 60_000,
    queryFn: async (): Promise<string> => {
      const { data, error } = await supabase.storage
        .from('logos')
        .createSignedUrl(path ?? '', 60 * 60)
      if (error) throw toApiError(error)
      return data.signedUrl
    },
  })
}
