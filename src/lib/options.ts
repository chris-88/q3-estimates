import {
  OPTION_KEYS,
  OptionWordsSchema,
  type OptionKey,
  type OptionWords,
  type QuoteSummaryRow,
} from '@/lib/estimate'
import { formatEuroWhole } from '@/lib/pricing'
import {
  DEPOSIT_DEFAULT,
  depositClause,
  depositNextLine,
  depositSentence,
  formatAmount,
  readDepositRule,
  type DepositRule,
} from '@/lib/deposit'
import { answeredAt, firstName, responseLabel } from '@/lib/responses'

/*
 * Three options on an estimate (round 15; vault `q3-estimates-three-options-brief` v1.1.0 and
 * `q3-ux-review-9-three-options`), worded for both sides. Every price is the library's
 * (`buildEstimateOptions`) or the server's; the words are the reviewer's copy as edited and sent.
 * Never a guess at the customer's gender: the name, or "your customer".
 */

export function isOptionKey(value: unknown): value is OptionKey {
  return typeof value === 'string' && (OPTION_KEYS as readonly string[]).includes(value)
}

export { formatAmount }

// ------------------------------------------------------------------------------------------
// The tradesman, before sending
// ------------------------------------------------------------------------------------------

/**
 * "your price", "+5%, €5 more", "+5.3%, €500 more": the real uplift after rounding and the real
 * step, both from the contract (`actualPct`, `stepCents`). An option stored before round 15c has
 * no `actualPct`; its rule's figure stands in.
 */
export function optionStep(item: {
  upliftPct?: number
  actualPct?: number
  stepCents?: number
}): string {
  if (!item.upliftPct && !item.actualPct) return 'your price'
  const pct = item.actualPct ?? item.upliftPct ?? 0
  const shown = Number.isInteger(pct) ? String(pct) : pct.toFixed(1)
  return `+${shown}%, ${formatAmount(item.stepCents ?? 0)} more`
}

/** Under the rows: is the first step enough for the better fittings? */
export function fittingsPrompt(items: readonly { stepCents?: number; upliftPct?: number }[]) {
  const step = items.find((i) => (i.upliftPct ?? 0) > 0)?.stepCents
  if (!step) return null
  return `Is ${formatAmount(step)} enough for the better fittings? If not, raise your price or change the words.`
}

/** "€9,500 · €10,000 · €10,450" */
export function optionPricesLine(items: readonly { priceCents: number }[]): string {
  return items.map((i) => formatEuroWhole(i.priceCents)).join(' · ')
}

/** The send confirm's commitment, then the way out (UX review 9, mock 5). */
export function sendOptionsCommitment(
  customerName: string | null | undefined,
  rule: DepositRule = DEPOSIT_DEFAULT,
  materialsCents: number | null = null,
): string {
  const who = firstName(customerName) ?? 'Your customer'
  return `${who} can pick any of these and gets a quote at that price straight away${depositClause(rule, materialsCents)}. Only send options for a job you have seen or checked.`
}

/** The way out: before the deposit is paid, or (no deposit) before a start date is agreed. */
export function sendOptionsWayOut(rule: DepositRule = DEPOSIT_DEFAULT): string {
  return rule.mode === 'percent' && rule.pct === 0
    ? 'If the job turns out different, you can send an updated quote before you agree a start date.'
    : 'If the job turns out different, you can send an updated quote before the deposit is paid.'
}

/** What is wrong with the words as edited, or null (the contract's own caps). */
export function wordsProblem(words: readonly OptionWords[]): string | null {
  for (const w of words) {
    if (w.summary.trim() === '') return `Write a line about ${w.name}.`
    if (w.points.every((p) => p.trim() === '')) return `Give ${w.name} at least one point.`
    const parsed = OptionWordsSchema.safeParse({
      ...w,
      points: w.points.filter((p) => p.trim() !== ''),
    })
    if (!parsed.success) return `Keep the words for ${w.name} shorter.`
  }
  return null
}

/** The words as sent: empty points dropped, each cleaned by the contract's schema. */
export function wordsToSend(words: readonly OptionWords[]): OptionWords[] {
  return words.map((w) => ({ ...w, points: w.points.filter((p) => p.trim() !== '') }))
}

// ------------------------------------------------------------------------------------------
// The customer's page
// ------------------------------------------------------------------------------------------

/** The VAT sentence follows the estimate's own VAT line; never a fixed "Prices include VAT". */
export function vatSentence(taxLabel: string): string {
  if (taxLabel === 'VAT included') return 'Prices include VAT.'
  if (taxLabel === 'No VAT') return 'No VAT is added to these prices.'
  const plus = /^plus VAT at (.+)$/.exec(taxLabel)
  if (plus) return `VAT at ${plus[1]} is added to these prices.`
  return `Prices: ${taxLabel}.`
}

/**
 * The first point when all three options open with the same line (the safety trades: "Wired,
 * tested and certified the same way at every level"), compared on the words as sent; else null.
 */
export function sharedFirstPoint(options: readonly { points: readonly string[] }[]): string | null {
  const firsts = options.map((o) => o.points[0]?.trim() ?? '')
  const first = firsts[0]
  return options.length > 1 && first && firsts.every((f) => f === first) ? first : null
}

