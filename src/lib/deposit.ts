import {
  DEFAULT_DEPOSIT_RULE,
  DEPOSIT_PCT,
  DEPOSIT_PCT_STEP,
  depositFor,
  formatEuro,
  formatEuroWhole,
  type DepositRule,
} from '@/lib/pricing'
import { readDepositRule as readStoredRule } from '@/lib/estimate'
import type { PlanLine } from '@/lib/plan'

/** "€1,000", or "€10.50" when there are cents (small-job options are whole euros, not tens). */
export function formatAmount(cents: number): string {
  return cents % 100 === 0 ? formatEuroWhole(cents) : formatEuro(cents)
}

/*
 * The deposit on a three-options estimate is the tradesman's choice (round 16; vault
 * `q3-estimates-three-options-brief` v1.2.0, "The deposit is the tradesman's choice"): a
 * percentage of the option chosen (0 to 100 in steps of 5, 10 by default) or the cost of
 * materials. The customer never reads the word "materials", and a zero deposit drops the
 * sentence. Every amount the customer or the quote states is the server's.
 */

export type { DepositRule }

export const DEPOSIT_DEFAULT: DepositRule = DEFAULT_DEPOSIT_RULE
export const DEPOSIT_STEP = DEPOSIT_PCT_STEP
export const DEPOSIT_MAX = 100

/**
 * The rule a read carries, or null when it carries none (a server from before round 16, or a
 * hand-sent quote): the screens then read as today, 10%. A rule this build cannot read is the 10%
 * every older version had (the contract's `readDepositRule`); `pct` null for materials is fine.
 */
export function readDepositRule(raw: unknown): DepositRule | null {
  if (raw === null || raw === undefined) return null
  return readStoredRule(raw)
}

/** No deposit at all: 0%, or an amount of zero. */
export function noDeposit(rule: DepositRule | null, cents: number | null): boolean {
  return (rule?.mode === 'percent' && rule.pct === 0) || cents === 0
}

/**
 * The customer's sentence: "A 25% deposit of €2,500 is required to get a start date.", "A
 * deposit of €1,200 is required to get a start date." for materials, or null for none. Without a
 * rule (an older server) it reads as today, 10%.
 */
export function depositSentence(rule: DepositRule | null, cents: number | null): string | null {
  if (noDeposit(rule, cents)) return null
  const amount = cents === null ? '' : ` of ${formatAmount(cents)}`
  if (rule?.mode === 'materials') return `A deposit${amount} is required to get a start date.`
  const pct = rule?.mode === 'percent' ? rule.pct : DEPOSIT_PCT
  return `A ${pct}% deposit${amount} is required to get a start date.`
}

/** The tradesman's next step: "Next: take the 25% deposit (€2,500) and agree a start date." */
export function depositNextLine(rule: DepositRule | null, cents: number | null): string {
  // Round 18 (UX review 10): his one action is ringing; it covers the deposit and the date.
  if (noDeposit(rule, cents)) return 'Next: ring to agree a start date.'
  const amount = cents === null ? '' : ` (${formatAmount(cents)})`
  if (rule?.mode === 'materials')
    return `Next: ring to take the deposit${amount} and agree a start date.`
  const pct = rule?.mode === 'percent' ? rule.pct : DEPOSIT_PCT
  return `Next: ring to take the ${pct}% deposit${amount} and agree a start date.`
}

/**
 * The customer's "What happens next" after a choice (round 18; UX review 10, mock 2): told, the
 * deposit (as his rule says; none at zero), then the start date. A list, so the payment plan can
 * slot in later.
 */
