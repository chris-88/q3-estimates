import { useQuery } from '@tanstack/react-query'
import {
  EnquiryPrefillResponseSchema,
  HouseStatusResponseSchema,
  type EnquiryPrefill,
  type HouseStatusResponse,
} from '@/lib/estimate'
import { FunctionError, callTraderFunction } from './functions'

/**
 * Whether the signed-in user is Q3 Interiors staff ("house"). Asked once after sign-in and then
 * at most every few hours; the server asks the booking system, never this app.
 */
export function useHouseStatus(userId: string) {
  return useQuery({
    queryKey: ['house-status', userId],
    staleTime: 3 * 60 * 60_000,
    retry: 1,
    queryFn: (): Promise<HouseStatusResponse> =>
      callTraderFunction('house-status', {}, HouseStatusResponseSchema),
  })
}

export type PrefillResult =
  | { kind: 'prefill'; enquiry: EnquiryPrefill }
  /** The enquiry exists but its details could not be fetched: carry on, still linked. */
  | { kind: 'unavailable' }
  /** No such enquiry, or not allowed: carry on unlinked. */
  | { kind: 'unknown' }

export async function fetchEnquiryPrefill(enquiryId: string): Promise<PrefillResult> {
  try {
    const response = await callTraderFunction(
      'enquiry-prefill',
      { enquiryId },
      EnquiryPrefillResponseSchema,
    )
    return { kind: 'prefill', enquiry: response.enquiry }
  } catch (error) {
    if (
      error instanceof FunctionError &&
      (error.code === 'not_found' ||
        error.code === 'not_house_member' ||
        error.code === 'bad_request')
    )
      return { kind: 'unknown' }
    return { kind: 'unavailable' }
  }
}

export function useEnquiryPrefill(enquiryId: string | null) {
  return useQuery({
    queryKey: ['enquiry-prefill', enquiryId],
    enabled: enquiryId !== null,
    retry: false,
    gcTime: 0,
    queryFn: () => fetchEnquiryPrefill(enquiryId ?? ''),
  })
}
