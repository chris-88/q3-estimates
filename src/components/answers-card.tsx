import { Link } from 'react-router'
import { ChevronRight } from 'lucide-react'
import type { HistoryEntry } from '@/api/estimates'
import { readScope, type EstimateResponseRow } from '@/lib/estimate'
import { NEXT_STEP, answerKind, cardLine, responseLabel } from '@/lib/responses'
import { cn } from '@/lib/utils'

/*
 * Home's card for answers he has not opened yet (round 13; UX review 7, mock 6). A yes reads
 * first of all cards, above New estimate; a lone no is quieter, under it. Two or more answers make
 * one card. A card clears when he opens that estimate (`mark_responses_seen`).
 */

export function AnswerChip({ answer }: { answer: unknown }) {
  const yes = answerKind(answer) === 'wants_quote'
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center self-start rounded-full border px-2.5 py-0.5 text-sm font-medium',
        yes ? 'bg-panel text-on-panel border-panel' : 'border-edge text-muted-foreground',
      )}
    >
      {responseLabel(answer)}
    </span>
  )
}

/** Where the card goes: above New estimate for a yes or several answers, else under it. */
export function answersCardAbove(rows: readonly EstimateResponseRow[]): boolean {
  return rows.length > 1 || rows.some((r) => answerKind(r.answer) === 'wants_quote')
}

export function AnswersCard({
  rows,
  entries,
}: {
  /** Unseen answers, newest first (at least one). */
  rows: readonly EstimateResponseRow[]
  /** Home's history, for the customer's name and the job. */
  entries: readonly HistoryEntry[]
}) {
  const about = (row: EstimateResponseRow) => {
    const entry = entries.find((e) => e.estimate.id === row.estimate_id)
    return {
      name: entry?.estimate.customer_name ?? null,
      job: entry ? readScope(entry.estimate.draft).title : null,
    }
  }
  const first = rows[0]
  if (!first) return null

  if (rows.length === 1) {
    const { name, job } = about(first)
    const yes = answerKind(first.answer) === 'wants_quote'
    // The whole card is the one link (round 13 grade, defect 3): no filled button inside it, so
    // New estimate stays the one filled action. Its name reads the card.
    return (
      <section aria-labelledby="answer-card">
        <Link
          to={`/estimates/${first.estimate_id}`}
          className={cn(
            'hover:bg-soft flex flex-col gap-2 rounded-md p-4',
            yes ? 'border-action border-2' : 'border-rule border',
          )}
        >
          <AnswerChip answer={first.answer} />
          <h2 id="answer-card" className="font-medium">
            {cardLine(first.answer, name, job)}
          </h2>
          {yes && <p className="text-muted-foreground text-sm">{NEXT_STEP}</p>}
          <span className="inline-flex items-center gap-1 text-sm font-medium underline">
            Open the estimate
            <ChevronRight aria-hidden="true" className="size-4" />
          </span>
        </Link>
      </section>
    )
  }

  return (
    <section
      aria-labelledby="answer-card"
      className="border-action flex flex-col gap-2 rounded-md border-2 p-4"
    >
      <h2 id="answer-card" className="font-medium">
        {rows.length} customers answered
      </h2>
      <ul className="divide-rule flex flex-col divide-y">
        {rows.map((row) => {
          const { name, job } = about(row)
          return (
            <li key={row.id}>
              <Link
                to={`/estimates/${row.estimate_id}`}
                className="flex min-h-12 items-center justify-between gap-3 py-2 underline-offset-4 hover:underline"
              >
                <span>{cardLine(row.answer, name, job)}</span>
                <AnswerChip answer={row.answer} />
              </Link>
            </li>
          )
        })}
      </ul>
      {rows.some((r) => answerKind(r.answer) === 'wants_quote') && (
        <p className="text-muted-foreground text-sm">{NEXT_STEP}</p>
      )}
    </section>
  )
}
