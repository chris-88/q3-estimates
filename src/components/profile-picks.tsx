import { useId, useState, type ReactNode } from 'react'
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
  children: ReactNode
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

export function TradePicks({
  value,
  onChange,
  error,
  legend = <span className="text-base font-medium">Your trade</span>,
  hint = 'Pick all that apply.',
}: {
  value: PicksValue
  onChange: (value: PicksValue) => void
  error?: string
  /** The question: a plain label, or the page heading in onboarding. */
  legend?: ReactNode
  hint?: string
}) {
  const id = useId()
  return (
    <fieldset
      className="flex flex-col gap-2"
      aria-describedby={[`${id}-th`, error ? `${id}-te` : ''].filter(Boolean).join(' ')}
    >
      <legend className="mb-1">{legend}</legend>
      <p id={`${id}-th`} className="text-muted-foreground text-sm">
        {hint}
      </p>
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
      {error && (
        <p id={`${id}-te`} role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
    </fieldset>
  )
}

export function CountyPicks({
  value,
  onChange,
  error,
  legend = <span className="text-base font-medium">Where you work</span>,
  hint = 'Pick every county you take work in.',
  searchFirst = false,
}: {
  value: PicksValue
  onChange: (value: PicksValue) => void
  error?: string
  legend?: ReactNode
  hint?: string
  /** Onboarding: only the counties matching the search, with the picked ones listed under it. */
  searchFirst?: boolean
}) {
  const id = useId()
  const [search, setSearch] = useState('')
  const needle = search.trim().toLowerCase()
  const matches = (c: { label: string }) => c.label.toLowerCase().includes(needle)
  const counties = searchFirst
    ? COUNTIES.filter((c) => (needle ? matches(c) : value.counties.includes(c.key)))
    : COUNTIES.filter((c) => !needle || matches(c) || value.counties.includes(c.key))
  const picked = COUNTIES.filter((c) => value.counties.includes(c.key)).map((c) => c.label)
  return (
    <fieldset
      className="flex flex-col gap-2"
      aria-describedby={[`${id}-ch`, error ? `${id}-ce` : ''].filter(Boolean).join(' ')}
    >
      <legend className="mb-1">{legend}</legend>
      <p id={`${id}-ch`} className="text-muted-foreground text-sm">
        {hint}
      </p>
      <label htmlFor={`${id}-search`} className="sr-only">
        Find a county
      </label>
      <Input
        id={`${id}-search`}
        type="search"
        placeholder="Find a county"
        autoComplete="off"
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
        {needle !== '' && counties.length === 0 && (
          <p className="text-muted-foreground text-sm">No county matches that.</p>
        )}
      </div>
      {searchFirst && (
        <p className="text-muted-foreground text-sm" aria-live="polite">
          {picked.length > 0 ? `Picked: ${picked.join(', ')}` : 'None picked yet.'}
        </p>
      )}
      {error && (
        <p id={`${id}-ce`} role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
    </fieldset>
  )
}

export function ProfilePicks({
  value,
  onChange,
  errors,
}: {
  value: PicksValue
  onChange: (value: PicksValue) => void
  errors: PicksErrors
}) {
  return (
    <div className="flex flex-col gap-6">
      <TradePicks value={value} onChange={onChange} error={errors.trades} />
      <CountyPicks value={value} onChange={onChange} error={errors.counties} />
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
