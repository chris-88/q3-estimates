import { useId } from 'react'

/*
 * A percentage on a native range input, the one slider the app uses (the price range in Your
 * usual pricing and on Q3's estimates, and the deposit on an options estimate): a thumb drags it,
 * the arrow keys move it, the label names it and the value text reads it aloud.
 */
export function PercentSlider({
  label,
  hint,
  value,
  max,
  step,
  shown,
  valueText,
  onChange,
}: {
  label: string
  hint?: string
  /** Where the thumb sits. */
  value: number
  max: number
  step: number
  /** What the value reads as on screen ("± 10%", "25%", "No deposit"). */
  shown: string
  /** What a screen reader hears for the value. */
  valueText: string
  onChange: (value: number) => void
}) {
  const id = useId()
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="text-base font-medium">
          {label}
        </label>
        <output htmlFor={id} className="text-title font-medium tabular-nums">
          {shown}
        </output>
      </div>
      {hint && <p className="text-muted-foreground text-sm">{hint}</p>}
      <input
        id={id}
        type="range"
        min={0}
        max={max}
        step={step}
        value={value}
        aria-valuetext={valueText}
        onChange={(event) => onChange(Number(event.target.value))}
        className="accent-action h-12 w-full cursor-pointer"
      />
      <div className="text-muted-foreground flex justify-between text-xs" aria-hidden="true">
        <span>0%</span>
        <span>{max}%</span>
      </div>
    </div>
  )
}
