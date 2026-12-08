import type { HistoryEntry } from '@/api/estimates'
import { formatDay } from '@/components/public-estimate-view'
import {
  STATE_LABELS,
  activePriceInput,
  buildEstimateOptions,
  defaultOptionWords,
  canPublish,
  asHouseEstimate,
  priceTax,
  displayState,
  dublinDate,
  readScope,
  type BusinessIdentity,
} from '@/lib/estimate'
import { calculatePrice, formatEuroRange } from '@/lib/pricing'
import { estimateForPublish, readPricing } from './estimate-row'
import { answerKind, responseLabel, type AnswerKind } from './responses'
import { optionPricesLine } from './options'

export type HistoryLine = {
  title: string
  customer: string | null
  date: string
  range: string | null
  status: string
  /** The customer's answer to the current version (round 13), which outranks the link state. */
  answer: AnswerKind | null
}

/**
 * One row of Home's list. A sent estimate shows the range it went out with; a draft shows the
 * range its current figures give, if they are complete. A state from a newer release shows as
 * "Updated" instead of failing the list.
 */
export function historyLine(
  entry: HistoryEntry,
  business: BusinessIdentity,
  now = new Date(),
  house = false,
  response: { answer: string } | null = null,
  /** Round 15: a tradesman's estimate goes out with three options (a draft shows their prices). */
  options = false,
): HistoryLine {
  const { estimate, version, link } = entry
  // A house member's draft is priced as publish prices it: VAT included at the default rate.
  const forPublish = house
    ? asHouseEstimate(estimateForPublish(estimate))
    : estimateForPublish(estimate)
  const scope = readScope(estimate.draft)
  const publishable = estimate.state === 'draft' ? canPublish(forPublish, business).ok : false
  const state = displayState({
    state: estimate.state,
    publishable,
    linkExpiresAt: link && link.revoked_at === null ? link.expires_at : null,
    now,
  })
  let range: string | null = null
  if (version) range = formatEuroRange(version.lower_cents, version.upper_cents)
  else {
    const pricing = readPricing(estimate)
    const priced = calculatePrice({
      ...activePriceInput(options ? { ...pricing, rangePct: pricing.rangePct ?? 0 } : pricing),
      tax: priceTax(forPublish, business),
    })
    if (priced.ok)
      range =
        options && priced.quote.centralCents > 0
          ? optionPricesLine(
              buildEstimateOptions(priced.quote.centralCents, defaultOptionWords(null), 'general')
                .items,
            )
          : formatEuroRange(priced.quote.lowerCents, priced.quote.upperCents)
  }
  return {
    title: scope.title ?? 'Untitled estimate',
    customer: estimate.customer_name,
    date: formatDay(dublinDate(new Date(version?.created_at ?? estimate.updated_at))),
    range,
    // An answer outranks the link's state: a yes on a withdrawn link is still a customer waiting.
    status: response ? responseLabel(response.answer) : STATE_LABELS[state],
    answer: response ? answerKind(response.answer) : null,
  }
}
