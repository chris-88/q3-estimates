import { useEffect, useId, useRef, useState } from 'react'
import { Input } from '@/components/ui/input'
import type { EstimateOptionItem } from '@/lib/estimate'
import { formatAmount } from '@/lib/deposit'
import {
  NOT_STAGED,
  WEEKS_MAX,
  WEEKS_MIN,
  parseWeeks,
  planLabel,
  readPlan,
  staged,
  type PlanLine,
} from '@/lib/plan'

/*
 * The payment plan on screen (round 19): the job's length and the plan per option in the editor,
 * and the plan's lines for the customer ("How you'd pay") and on the printed quote.
 */

/** The plan's lines as a definition list: words on the left, amounts on the right. */
export function PlanLines({ lines }: { lines: readonly PlanLine[] }) {
  return (
    <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
      {lines.map((line, index) => (
        <div key={`${line.key}-${index}`} className="contents">
          <dt>{planLabel(line.key)}</dt>
          <dd className="text-right font-medium tabular-nums">{formatAmount(line.cents)}</dd>
        </div>
      ))}
    </dl>
  )
}

/** "How you'd pay", for the customer (confirm, quote, print). */
export function HowYoudPay({ lines }: { lines: readonly PlanLine[] }) {
  const id = useId()
  return (
    <section aria-labelledby={`${id}-pay`} className="flex flex-col gap-2">
      <h2 id={`${id}-pay`} className="text-base font-medium">
        How you'd pay
      </h2>
      <PlanLines lines={lines} />
    </section>
  )
}

/** The editor: "How long will the job take?", then each option's plan as it will be sent. */
export function JobLength({
  weeks,
  fromDays,
  onChange,
  items,
}: {
  weeks: number | null
  /** The labour days the prefill came from, when it did. */
  fromDays: number | null
  onChange: (weeks: number | null) => void
  items: readonly EstimateOptionItem[]
}) {
  const id = useId()
  const [text, setText] = useState(weeks === null ? '' : String(weeks))
  const [wrong, setWrong] = useState(false)
  const focused = useRef(false)
  // A prefill that moves with the labour days follows the field until he types in it.
  useEffect(() => {
    if (!focused.current) setText(weeks === null ? '' : String(weeks))
  }, [weeks])
  const plans = items.map((i) => ({
    name: i.name,
    lines: readPlan((i as { plan?: unknown }).plan) ?? [],
  }))
  const anyStaged = plans.some((p) => staged(p.lines))
  return (
    <div className="border-rule mt-3 flex flex-col gap-3 border-t pt-3">
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-weeks`} className="text-base font-medium">
          How long will the job take? (optional)
        </label>
        <p id={`${id}-hint`} className="text-muted-foreground text-sm">
          In weeks. Your customer does not see this; it sets the payment plan.
          {fromDays !== null && weeks !== null ? ` From your ${fromDays} days of labour.` : ''}
        </p>
        <div className="flex items-center gap-2">
          <Input
            id={`${id}-weeks`}
            inputMode="decimal"
            value={text}
            aria-describedby={`${id}-hint${wrong ? ` ${id}-wrong` : ''}`}
            aria-invalid={wrong || undefined}
            className="h-12 w-24 text-base"
            onFocus={() => (focused.current = true)}
            onBlur={() => {
              focused.current = false
              if (!wrong) setText(weeks === null ? '' : String(weeks))
            }}
            onChange={(e) => {
              setText(e.target.value)
              const parsed = parseWeeks(e.target.value)
              setWrong(parsed === undefined)
              if (parsed !== undefined) onChange(parsed)
            }}
          />
          <span>weeks</span>
        </div>
        {wrong && (
          <p id={`${id}-wrong`} role="alert" className="text-destructive text-sm">
            Give the weeks as a number from {WEEKS_MIN} to {WEEKS_MAX}, or leave it empty.
          </p>
        )}
      </div>
      <div aria-live="polite" className="flex flex-col gap-3">
        {anyStaged ? (
          <>
            <p className="text-base font-medium">Payment plan</p>
            {plans.map((p) => (
              <div key={p.name} className="flex flex-col gap-1 text-sm">
                <p className="font-medium">{p.name}</p>
                <PlanLines lines={p.lines} />
              </div>
            ))}
          </>
        ) : (
          <p className="text-sm">{NOT_STAGED}</p>
        )}
      </div>
    </div>
  )
}
