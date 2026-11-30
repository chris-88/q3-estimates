import type { z } from 'zod'
import {
  newItemId,
  type DraftSuggestionsSchema,
  type ScopeDraft,
  type ScopeItem,
} from '@/lib/estimate'

type Suggestions = z.infer<typeof DraftSuggestionsSchema>
type SuggestedItem = Suggestions['inclusions'][number]

const LISTS = ['inclusions', 'exclusions', 'assumptions', 'customerSupplied'] as const

function asUnconfirmed(items: SuggestedItem[]): ScopeItem[] {
  return items
    .map((item) => item.text.trim().slice(0, 300))
    .filter((text) => text.length > 0)
    .map((text) => ({ id: newItemId(), text, confirmed: false, source: 'ai' as const }))
}

/**
 * Adds an AI reading to the trader's draft. Nothing is confirmed for them: every suggested line
 * arrives unticked, and a title or address only fills a blank. Figures are not touched here; the
 * screen offers them for the trader to use.
 */
export function mergeSuggestions(
  scope: ScopeDraft,
  customerName: string | null,
  suggestions: Suggestions,
): { scope: ScopeDraft; customerName: string | null } {
  const next: ScopeDraft = {
    ...scope,
    title: scope.title ?? (suggestions.title?.trim().slice(0, 120) || null),
    jobAddress: scope.jobAddress ?? (suggestions.jobAddress?.trim().slice(0, 300) || null),
    reviewFlags: [...scope.reviewFlags, ...suggestions.reviewFlags].slice(0, 20),
  }
  for (const list of LISTS) {
    next[list] = [...scope[list], ...asUnconfirmed(suggestions[list])].slice(0, 50)
  }
  return {
    scope: next,
    customerName: customerName ?? (suggestions.customerName?.trim().slice(0, 120) || null),
  }
}
