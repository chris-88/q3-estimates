import { useState, type ReactNode } from 'react'
import { FormField } from '@/components/form-field'
import { centsToEuros, eurosToCents, parsePercent } from '@/lib/business'

/*
 * Inputs that hold what the trader typed and report the number it means (or null when blank or
 * not a number, with an error written beside the field). The typed text is kept, so a half-typed
 * figure is never rewritten under their thumb.
 */

type Common = {
  id: string
  label: string
  hint?: ReactNode
  className?: string
  after?: ReactNode
}

function useTyped<T>(
  initial: T | null,
  show: (value: T) => string,
  parse: (text: string) => T | null,
) {
  const [text, setText] = useState(() => (initial === null ? '' : show(initial)))
  const value = text.trim() === '' ? null : parse(text.trim())
  const invalid = text.trim() !== '' && value === null
  return { text, setText, value, invalid }
}

export function MoneyField({
  cents,
  onChange,
  ...common
}: Common & { cents: number | null; onChange: (cents: number | null) => void }) {
  const typed = useTyped(cents, centsToEuros, eurosToCents)
  return (
    <FormField
      {...common}
      inputMode="decimal"
      value={typed.text}
      error={typed.invalid ? 'Enter an amount in euro, like 1200 or 1,200.50.' : undefined}
      onChange={(event) => {
        typed.setText(event.target.value)
        const text = event.target.value.trim()
        onChange(text === '' ? null : eurosToCents(text))
      }}
    />
  )
}

export function PercentField({
  value,
  onChange,
  ...common
}: Common & { value: number | null; onChange: (value: number | null) => void }) {
  const typed = useTyped(value, String, parsePercent)
  return (
    <FormField
      {...common}
      inputMode="decimal"
      value={typed.text}
      error={typed.invalid ? 'Enter a percentage, like 20 or 12.5.' : undefined}
      onChange={(event) => {
        typed.setText(event.target.value)
        const text = event.target.value.trim()
        onChange(text === '' ? null : parsePercent(text))
      }}
    />
  )
}

const parseDays = (text: string) => {
  if (!/^\d{1,4}([.,]\d{1,2})?$/.test(text)) return null
  return Number(text.replace(',', '.'))
}

export function DaysField({
  value,
  onChange,
  ...common
}: Common & { value: number | null; onChange: (value: number | null) => void }) {
  const typed = useTyped(value, String, parseDays)
  return (
    <FormField
      {...common}
      inputMode="decimal"
      value={typed.text}
      error={typed.invalid ? 'Enter a number of days, like 5 or 2.5.' : undefined}
      onChange={(event) => {
        typed.setText(event.target.value)
        const text = event.target.value.trim()
        onChange(text === '' ? null : parseDays(text))
      }}
    />
  )
}
