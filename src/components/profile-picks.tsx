import { useId, useState } from 'react'
import type { Picks } from '@/api/profile'
import { Input } from '@/components/ui/input'
import { COUNTIES, TRADES } from '@/lib/profile'
import { cn } from '@/lib/utils'

/*
 * Setup's two required quick picks: the trades (chips, several allowed, "Other" opens a text box)
 * and the counties (chips with a search box). Lists come from `@/lib/profile`, never retyped.
 */

export type PicksValue = { trades: string[]; tradeOther: string; counties: string[] }

export const emptyPicks = (): PicksValue => ({ trades: [], tradeOther: '', counties: [] })

export type PicksErrors = { trades?: string; counties?: string }

export function checkPicks(value: PicksValue): PicksErrors {
  const errors: PicksErrors = {}
  if (value.trades.length === 0) errors.trades = 'Pick at least one trade.'
  else if (value.trades.includes('other') && !value.tradeOther.trim())
    errors.trades = 'Say which trade, in a few words.'
  if (value.counties.length === 0) errors.counties = 'Pick at least one county.'
  return errors
}

function Chip({
  selected,
  onToggle,
  children,
}: {
  selected: boolean
  onToggle: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onToggle}
      className={cn(
        'min-h-12 rounded-md border px-3 text-left text-base',
        selected ? 'bg-panel text-on-panel border-panel' : 'border-input bg-background',
      )}
    >
      {children}
    </button>
  )
}

const toggle = (list: string[], key: string) =>
  list.includes(key) ? list.filter((k) => k !== key) : [...list, key]

export function ProfilePicks({
  value,
  onChange,
  errors,
}: {
  value: PicksValue
  onChange: (value: PicksValue) => void
  errors: PicksErrors
}) {
  const id = useId()
  const [search, setSearch] = useState('')
  const needle = search.trim().toLowerCase()
  const counties = COUNTIES.filter(
    (c) => !needle || c.label.toLowerCase().includes(needle) || value.counties.includes(c.key),
  )
  return (
    <div className="flex flex-col gap-6">
      <fieldset
        className="flex flex-col gap-2"
        aria-describedby={errors.trades ? `${id}-te` : undefined}
      >
        <legend className="mb-1 text-base font-medium">Your trade</legend>
        <p className="text-muted-foreground text-sm">Pick all that apply.</p>
        <div className="flex flex-wrap gap-2">
          {TRADES.map((t) => (
            <Chip
              key={t.key}
              selected={value.trades.includes(t.key)}
              onToggle={() => onChange({ ...value, trades: toggle(value.trades, t.key) })}
            >
              {t.label}
            </Chip>
          ))}
        </div>
        {value.trades.includes('other') && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-other`} className="text-sm font-medium">
              Your other trade
            </label>
            <Input
              id={`${id}-other`}
              maxLength={80}
              className="h-12 text-base"
              value={value.tradeOther}
              onChange={(e) => onChange({ ...value, tradeOther: e.target.value })}
            />
          </div>
        )}
        {errors.trades && (
          <p id={`${id}-te`} role="alert" className="text-destructive text-sm">
            {errors.trades}
          </p>
        )}
      </fieldset>

      <fieldset
        className="flex flex-col gap-2"
        aria-describedby={errors.counties ? `${id}-ce` : undefined}
      >
        <legend className="mb-1 text-base font-medium">Where you work</legend>
        <p className="text-muted-foreground text-sm">Pick every county you take work in.</p>
        <label htmlFor={`${id}-search`} className="sr-only">
          Find a county
        </label>
        <Input
          id={`${id}-search`}
          type="search"
          placeholder="Find a county"
          className="h-12 text-base"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <div className="flex flex-wrap gap-2">
          {counties.map((c) => (
            <Chip
              key={c.key}
              selected={value.counties.includes(c.key)}
              onToggle={() => onChange({ ...value, counties: toggle(value.counties, c.key) })}
            >
              {c.label}
            </Chip>
          ))}
          {counties.length === 0 && (
            <p className="text-muted-foreground text-sm">No county matches that.</p>
          )}
        </div>
        {errors.counties && (
          <p id={`${id}-ce`} role="alert" className="text-destructive text-sm">
            {errors.counties}
          </p>
        )}
      </fieldset>
    </div>
  )
}

/** The picks in the shape `savePicks` writes. */
export function picksToWrite(value: PicksValue): Picks {
  return {
    trades: value.trades,
    counties: value.counties,
    trade_other: value.trades.includes('other') ? value.tradeOther.trim() || null : null,
  }
}
