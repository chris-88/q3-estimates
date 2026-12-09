import { PercentSlider } from '@/components/percent-slider'
import { formatEuroRange, formatEuroWhole } from '@/lib/pricing'
import type { PriceTax } from '@/lib/pricing'
import { EXAMPLE_JOB_CENTS, exampleRange } from '@/lib/worked-figures'

/*
 * The price range, one control everywhere (settings, setup and each estimate): a native range
 * input, 0 to 25% in steps of 1, so a thumb drags it and the arrow keys move it, with a label and
 * a value text that reads the example aloud. A value saved earlier above 25% (the old field
 * allowed up to 100) is kept as it is until the trader moves the slider, and the screen says so.
 */

export const RANGE_MAX = 25
export const RANGE_DEFAULT = 10

/** Where the thumb sits for a stored value; null shows the default. */
export function sliderPosition(value: number | null): number {
  if (value === null) return RANGE_DEFAULT
  return Math.min(RANGE_MAX, Math.max(0, Math.round(value)))
}

export function RangeSlider({
  value,
  onChange,
  label = 'Price range',
  hint = 'How far either side of your price the range runs.',
  showUnset = false,
  tax = null,
}: {
  value: number | null
  onChange: (value: number) => void
  label?: string
  hint?: string
  /** Say "Not set" for no value (on an estimate, where a range is needed to send). */
  showUnset?: boolean
  /** The tax choice in force: with "VAT included" the example shows the VAT added. */
  tax?: PriceTax | null
}) {
  const position = sliderPosition(value)
  const shown = value ?? RANGE_DEFAULT
  const example = exampleRange(shown, tax)
  const exampleText = example ? formatEuroRange(example.lowerCents, example.upperCents) : ''
  const job = formatEuroWhole(EXAMPLE_JOB_CENTS)
  // From the library: VAT added for "VAT included", so the example never claims less.
  const exampleLead = example?.vatAdded
    ? `A job that works out at ${job} before VAT reads`
    : `A ${job} job reads`
  const exampleTail = example?.vatAdded ? ', VAT included' : ''
  const kept = value !== null && (value > RANGE_MAX || !Number.isInteger(value))
  return (
    <div className="flex flex-col gap-2">
      <PercentSlider
        label={label}
        hint={hint}
        value={position}
        max={RANGE_MAX}
        step={1}
        shown={value === null && showUnset ? 'Not set' : `± ${shown}%`}
        valueText={`${shown} percent: ${exampleLead.charAt(0).toLowerCase()}${exampleLead.slice(1)} ${exampleText}${exampleTail}`}
        onChange={onChange}
      />
      <p className="text-sm">
        {exampleLead} <span className="font-medium">{exampleText}</span>
        {exampleTail}
      </p>
      {value === null && showUnset && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm">Not set yet: move the slider, or</p>
          <button
            type="button"
            className="border-primary h-12 rounded-md border px-4 font-medium"
            onClick={() => onChange(RANGE_DEFAULT)}
          >
            Use ± {RANGE_DEFAULT}%
          </button>
        </div>
      )}
      {kept && (
        <p className="border-primary rounded-md border p-2 text-sm">
          Your saved range is {value}%, outside what the slider sets. It stays as it is until you
          move the slider.
        </p>
      )}
    </div>
  )
}
