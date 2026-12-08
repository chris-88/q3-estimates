import { useEffect, useId, useRef } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  OPTION_COPY_TRADES,
  OPTION_POINTS_MAX,
  OPTION_POINT_MAX,
  OPTION_SUMMARY_MAX,
  defaultOptionWords,
  type EstimateOptionItem,
  type OptionWords,
} from '@/lib/estimate'
import { optionPricesLine, optionStep, wordsProblem } from '@/lib/options'
import { formatEuroWhole } from '@/lib/pricing'
import { labelFor } from '@/lib/profile'

/*
 * The tradesman's side of the three options (round 15; UX review 9, mock 4 and 5): the rows the
 * editor shows, the one Options row on Check and send, and the sheet behind "See and change the
 * words" (a trade picker, then the words, for this estimate only; the names are fixed).
 */

/** "Bathroom fitter", "General", "Other trades": the copy's keys in a tradesman's words. */
export function tradeCopyLabel(trade: string): string {
  if (trade === 'general') return 'General'
  if (trade === 'other') return 'Other trades'
  return labelFor('trade', trade) ?? trade
}

/** "Your customer chooses from": name, step and price per option, then the fittings prompt. */
export function OptionRows({ items }: { items: readonly EstimateOptionItem[] }) {
  return (
    <ul className="divide-rule flex flex-col divide-y">
      {items.map((item) => (
        <li key={item.key} className="flex items-baseline justify-between gap-3 py-2">
          <span>
            <span className="font-medium">{item.name}</span>
            <span className="text-muted-foreground"> · {optionStep(item)}</span>
          </span>
          <span className="font-medium tabular-nums">{formatEuroWhole(item.priceCents)}</span>
        </li>
      ))}
    </ul>
  )
}

/** Check and send: one row in place of the range box, so the screen gets no longer. */
export function OptionsRow({
  items,
  trade,
  taxLabel,
  onChangeWords,
}: {
  items: readonly EstimateOptionItem[]
  trade: string
  taxLabel: string
  onChangeWords: () => void
}) {
  return (
    <section aria-label="Options" className="bg-soft flex flex-col gap-1 rounded-md p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <p className="font-medium">Options</p>
        <p className="font-medium tabular-nums">{optionPricesLine(items)}</p>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <p className="text-muted-foreground text-sm">
          {tradeCopyLabel(trade)} words · {taxLabel}
        </p>
        <button
          type="button"
          className="inline-flex min-h-12 items-center underline"
          onClick={onChangeWords}
        >
          See and change the words
        </button>
      </div>
    </section>
  )
}

export function OptionWordsSheet({
  open,
  onClose,
  items,
  trade,
  words,
  onChange,
}: {
  open: boolean
  onClose: () => void
  /** The options at their prices, for each heading. */
  items: readonly EstimateOptionItem[]
  trade: string
  words: OptionWords[]
  onChange: (next: { trade: string; words: OptionWords[] }) => void
}) {
  const id = useId()
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
  }, [open])
  const problem = wordsProblem(words)
  const set = (index: number, change: Partial<OptionWords>) =>
    onChange({ trade, words: words.map((w, i) => (i === index ? { ...w, ...change } : w)) })

  return (
    <dialog
      ref={ref}
      aria-labelledby={`${id}-heading`}
      onClose={onClose}
      className="m-0 mt-auto max-h-[90dvh] w-full max-w-none overflow-y-auto rounded-t-md p-0 backdrop:bg-black/40"
    >
      <form
        method="dialog"
        className="max-w-form mx-auto flex flex-col gap-4 p-4"
        onSubmit={(event) => {
          if (problem) event.preventDefault()
        }}
      >
        <h2 id={`${id}-heading`} className="text-title font-medium">
          The words for the options
        </h2>
        <p className="text-muted-foreground text-sm">
          For this estimate only. The names stay as they are.
        </p>
        <label className="flex flex-col gap-1.5">
          <span className="font-medium">Words for</span>
          <select
            className="border-input h-12 rounded-md border bg-transparent px-2 text-base"
            value={trade}
            onChange={(e) =>
              onChange({ trade: e.target.value, words: defaultOptionWords(e.target.value) })
            }
          >
            {OPTION_COPY_TRADES.map((key) => (
              <option key={key} value={key}>
                {tradeCopyLabel(key)}
              </option>
            ))}
          </select>
          <span className="text-muted-foreground text-sm">
            Picking another trade starts its words afresh.
          </span>
        </label>
        {words.map((w, index) => {
          const item = items.find((i) => i.key === w.key)
          return (
            <fieldset key={w.key} className="border-rule flex flex-col gap-2 rounded-md border p-3">
              <legend className="px-1 font-medium">
                {w.name}
                {item ? ` · ${formatEuroWhole(item.priceCents)}` : ''}
              </legend>
              <div className="flex flex-col gap-1.5">
                <label htmlFor={`${id}-${w.key}-summary`} className="text-sm font-medium">
                  {w.name} in one line
                </label>
                <Input
                  id={`${id}-${w.key}-summary`}
                  value={w.summary}
                  maxLength={OPTION_SUMMARY_MAX}
                  className="h-12 text-base"
                  onChange={(e) => set(index, { summary: e.target.value })}
                />
              </div>
              {w.points.map((point, p) => (
                <div key={p} className="flex items-center gap-2">
                  <Input
                    aria-label={`${w.name}, point ${p + 1}`}
                    value={point}
                    maxLength={OPTION_POINT_MAX}
                    className="h-12 flex-1 text-base"
                    onChange={(e) =>
                      set(index, {
                        points: w.points.map((x, j) => (j === p ? e.target.value : x)),
                      })
                    }
                  />
                  {w.points.length > 1 && (
                    <Button
                      type="button"
                      variant="ghost"
                      className="size-12 shrink-0"
                      aria-label={`Remove point ${p + 1} of ${w.name}`}
                      onClick={() => set(index, { points: w.points.filter((_, j) => j !== p) })}
                    >
                      <X aria-hidden="true" className="size-5" />
                    </Button>
                  )}
                </div>
              ))}
              {w.points.length < OPTION_POINTS_MAX && (
                <button
                  type="button"
                  className="inline-flex min-h-12 items-center self-start underline"
                  onClick={() => set(index, { points: [...w.points, ''] })}
                >
                  Add a point to {w.name}
                </button>
              )}
            </fieldset>
          )
        })}
        {problem && (
          <p role="alert" className="text-destructive">
            {problem}
          </p>
        )}
        <Button type="submit" className="h-12 w-full text-base">
          Done
        </Button>
      </form>
    </dialog>
  )
}
