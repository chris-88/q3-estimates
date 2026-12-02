/*
 * Onboarding, one question per screen (vault `q3-ux-review-6-estimates-tool`, section 3). The
 * steps are one list; where a trader is, what comes next and what is still unanswered are worked
 * out from what has been saved (the business row and the profile picks), never from a draft kept
 * on the phone. It asks exactly what sending an estimate needs; the rest waits until after the
 * first send.
 */

export const STEPS = [
  'name',
  'trade',
  'area',
  'contact',
  'vat',
  'pricing',
  'day-rate',
  'costs',
  'profit',
  'done',
] as const
export type Step = (typeof STEPS)[number]

export const isStep = (value: string | undefined): value is Step =>
  (STEPS as readonly string[]).includes(value ?? '')

/** The six questions everyone answers; the day-rate three follow only on that branch. */
export const FIXED_STEPS = ['name', 'trade', 'area', 'contact', 'vat', 'pricing'] as const

export type PriceMode = 'detailed' | 'single'

/** What has been saved so far. A business of `null` means step 1 is not answered yet. */
export type Known = {
  business: {
    name: string
    phone: string | null
    email: string | null
    tax_mode: string
    default_price_mode?: string | null
    daily_rate_cents: number | null
    company_cost_pct: number | null
    profit_pct: number | null
  } | null
  trades: readonly string[]
  counties: readonly string[]
}

/** Unknown or missing reads as detailed, as the backend contract says. */
export function priceModeOf(known: Known): PriceMode {
  return known.business?.default_price_mode === 'single' ? 'single' : 'detailed'
}

/** Whether the pricing question has an answer that can be told apart from the column default. */
function pricingAnswered(b: NonNullable<Known['business']>): boolean {
  return (
    b.default_price_mode === 'single' ||
    b.daily_rate_cents !== null ||
    b.company_cost_pct !== null ||
    b.profit_pct !== null
  )
}

function answered(step: Step, known: Known): boolean {
  const b = known.business
  switch (step) {
    case 'name':
      return b !== null
    case 'trade':
      return known.trades.length > 0
    case 'area':
      return known.counties.length > 0
    case 'contact':
      // The sign-in email is saved with the name, before the phone question is asked: an email
      // alone counts once he has moved past that question ("Skip, email only" leads to VAT).
      return b !== null && (b.phone !== null || (b.email !== null && b.tax_mode !== 'unset'))
    case 'vat':
      // A mode this build does not know was set by a newer one: answered.
      return b !== null && b.tax_mode !== 'unset'
    case 'pricing':
      return b !== null && pricingAnswered(b)
    case 'day-rate':
      return b !== null && (priceModeOf(known) === 'single' || b.daily_rate_cents !== null)
    case 'costs':
      return b !== null && (priceModeOf(known) === 'single' || b.company_cost_pct !== null)
    case 'profit':
      return b !== null && (priceModeOf(known) === 'single' || b.profit_pct !== null)
    case 'done':
      return false
  }
}

/** Where a trader should be: the first question without a saved answer, else Done. */
export function firstUnanswered(known: Known): Step {
  return STEPS.find((step) => !answered(step, known)) ?? 'done'
}

/** "4 of 6 done", for the welcome back line. */
export function fixedDone(known: Known): number {
  return FIXED_STEPS.filter((step) => answered(step, known)).length
}

/**
 * Steps after the first unanswered one cannot be opened yet. Two exceptions, for answers that
 * cannot be told apart once saved: "Days, materials…" saves 'detailed', also the column default,
 * so the day-rate question opens straight after pricing; and "Skip, email only" keeps the email
 * saved with the name, so VAT opens straight after the contact question.
 */
export function canOpen(step: Step, known: Known): boolean {
  const first = firstUnanswered(known)
  if (step === 'day-rate' && first === 'pricing') return priceModeOf(known) === 'detailed'
  // "Skip, email only" saves nothing new (the email is already there), so VAT opens next.
  if (step === 'vat' && first === 'contact') return known.business?.email != null
  return STEPS.indexOf(step) <= STEPS.indexOf(first)
}

export function nextStep(step: Step, mode: PriceMode): Step {
  if (step === 'pricing') return mode === 'single' ? 'done' : 'day-rate'
  return STEPS[Math.min(STEPS.indexOf(step) + 1, STEPS.length - 1)] ?? 'done'
}

export function previousStep(step: Step, mode: PriceMode): Step | null {
  if (step === 'name') return null
  if (step === 'done') return mode === 'single' ? 'pricing' : 'profit'
  return STEPS[STEPS.indexOf(step) - 1] ?? null
}

export type Progress = { caption: string; filled: number } | null

/** The caption naming the section and the step, and how many of the six bar segments are filled. */
export function progressOf(step: Step): Progress {
  const sections: { label: string; steps: readonly Step[] }[] = [
    { label: 'Your business', steps: ['name', 'trade', 'area', 'contact'] },
    { label: 'Your prices', steps: ['vat', 'pricing'] },
    { label: 'Your day rate', steps: ['day-rate', 'costs', 'profit'] },
  ]
  for (const section of sections) {
    const index = section.steps.indexOf(step)
    if (index >= 0) {
      const fixed = (FIXED_STEPS as readonly Step[]).indexOf(step)
      return {
        caption: `${section.label} · ${index + 1} of ${section.steps.length}`,
        filled: fixed >= 0 ? fixed + 1 : FIXED_STEPS.length,
      }
    }
  }
  return null
}

/** Text steps take focus in their field; choice steps put it on the question. */
export const TEXT_STEPS: readonly Step[] = ['name', 'contact', 'day-rate']

export const PERCENT_CHOICES = ['10', '15', '20', '25'] as const
