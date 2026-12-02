import { useState } from 'react'
import { Minus, Plus } from 'lucide-react'

/*
 * A whole number with minus and plus buttons (48px targets) and a box that can be typed in.
 * The typed text is kept while he types; the number is passed up only when it is whole and in
 * range, and the box settles back to the last good number when it loses focus.
 */
export function Stepper({
  id,
  label,
  value,
  min,
  max,
  onChange,
  unit,
}: {
  id: string
  label: string
  value: number
  min: number
  max: number
  onChange: (value: number) => void
  /** Said after the number for screen readers, e.g. "days". */
  unit: string
}) {
  // What he is typing, while he types; otherwise the number itself.
  const [draft, setDraft] = useState<string | null>(null)
  const text = draft ?? String(value)
  const step = (delta: number) => {
    setDraft(null)
    onChange(Math.min(max, Math.max(min, value + delta)))
  }
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      <div className="ml-auto flex items-center gap-1">
        <button
          type="button"
          aria-label={`Fewer ${unit}`}
          disabled={value <= min}
          onClick={() => step(-1)}
          className="border-input flex size-12 items-center justify-center rounded-md border disabled:opacity-40"
        >
          <Minus aria-hidden="true" className="size-5" />
        </button>
        <input
          id={id}
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          step={1}
          value={text}
          onChange={(event) => {
            setDraft(event.target.value)
            const n = Number(event.target.value)
            if (event.target.value.trim() !== '' && Number.isInteger(n) && n >= min && n <= max)
              onChange(n)
          }}
          onBlur={() => setDraft(null)}
          className="border-input h-12 w-16 rounded-md border bg-transparent text-center text-base tabular-nums"
        />
        <button
          type="button"
          aria-label={`More ${unit}`}
          disabled={value >= max}
          onClick={() => step(1)}
          className="border-input flex size-12 items-center justify-center rounded-md border disabled:opacity-40"
        >
          <Plus aria-hidden="true" className="size-5" />
        </button>
      </div>
    </div>
  )
}