export function optionsExplainer(taxLabel: string): string {
  return `All three are the same job. They differ in the finish and the fittings. Choosing one gets you a quote at that price. ${vatSentence(taxLabel)}`
}

export const chooseHeading = (name: string, priceCents: number) =>
  `Choose ${name} for ${formatEuroWhole(priceCents)}?`

/** The confirm's promise (round 18): the quote is this page, and it can be kept. */
export const CHOOSE_QUOTE_LINE =
  'Your quote at this price shows on this page as soon as you send. You can keep a copy.'

/** With no deposit, the confirm still says who gets in touch. */
export const noDepositLine = (business: string) =>
  `${business} will be in touch to agree a start date.`

/**
 * The deposit line (the first sentence is bold on the page), or null when there is no deposit.
 * The rule is the tradesman's (round 16); without one (an older server) it reads as 10%.
 */
export function depositLine(
  rule: DepositRule | null,
  depositCents: number | null,
  business: string,
) {
  const required = depositSentence(rule, depositCents)
  return required ? { required, arrange: `${business} will be in touch to arrange it.` } : null
}

export const agreedBetween = (business: string) => `The work is agreed between you and ${business}.`

/** "You chose Upgraded on 8 Dec at 14:20." */
export function choseLine(optionName: string | null, iso: string): string {
  return optionName
    ? `You chose ${optionName} on ${answeredAt(iso)}.`
    : `You chose an option on ${answeredAt(iso)}.`
}

// ------------------------------------------------------------------------------------------
// The tradesman, after a choice
// ------------------------------------------------------------------------------------------

/** "Chose Upgraded" from the stored option name, "Chose an option" without (the shared label). */
export function choiceChipLabel(optionName: string | null | undefined): string {
  return responseLabel('chose', optionName ?? null)
}

/** The fields quote_summaries adds in round 15, read without trusting their shape. */
export type SummaryChoice = {
  automatic: boolean
  optionName: string | null
  optionKey: string | null
  depositCents: number | null
  /** Round 16: the deposit rule stored with the quote (null from an older server: 10%). */
  depositRule: DepositRule | null
}

export function summaryChoice(q: QuoteSummaryRow): SummaryChoice {
  const raw = q as Record<string, unknown>
  const text = (v: unknown) => (typeof v === 'string' && v.length > 0 ? v : null)
  const deposit = Number(raw.deposit_cents)
  return {
    automatic: raw.origin === 'customer_choice',
    optionName: text(raw.option_name),
    optionKey: text(raw.option_key),
    depositCents: raw.deposit_cents != null && Number.isFinite(deposit) ? deposit : null,
    depositRule:
      raw.deposit_mode === 'materials'
        ? { mode: 'materials' }
        : raw.deposit_mode === 'percent'
          ? readDepositRule({ mode: 'percent', pct: raw.deposit_pct })
          : null,
  }
}

/** "Aoife chose Upgraded: €10,000. Quote Q-0001 has been sent." */
export function traderChoiceLine(
  customerName: string | null | undefined,
  optionName: string | null,
  priceCents: number,
  quoteNumber: string,
): string {
  const who = firstName(customerName) ?? 'Your customer'
  return `${who} chose ${optionName ?? 'an option'}: ${formatAmount(priceCents)}. They have quote ${quoteNumber} on their link.`
}

/** "Next: take the 25% deposit (€2,500) and agree a start date.", by his rule. */
export function choiceNextLine(rule: DepositRule | null, depositCents: number | null): string {
  return depositNextLine(rule, depositCents)
}

/** Home's card: "Aoife Byrne chose Upgraded for Bathroom refit: €10,000" */
export function choiceCardLine(
  customerName: string | null | undefined,
  optionName: string | null,
  job: string | null | undefined,
  priceCents: number | null,
): string {
  const who = customerName?.trim() || 'Your customer'
  const what = job?.trim() || 'your estimate'
  const price = priceCents ? `: ${formatEuroWhole(priceCents)}` : ''
  return `${who} chose ${optionName ?? 'an option'} for ${what}${price}`
}

/** Asked before an updated quote replaces the one the customer chose (UX review 9, mock 7). */
export function updateAfterChoiceAsk(
  customerName: string | null | undefined,
  optionName: string | null,
  priceCents: number,
): string {
  const who = firstName(customerName) ?? 'Your customer'
  return `${who} chose ${optionName ?? 'an option'} at ${formatEuroWhole(priceCents)}. An updated quote replaces it, and ${firstName(customerName) ?? 'they'} ${firstName(customerName) ? 'is' : 'are'} asked to accept the new price.`
}

/**
 * With options the ± range is not shown, so an estimate without one still prices: as publish
 * does (docs/backend.md, round 15), the range counts as 0 when unset.
 */
export function withOptionsRange<T extends { pricing: { rangePct: number | null } }>(
  options: boolean,
  estimate: T,
): T {
  if (!options || estimate.pricing.rangePct !== null) return estimate
  return { ...estimate, pricing: { ...estimate.pricing, rangePct: 0 } }
}

/** Typed text as one line: line breaks (typed or pasted) become spaces. */
export const oneLine = (text: string) => text.replace(/\s*[\r\n]+\s*/g, ' ')
