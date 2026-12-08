import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { FunctionError, callPublicFunction } from '@/api/functions'
import {
  CustomerResponseSchema,
  EstimateResponseRowSchema,
  PublicRespondResponseSchema,
  PublicViewResponseSchema,
  RespondConflictSchema,
  type CustomerResponse,
  type EstimateResponseRow,
} from '@/lib/estimate'
import { supabase } from '@/lib/supabase'
import { toApiError } from './errors'

/*
 * The customer's answer (round 13; docs/backend.md, "For the app builder (round 13)"). The
 * tradesman reads his `estimate_responses` rows; the customer answers through
 * `public-estimate-respond` with the anon key, the token only in the body.
 */

export const responsesKey = ['estimate-responses'] as const

/** All his answers, newest first. A row this build cannot read is dropped, not fatal. */
export function useEstimateResponses(enabled = true) {
  return useQuery({
    queryKey: responsesKey,
    enabled,
    queryFn: async (): Promise<EstimateResponseRow[]> => {
      const { data, error } = await supabase
        .from('estimate_responses')
        .select('id,estimate_id,version_id,answer,message,answered_at,seen_at,option_key')
        .order('answered_at', { ascending: false })
      if (error) throw toApiError(error)
      return (data ?? []).flatMap((row: unknown) => {
        const parsed = EstimateResponseRowSchema.safeParse(row)
        return parsed.success ? [parsed.data] : []
      })
    },
  })
}

/** Clears the Home card for an estimate once he has opened it. */
export function useMarkResponsesSeen() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (estimateId: string) => {
      const { error } = await supabase.rpc('mark_responses_seen', { p_estimate_id: estimateId })
      if (error) throw toApiError(error)
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: responsesKey }),
  })
}

export type RespondOutcome =
  | { kind: 'answered'; response: CustomerResponse }
  /** A different answer was given first: the stored one. */
  | { kind: 'conflict'; response: CustomerResponse }
  | { kind: 'not_available' }

/**
 * Sends the customer's answer. One request per tap (the same answer again is safe). `not_viewed`
 * should not happen (the answers show only after View estimate); if it does, the view is recorded
 * and the answer sent once more, quietly.
 */
export async function sendCustomerAnswer(
  token: string,
  answer: 'wants_quote' | 'declined',
  message: string | null,
): Promise<RespondOutcome> {
  const send = () =>
    callPublicFunction(
      'public-estimate-respond',
      { token, answer, message },
      PublicRespondResponseSchema,
    )
  let result
  try {
    result = await send()
  } catch (error) {
    if (error instanceof FunctionError && error.code === 'conflict') {
      const parsed = RespondConflictSchema.safeParse(error.body)
      if (parsed.success) return { kind: 'conflict', response: parsed.data.response }
    }
    if (error instanceof FunctionError && error.code === 'not_viewed') {
      await callPublicFunction('public-estimate-view', { token }, PublicViewResponseSchema)
      result = await send()
    } else throw error
  }
  return result.status === 'answered'
    ? { kind: 'answered', response: CustomerResponseSchema.parse(result.response) }
    : { kind: 'not_available' }
}
