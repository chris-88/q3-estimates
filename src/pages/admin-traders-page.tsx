import { useEffect, useRef, useState } from 'react'
import { Link, Navigate } from 'react-router'
import { useAdminTraders, type AdminFilters } from '@/api/profile'
import { AppLayout } from '@/components/layout'
import { formatDay } from '@/components/public-estimate-view'
import { ErrorBlock, LoadingBlock } from '@/components/states'
import { Button } from '@/components/ui/button'
import { dublinDate } from '@/lib/estimate'
import { COUNTIES, TRADES, labelFor, type AdminTraderRow } from '@/lib/profile'
import { cn } from '@/lib/utils'
import { useSender } from '@/session'

/*
 * The tradesmen list, for Q3 admins only (house members flagged admin by the booking system).
 * Counts, kinds and bands; contact details only where the trader ticked (the server decides).
 * Self-declared answers are shown as given, never as checked. No export.
 */

const day = (iso: string | null) => (iso ? formatDay(dublinDate(new Date(iso))) : 'Never')

const DEFAULT_FILTERS: AdminFilters = {
  trade: null,
  county: null,
  interest: false,
  paying: null,
  sort: 'last_active',
}

export function AdminTradersPage() {
  const sender = useSender()
  if (sender.kind !== 'house' || !sender.admin) return <Navigate to="/home" replace />
  return <TradersList />
}

function Chip({ children, strong = false }: { children: React.ReactNode; strong?: boolean }) {
  return (
    <span
      className={cn(
        'rounded-sm border px-1.5 py-0.5 text-xs font-medium',
        strong ? 'bg-panel text-on-panel border-panel' : 'border-rule',
      )}
    >
      {children}
    </span>
  )
}

function list(keys: string[] | null, kind: 'trade' | 'county' | 'jobKind', other?: string | null) {
  const labels = (keys ?? []).map((k) =>
    k === 'other' && other ? other : (labelFor(kind, k) ?? k),
  )
  return labels.length ? labels.join(', ') : 'Not given'
}

function Detail({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="break-words">{value ?? 'Not given'}</dd>
    </>
  )
}

const yesNo = (v: boolean | null) => (v === true ? 'Yes' : v === false ? 'No' : null)

function TraderCard({ row }: { row: AdminTraderRow }) {
  const [open, setOpen] = useState(false)
  const id = `trader-${row.trader_id}`
  return (
    <li className="border-rule rounded-md border">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className="flex w-full flex-col gap-1 p-4 text-left"
      >
        <span className="flex items-start justify-between gap-2">
          <span className="font-medium">{row.business_name ?? 'No business name yet'}</span>
          <Chip strong={row.paying}>{row.paying ? 'Paying' : 'Free'}</Chip>
        </span>
        <span className="text-sm">{list(row.trades, 'trade', row.trade_other)}</span>
        <span className="text-muted-foreground text-sm">{list(row.counties, 'county')}</span>
        <span className="text-muted-foreground text-sm">
          Signed up {day(row.signed_up_at)} · last active {day(row.last_active_at)}
        </span>
        <span className="text-sm">
          {row.estimates_sent} sent
          {row.opened_pct !== null ? ` · ${row.opened_pct}% opened` : ''}
        </span>
        {row.q3_work_interest && (
          <span>
            <Chip strong>Wants to hear about work</Chip>
          </span>
        )}
        {(row.contact_phone || row.contact_email) && (
          <span className="text-sm break-all">
            {[row.contact_phone, row.contact_email].filter(Boolean).join(' · ')}
          </span>
        )}
      </button>
      {open && (
        <div id={id} className="border-rule border-t p-4">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            <Detail
              label="Years trading"
              value={labelFor('yearsTrading', row.years_trading_band)}
            />
            <Detail label="Team size" value={labelFor('teamSize', row.team_size_band)} />
            <Detail label="Business type" value={labelFor('businessType', row.business_type)} />
            <Detail label="VAT registered" value={yesNo(row.vat_registered)} />
            <Detail label="Insured" value={yesNo(row.insured)} />
            <Detail label="Registrations" value={row.registrations} />
            <Detail label="Usual job size" value={labelFor('jobSize', row.job_size_band)} />
            <Detail label="Website" value={row.website} />
            <Detail
              label="Heard from"
              value={
                row.heard_from === 'other' && row.heard_from_other
                  ? row.heard_from_other
                  : labelFor('heardFrom', row.heard_from)
              }
            />
            <Detail label="Feature emails" value={row.product_emails ? 'Yes' : 'No'} />
            <Detail label="Top-ups" value={String(row.topups)} />
          </dl>
          <h3 className="mt-4 text-sm font-medium">Worked out from estimates sent</h3>
          <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            <Detail
              label="Kinds of job"
              value={row.job_kinds.length ? list(row.job_kinds, 'jobKind') : null}
            />
            <Detail label="Usual size" value={labelFor('jobSize', row.usual_size_band)} />
          </dl>
          <h3 className="mt-4 text-sm font-medium">Where the sign-up came from</h3>
          <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            <Detail label="Source" value={row.utm_source} />
            <Detail label="Medium" value={row.utm_medium} />
            <Detail label="Campaign" value={row.utm_campaign} />
            <Detail label="Content" value={row.utm_content} />
            <Detail label="Referrer" value={row.referrer_host} />
            <Detail label="Landing page" value={row.landing_path} />
          </dl>
        </div>
      )}
    </li>
  )
}

