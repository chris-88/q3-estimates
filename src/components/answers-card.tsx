import { Link } from 'react-router'
import { ChevronRight } from 'lucide-react'
import type { HistoryEntry } from '@/api/estimates'
import {
  quoteStateLabel,
  readScope,
  type EstimateResponseRow,
  type QuoteSummaryRow,
} from '@/lib/estimate'
import { QUOTE_NEXT_STEP, quoteCardLine } from '@/lib/quotes'
import { NEXT_STEP, answerKind, cardLine, responseLabel } from '@/lib/responses'
import { cn } from '@/lib/utils'
import { choiceCardLine, choiceChipLabel, choiceNextLine, summaryChoice } from '@/lib/options'
import type { DepositRule } from '@/lib/deposit'

/*
 * Home's card for answers he has not opened yet (round 13; UX review 7, mock 6; quotes from round
 * 14, UX review 8, mock 8). An accepted quote reads first, then a yes to an estimate, above New
 * estimate; a lone no is quieter, under it. Two or more answers make one card. A card clears when
 * he opens that job (`mark_responses_seen`, `mark_quote_responses_seen`).
 */

export function AnswerChip({ answer, label }: { answer: unknown; label?: string }) {
  const yes = answerKind(answer) === 'wants_quote'
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center self-start rounded-full border px-2.5 py-0.5 text-sm font-medium',
        yes ? 'bg-panel text-on-panel border-panel' : 'border-edge text-muted-foreground',
      )}
    >
      {label ?? responseLabel(answer)}
    </span>
  )
}

/** One unseen answer, to an estimate or to a quote. */
export type CardItem = {
  key: string
  estimateId: string
  kind: 'estimate' | 'quote'
  answer: string
  answeredAt: string
  priceCents: number | null
  /** Round 15, a choice: the quote that went out by itself. */
  choice?: {
    optionName: string | null
    quoteNumber: string | null
    depositCents: number | null
    depositRule: DepositRule | null
  }
}

const rank = (item: CardItem) =>
  (item.kind === 'quote' && item.answer === 'accepted') || item.choice
    ? 0
    : item.kind === 'estimate' && answerKind(item.answer) === 'wants_quote'
      ? 1
      : 2

/** Unseen answers to estimates and quotes, an accepted quote first, then by time. */
export function cardItems(
  responses: readonly EstimateResponseRow[],
  quotes: readonly QuoteSummaryRow[],
): CardItem[] {
  // A job with a quote has moved on: its estimate answer is superseded by the quote's. A choice
  // (round 15) is the exception: its quote went out by itself, already accepted and seen, so the
  // choice is the one card, with that quote's price and deposit.
  const quoted = new Set(quotes.map((q) => q.estimate_id))
  const items: CardItem[] = [
    ...responses
      .filter((r) => r.seen_at === null && (r.answer === 'chose' || !quoted.has(r.estimate_id)))
      .map((r) => {
        const auto = quotes.find(
          (q) => q.estimate_id === r.estimate_id && summaryChoice(q).automatic,
        )
        const choice = auto ? summaryChoice(auto) : null
        return {
          key: `e-${r.id}`,
          estimateId: r.estimate_id,
          kind: 'estimate' as const,
          answer: r.answer,
          answeredAt: r.answered_at,
          priceCents: auto ? auto.price_cents : null,
          ...(r.answer === 'chose'
            ? {
                choice: {
                  optionName: choice?.optionName ?? null,
                  quoteNumber: auto?.quote_number ?? null,
                  depositCents: choice?.depositCents ?? null,
                  depositRule: choice?.depositRule ?? null,
                },
              }
            : {}),
        }
      }),
    ...quotes
      .filter((q) => q.answer !== null && q.answered_at !== null && q.seen_at === null)
      .map((q) => ({
        key: `q-${q.response_id ?? q.estimate_id}`,
        estimateId: q.estimate_id,
        kind: 'quote' as const,
        answer: q.answer ?? '',
        answeredAt: q.answered_at ?? '',
        priceCents: q.price_cents,
      })),
  ]
  return items.sort((a, b) => rank(a) - rank(b) || b.answeredAt.localeCompare(a.answeredAt))
}