export function nextSteps(
  business: string,
  optionName: string,
  rule: DepositRule | null,
  cents: number | null,
  /**
   * Round 19: the payment plan, when there is one. Its deposit line is the deposit; anything
   * after it is paid as the plan sets out, after the start date is agreed (review 10 grade).
   */
  plan: readonly PlanLine[] | null = null,
): string[] {
  const told = `${business} has been told you chose ${optionName}, and will be in touch.`
  const date = 'Agree a start date with them.'
  const depositCents = plan ? (plan.find((l) => l.key === 'deposit')?.cents ?? 0) : cents
  const steps = [told]
  if (!noDeposit(rule, depositCents)) {
    const amount = depositCents === null ? '' : ` of ${formatAmount(depositCents)}`
    steps.push(
      rule?.mode === 'materials'
        ? `Pay the deposit${amount} to ${business}. They'll tell you how.`
        : `Pay the ${rule?.mode === 'percent' ? rule.pct : DEPOSIT_PCT}% deposit${amount} to ${business}. They'll tell you how.`,
    )
  }
  steps.push(date)
  if (plan?.some((l) => l.key !== 'deposit'))
    steps.push("Pay the rest as set out under How you'd pay.")
  return steps
}

/** The deposit clause in the send confirm's commitment line. */
export function depositClause(rule: DepositRule, materialsCents: number | null): string {
  if (rule.mode === 'materials')
    return materialsCents
      ? `, with a deposit of ${formatAmount(materialsCents)} to get a start date`
      : ', with a deposit to get a start date'
  if (rule.pct === 0) return ''
  return `, with a ${rule.pct}% deposit to get a start date`
}

/** The rule as he sees it on Check and send. */
export function depositRuleLine(rule: DepositRule, materialsCents: number | null): string {
  if (rule.mode === 'materials')
    return `Deposit: the cost of materials${materialsCents ? `, ${formatAmount(materialsCents)}` : ''}, on whichever option is chosen. Your customer sees the amount, not the word materials.`
  if (rule.pct === 0) return 'No deposit: your customer is asked only to agree a start date.'
  return `Deposit: ${rule.pct}% of the option chosen.`
}

/** "No deposit", "10%": the slider's value as read. */
export const sliderShown = (pct: number) => (pct === 0 ? 'No deposit' : `${pct}%`)

// ------------------------------------------------------------------------------------------
// The rule he is setting, per estimate, kept on this phone until sent
// ------------------------------------------------------------------------------------------

/** His last percentage is kept while materials is chosen, so switching back restores it. */
export type DepositDraft = { mode: 'percent' | 'materials'; pct: number }

const key = (estimateId: string) => `q3.estimates.depositRule.${estimateId}`

/** The rule to start from: kept edits, else the previous version's rule, else 10%. */
export function startingDeposit(estimateId: string, previous: DepositRule | null): DepositDraft {
  try {
    const kept = localStorage.getItem(key(estimateId))
    if (kept) {
      const parsed = JSON.parse(kept) as Partial<DepositDraft>
      const pct = readDepositRule({ mode: 'percent', pct: parsed.pct })
      if ((parsed.mode === 'percent' || parsed.mode === 'materials') && pct?.mode === 'percent')
        return { mode: parsed.mode, pct: pct.pct }
    }
  } catch {
    // Storage blocked or unreadable: start from the version or the default.
  }
  if (previous?.mode === 'materials') return { mode: 'materials', pct: DEPOSIT_PCT }
  return { mode: 'percent', pct: previous?.mode === 'percent' ? previous.pct : DEPOSIT_PCT }
}

export function keepDeposit(estimateId: string, draft: DepositDraft) {
  try {
    localStorage.setItem(key(estimateId), JSON.stringify(draft))
  } catch {
    // Best effort: the rule on screen still goes with the send.
  }
}

export function forgetDeposit(estimateId: string) {
  try {
    localStorage.removeItem(key(estimateId))
  } catch {
    // Nothing to do.
  }
}

/** The rule that goes out: materials only where the estimate has a materials figure. */
export function effectiveRule(draft: DepositDraft, materialsCents: number | null): DepositRule {
  return draft.mode === 'materials' && materialsCents !== null && materialsCents > 0
    ? { mode: 'materials' }
    : { mode: 'percent', pct: draft.pct }
}

/** The editor's preview, by the contract's own function (the same as the server's). */
export function previewDeposit(
  rule: DepositRule,
  priceCents: number,
  materialsCents: number | null,
): number {
  return depositFor(priceCents, rule, materialsCents).cents
}
