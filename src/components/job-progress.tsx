import { useEffect, useId, useRef, useState } from 'react'
import { Check } from 'lucide-react'
import { progressProblem, useJobProgress, type ProgressChange } from '@/api/quotes'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { dublinDate } from '@/lib/estimate'
import {
  CUSTOMER_SEES,
  depositConfirm,
  depositTakenLine,
  startDateLine,
  type JobProgress,
} from '@/lib/progress'

/*
 * Round 21 (slice 3): on the job screen, under the Next line of a chosen option or an accepted
 * quote. "Mark deposit taken" (only with a deposit above zero), asked first, with an undo; "Set a
 * start date" with the phone's own date picker, today or later, changeable and clearable. Once
 * done each is a quiet line with its date and its link. Nothing is sent to the customer: the
 * note says the customer sees it on their quote link.
 */

type Focus = 'deposit' | 'start' | 'confirm' | 'date' | null

export function JobProgressControls({
  estimateId,
  depositCents,
  progress,
}: {
  estimateId: string
  /** The agreed quote's deposit; null or zero: no deposit to mark. */
  depositCents: number | null
  progress: JobProgress
}) {
  const id = useId()
  const save = useJobProgress(estimateId)
  const [confirming, setConfirming] = useState(false)
  const [editingDate, setEditingDate] = useState(false)
  const [date, setDate] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [focus, setFocus] = useState<Focus>(null)
  const [today] = useState(() => dublinDate(new Date()))
  const depositRow = useRef<HTMLDivElement>(null)
  const startRow = useRef<HTMLDivElement>(null)
  const confirmText = useRef<HTMLParagraphElement>(null)
  const dateField = useRef<HTMLInputElement>(null)
  const hasDeposit = depositCents !== null && depositCents > 0

  useEffect(() => {
    const target = {
      deposit: depositRow,
      start: startRow,
      confirm: confirmText,
      date: dateField,
    }[focus ?? 'deposit']
    if (focus) target.current?.focus()
  }, [focus, confirming, editingDate, progress])

  async function change(next: ProgressChange, then: Focus) {
    setProblem(null)
    try {
      await save.mutateAsync(next)
      setConfirming(false)
      setEditingDate(false)
      setFocus(then)
    } catch (error) {
      setProblem(progressProblem(error))
    }
  }

  const busy = save.isPending
  return (
    <div className="flex flex-col gap-3">
      {hasDeposit &&
        (progress.depositTakenOn ? (
          <div ref={depositRow} tabIndex={-1} className="flex flex-wrap items-center gap-x-3">
            <p className="flex items-center gap-1.5">
              <Check aria-hidden className="size-4 shrink-0" />
              {depositTakenLine(depositCents, progress.depositTakenOn)}
            </p>
            <button
              type="button"
              className="inline-flex min-h-12 items-center underline"
              disabled={busy}
              onClick={() => void change({ kind: 'deposit', taken: false }, 'deposit')}
            >
              Not taken after all
            </button>
          </div>
        ) : confirming ? (
          <div
            role="alertdialog"
            aria-labelledby={`${id}-confirm`}
            className="border-rule flex flex-col gap-3 rounded-md border p-4"
          >
            <p id={`${id}-confirm`} ref={confirmText} tabIndex={-1} className="font-medium">
              {depositConfirm(depositCents)}
            </p>
            <Button
              variant="outline"
              className="h-12 w-full text-base"
              disabled={busy}
              onClick={() => void change({ kind: 'deposit', taken: true }, 'deposit')}
            >
              {busy ? 'Saving…' : 'Yes, mark it taken'}
            </Button>
            <Button
              variant="ghost"
              className="h-12 w-full text-base"
              disabled={busy}
              onClick={() => {
                setConfirming(false)
                setFocus('deposit')
              }}
            >
              Go back
            </Button>
          </div>
        ) : (
          <div ref={depositRow} tabIndex={-1}>
            <Button
              variant="outline"
              className="h-12 w-full text-base"
              onClick={() => {
                setProblem(null)
                setConfirming(true)
                setFocus('confirm')
              }}
            >
              Mark deposit taken
            </Button>
          </div>
        ))}
      {editingDate ? (
        <form
          aria-label="Set the start date"
          // Our own message for a past date, not the browser's bubble.
          noValidate
          className="border-rule flex flex-col gap-2 rounded-md border p-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (!date) {
              setProblem('Pick a date.')
              return
            }
            if (date < today) {
              setProblem('Pick today or a later date.')
              return
            }
            void change({ kind: 'start', date }, 'start')
          }}
        >
          <label htmlFor={`${id}-date`} className="font-medium">
            Start date
          </label>
          <Input
            ref={dateField}
            id={`${id}-date`}
            type="date"
            min={today}
            value={date}
            className="h-12 text-base"
            onChange={(event) => setDate(event.target.value)}
          />
          <Button type="submit" variant="outline" className="h-12 w-full text-base" disabled={busy}>
            {busy ? 'Saving…' : 'Save the start date'}
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="h-12 w-full text-base"
            disabled={busy}
            onClick={() => {
              setProblem(null)
              setEditingDate(false)
              setFocus('start')
            }}
          >
            Cancel
          </Button>
        </form>
      ) : progress.startDate ? (
        <div ref={startRow} tabIndex={-1} className="flex flex-wrap items-center gap-x-3">
          <p className="flex items-center gap-1.5">
            <Check aria-hidden className="size-4 shrink-0" />
            {startDateLine(progress.startDate)}
          </p>
          <button
            type="button"
            className="inline-flex min-h-12 items-center underline"
            disabled={busy}
            onClick={() => {
              setProblem(null)
              setDate(progress.startDate ?? '')
              setEditingDate(true)
              setFocus('date')
            }}
          >
            Change
          </button>
          <button
            type="button"
            className="inline-flex min-h-12 items-center underline"
            disabled={busy}
            onClick={() => void change({ kind: 'start', date: null }, 'start')}
          >
            Clear
          </button>
        </div>
      ) : (
        <div ref={startRow} tabIndex={-1}>
          <Button
            variant="outline"
            className="h-12 w-full text-base"
            onClick={() => {
              setProblem(null)
              setDate('')
              setEditingDate(true)
              setFocus('date')
            }}
          >
            Set a start date
          </Button>
        </div>
      )}
      {problem && (
        <p role="alert" className="text-destructive text-sm">
          {problem}
        </p>
      )}
      <p className="text-muted-foreground text-sm">{CUSTOMER_SEES}</p>
    </div>
  )
}