/** Where the card goes: above New estimate for a yes, an acceptance or several, else under it. */
export function answersCardAbove(items: readonly CardItem[]): boolean {
  return items.length > 1 || items.some((i) => rank(i) < 2)
}

function Chip({ item }: { item: CardItem }) {
  if (item.choice)
    return (
      <span className="bg-panel text-on-panel border-panel inline-flex shrink-0 items-center self-start rounded-full border px-2.5 py-0.5 text-sm font-medium">
        {choiceChipLabel(item.choice.optionName)}
      </span>
    )
  if (item.kind === 'estimate') return <AnswerChip answer={item.answer} />
  const accepted = item.answer === 'accepted'
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center self-start rounded-full border px-2.5 py-0.5 text-sm font-medium',
        accepted ? 'bg-panel text-on-panel border-panel' : 'border-edge text-muted-foreground',
      )}
    >
      {quoteStateLabel(item.answer)}
    </span>
  )
}

export function AnswersCard({
  items,
  entries,
}: {
  /** Unseen answers, ranked (at least one). */
  items: readonly CardItem[]
  /** Home's history, for the customer's name and the job. */
  entries: readonly HistoryEntry[]
}) {
  const about = (item: CardItem) => {
    const entry = entries.find((e) => e.estimate.id === item.estimateId)
    return {
      name: entry?.estimate.customer_name ?? null,
      job: entry ? readScope(entry.estimate.draft).title : null,
    }
  }
  const line = (item: CardItem) => {
    const { name, job } = about(item)
    if (item.choice) return choiceCardLine(name, item.choice.optionName, job, item.priceCents)
    return item.kind === 'quote'
      ? quoteCardLine(item.answer, name, job, item.priceCents)
      : cardLine(item.answer, name, job)
  }
  const nextStep = (item: CardItem) =>
    item.choice
      ? `${item.choice.quoteNumber ? `They have quote ${item.choice.quoteNumber} on their link. ` : ''}${choiceNextLine(item.choice.depositRule, item.choice.depositCents)}`
      : item.kind === 'quote'
        ? item.answer === 'accepted'
          ? QUOTE_NEXT_STEP
          : null
        : answerKind(item.answer) === 'wants_quote'
          ? NEXT_STEP
          : null
  const first = items[0]
  if (!first) return null

  if (items.length === 1) {
    const strong = rank(first) < 2
    const next = nextStep(first)
    // The whole card is the one link (round 13 grade, defect 3): no filled button inside it, so
    // New estimate stays the one filled action. Its name reads the card.
    return (
      <section aria-labelledby="answer-card">
        <Link
          to={`/estimates/${first.estimateId}`}
          className={cn(
            'hover:bg-soft flex flex-col gap-2 rounded-md p-4',
            strong ? 'border-action border-2' : 'border-rule border',
          )}
        >
          <Chip item={first} />
          <h2 id="answer-card" className="font-medium">
            {line(first)}
          </h2>
          {next && <p className="text-muted-foreground text-sm">{next}</p>}
          <span className="inline-flex items-center gap-1 text-sm font-medium underline">
            {first.kind === 'quote' || first.choice ? 'Open the job' : 'Open the estimate'}
            <ChevronRight aria-hidden="true" className="size-4" />
          </span>
        </Link>
      </section>
    )
  }

  const steps = [...new Set(items.flatMap((item) => nextStep(item) ?? []))]
  return (
    <section
      aria-labelledby="answer-card"
      className="border-action flex flex-col gap-2 rounded-md border-2 p-4"
    >
      <h2 id="answer-card" className="font-medium">
        {items.length} customers answered
      </h2>
      <ul className="divide-rule flex flex-col divide-y">
        {items.map((item) => (
          <li key={item.key}>
            <Link
              to={`/estimates/${item.estimateId}`}
              className="flex min-h-12 items-center justify-between gap-3 py-2 underline-offset-4 hover:underline"
            >
              <span>{line(item)}</span>
              <Chip item={item} />
            </Link>
          </li>
        ))}
      </ul>
      {steps.map((step) => (
        <p key={step} className="text-muted-foreground text-sm">
          {step}
        </p>
      ))}
    </section>
  )
}