function FilterSheet({
  open,
  filters,
  onApply,
  onClose,
}: {
  open: boolean
  filters: AdminFilters
  onApply: (f: AdminFilters) => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const [draft, setDraft] = useState(filters)
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) {
      setDraft(filters)
      dialog.showModal()
    }
    if (!open && dialog.open) dialog.close()
  }, [open, filters])
  return (
    <dialog
      ref={ref}
      aria-labelledby="filters-heading"
      onClose={onClose}
      className="m-0 mt-auto w-full max-w-none rounded-t-md p-0 backdrop:bg-black/40"
    >
      <form
        method="dialog"
        className="max-w-form mx-auto flex flex-col gap-4 p-4"
        onSubmit={() => onApply(draft)}
      >
        <h2 id="filters-heading" className="text-title font-medium">
          Filter
        </h2>
        <label className="flex flex-col gap-1.5">
          <span className="font-medium">Trade</span>
          <select
            className="border-input h-12 rounded-md border bg-transparent px-2 text-base"
            value={draft.trade ?? ''}
            onChange={(e) => setDraft({ ...draft, trade: e.target.value || null })}
          >
            <option value="">Any trade</option>
            {TRADES.map((t) => (
              <option key={t.key} value={t.key}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="font-medium">County</span>
          <select
            className="border-input h-12 rounded-md border bg-transparent px-2 text-base"
            value={draft.county ?? ''}
            onChange={(e) => setDraft({ ...draft, county: e.target.value || null })}
          >
            <option value="">Any county</option>
            {COUNTIES.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-h-12 items-center gap-3">
          <input
            type="checkbox"
            className="size-5"
            checked={draft.interest}
            onChange={(e) => setDraft({ ...draft, interest: e.target.checked })}
          />
          <span>Wants to hear about work</span>
        </label>
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 font-medium">Paying</legend>
          {(
            [
              ['any', 'Everyone', null],
              ['yes', 'Paying only', true],
              ['no', 'Never paid', false],
            ] as const
          ).map(([key, text, value]) => (
            <label key={key} className="flex min-h-12 items-center gap-3">
              <input
                type="radio"
                name="paying"
                className="size-5"
                checked={draft.paying === value}
                onChange={() => setDraft({ ...draft, paying: value })}
              />
              <span>{text}</span>
            </label>
          ))}
        </fieldset>
        <div className="flex gap-2">
          <Button type="submit" className="h-12 flex-1 text-base">
            Show tradesmen
          </Button>
          <Button
            type="button"
            variant="outline"
            className="h-12 px-4"
            onClick={() => setDraft(DEFAULT_FILTERS)}
          >
            Clear
          </Button>
        </div>
      </form>
    </dialog>
  )
}

function TradersList() {
  const [filters, setFilters] = useState<AdminFilters>(DEFAULT_FILTERS)
  const [sheet, setSheet] = useState(false)
  const traders = useAdminTraders(filters)
  const rows = traders.data?.pages.flatMap((p) => p.rows) ?? []
  const total = traders.data?.pages[0]?.total ?? 0
  const active = [filters.trade, filters.county, filters.interest || null, filters.paying].filter(
    (v) => v !== null && v !== false,
  ).length

  return (
    <AppLayout>
      <div className="flex flex-col gap-1 pt-2">
        <Link to="/account" className="inline-flex min-h-12 items-center underline">
          Back to your account
        </Link>
        <h1 className="text-section font-medium">Tradesmen</h1>
        <p className="text-sm">Self-declared answers are not checked.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" className="h-12 px-4" onClick={() => setSheet(true)}>
          Filter{active ? ` (${active})` : ''}
        </Button>
        <fieldset className="flex gap-2">
          <legend className="sr-only">Sort by</legend>
          {(
            [
              ['last_active', 'Last active'],
              ['estimates_sent', 'Estimates sent'],
            ] as const
          ).map(([sort, text]) => (
            <Button
              key={sort}
              type="button"
              variant="outline"
              aria-pressed={filters.sort === sort}
              className="aria-pressed:bg-panel aria-pressed:text-on-panel h-12 px-3"
              onClick={() => setFilters({ ...filters, sort })}
            >
              {text}
            </Button>
          ))}
        </fieldset>
      </div>
      <FilterSheet
        open={sheet}
        filters={filters}
        onApply={(f) => {
          setFilters(f)
          setSheet(false)
        }}
        onClose={() => setSheet(false)}
      />
      {traders.isPending ? (
        <LoadingBlock label="Loading tradesmen" />
      ) : traders.isError ? (
        <ErrorBlock
          message="Could not load the list. Check your signal and try again."
          onRetry={() => void traders.refetch()}
        />
      ) : rows.length === 0 ? (
        <p className="text-muted-foreground py-6 text-center">
          {active ? 'No tradesmen match these filters.' : 'No tradesmen have signed up yet.'}
        </p>
      ) : (
        <>
          <p className="text-muted-foreground text-sm">
            {total} {total === 1 ? 'tradesman' : 'tradesmen'}
          </p>
          <ul className="flex flex-col gap-3">
            {rows.map((row) => (
              <TraderCard key={row.trader_id} row={row} />
            ))}
          </ul>
          {traders.hasNextPage && (
            <Button
              variant="outline"
              className="h-12 w-full text-base"
              disabled={traders.isFetchingNextPage}
              onClick={() => void traders.fetchNextPage()}
            >
              {traders.isFetchingNextPage ? 'Loading…' : 'Show more'}
            </Button>
          )}
        </>
      )}
    </AppLayout>
  )
}
