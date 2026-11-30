import { useEffect, useState } from 'react'
import { Link, Navigate, useSearchParams } from 'react-router'
import { useSender } from '@/session'
import { FunctionError } from '@/api/functions'
import { summaryPollMs, useCheckout, useCreditSummary, useLedger } from '@/api/credits'
import { AppLayout } from '@/components/layout'
import { formatDay } from '@/components/public-estimate-view'
import { ErrorBlock, LoadingBlock } from '@/components/states'
import { Button } from '@/components/ui/button'
import { ledgerText, salesOpen } from '@/lib/credits'
import { dublinDate } from '@/lib/estimate'
import { formatMicros } from '@/lib/pricing'

const SALES_OFF_KEY = 'q3.estimates.salesOff'

function readSalesOff(): boolean {
  try {
    return window.sessionStorage.getItem(SALES_OFF_KEY) === '1'
  } catch {
    return false
  }
}

function rememberSalesOff() {
  try {
    window.sessionStorage.setItem(SALES_OFF_KEY, '1')
  } catch {
    // Not remembered: the next tap asks again.
  }
}

/** Only a route back into this app's own estimates. */
export function safeBack(value: string | null): string | null {
  return value && /^\/estimates\/[0-9a-f-]{36}\/send$/.test(value) ? value : null
}

const POLL_FOR_MS = 20_000

export function CreditsPage() {
  const sender = useSender()
  if (sender.kind === 'house') return <Navigate to="/home" replace />
  return <Credits />
}

function Credits() {
  const [params] = useSearchParams()
  const checkoutResult = params.get('checkout')
  const back = safeBack(params.get('back'))
  const [pollUntil] = useState(() => (checkoutResult === 'success' ? Date.now() + POLL_FOR_MS : 0))
  const [polling, setPolling] = useState(pollUntil > 0)
  useEffect(() => {
    if (!polling) return
    const timer = window.setTimeout(() => setPolling(false), Math.max(0, pollUntil - Date.now()))
    return () => window.clearTimeout(timer)
  }, [polling, pollUntil])

  const summary = useCreditSummary({ pollMs: polling ? 2000 : false })
  // The ledger follows the summary, so a delivered line appears with the new balance.
  const ledger = useLedger({ pollMs: summaryPollMs(summary.data, polling ? 2000 : false) })
  const checkout = useCheckout()
  const [salesOff, setSalesOff] = useState(readSalesOff)
  const [checkoutProblem, setCheckoutProblem] = useState<string | null>(null)

  function addTen() {
    setCheckoutProblem(null)
    checkout.mutate(undefined, {
      onSuccess: (response) => {
        if (response.status === 'payments_not_configured') {
          rememberSalesOff()
          setSalesOff(true)
          return
        }
        window.location.assign(response.url)
      },
      onError: (error) =>
        setCheckoutProblem(
          error instanceof FunctionError && error.code === 'rate_limited'
            ? 'Too many tries in the last hour. Try again later.'
            : 'Could not open the payment page. Check your signal and try again.',
        ),
    })
  }

  let body
  if (summary.isPending) body = <LoadingBlock label="Loading your credit" />
  else if (summary.isError)
    body = (
      <ErrorBlock
        message="Could not load your credit. Check your signal and try again."
        onRetry={() => void summary.refetch()}
      />
    )
  else {
    const s = summary.data
    const open = salesOpen(s.salesEnabled, salesOff)
    body = (
      <>
        <section
          aria-labelledby="balance-heading"
          className="bg-soft flex flex-col gap-1 rounded-md p-4"
        >
          <h2 id="balance-heading" className="text-muted-foreground text-sm font-normal">
            Available
          </h2>
          <p className="text-section font-medium">{formatMicros(s.availableMicros)}</p>
          {s.reservedMicros > 0 && (
            <p className="text-sm">
              {formatMicros(s.reservedMicros)} held for estimates sent but not opened yet.
            </p>
          )}
          {s.freeAllowanceApplies && (
            <p className="text-sm">
              {s.freeDraftsRemaining} of {s.freeDraftLimit} free drafts left.
            </p>
          )}
        </section>

        <section aria-labelledby="offer-heading" className="flex flex-col gap-3">
          <h2 id="offer-heading" className="text-title font-medium">
            Founding offer
          </h2>
          <p>Put €10 in and we add €10 in usage credit. No subscription.</p>
          <p className="text-muted-foreground text-sm">
            The extra €10 is added once, on your first top-up. You are only charged when your
            customer opens an estimate.
          </p>
          {open ? (
            <>
              {checkoutProblem && (
                <p role="alert" className="text-destructive">
                  {checkoutProblem}
                </p>
              )}
              <Button
                className="h-12 w-full text-base"
                disabled={checkout.isPending}
                onClick={addTen}
              >
                {checkout.isPending ? 'Opening the payment page…' : 'Add €10'}
              </Button>
            </>
          ) : (
            <p className="border-primary rounded-md border p-3 font-medium">
              Top-ups open soon. Nothing has been charged.
            </p>
          )}
        </section>

        <section aria-labelledby="ledger-heading" className="flex flex-col gap-2">
          <h2 id="ledger-heading" className="text-title font-medium">
            Recent
          </h2>
          {ledger.isPending ? (
            <LoadingBlock label="Loading recent changes" />
          ) : ledger.isError ? (
            <ErrorBlock
              message="Could not load recent changes."
              onRetry={() => void ledger.refetch()}
            />
          ) : ledger.data.length === 0 ? (
            <p className="text-muted-foreground">Nothing yet. Top-ups and charges show here.</p>
          ) : (
            <ul className="divide-rule border-rule divide-y rounded-md border">
              {ledger.data.map((line) => {
                const words = ledgerText(line.kind, line.amountMicros, line.estimate)
                return (
                  <li key={line.id} className="flex items-baseline justify-between gap-3 px-4 py-3">
                    <span className="flex flex-col">
                      <span>{words.text}</span>
                      <span className="text-muted-foreground text-sm">
                        {formatDay(dublinDate(new Date(line.createdAt)))}
                      </span>
                    </span>
                    <span className="shrink-0 tabular-nums">{words.amount}</span>
                  </li>
                )
              })}
            </ul>
          )}
        </section>

        <section aria-labelledby="limits-heading" className="flex flex-col gap-2">
          <h2 id="limits-heading" className="text-base font-medium">
            How usage works
          </h2>
          <p className="text-muted-foreground text-sm">
            Your first {s.freeDraftLimit} estimates are read free. After that, reading your notes
            uses a little credit, held when you send and charged only when your customer opens the
            estimate; editing by hand is free. Readings are limited to 3 per estimate, 10 an hour
            and 30 a day, and to {formatMicros(2_000_000)} of usage a day. To read new notes your
            available credit must cover {formatMicros(100_000)} beyond what you have used. A link
            not opened in 30 days expires and anything held for it is released.
          </p>
        </section>
      </>
    )
  }

  return (
    <AppLayout>
      <div className="flex flex-col gap-1 pt-2">
        {back ? (
          <Link to={back} className="inline-flex min-h-12 items-center underline">
            Back to your estimate
          </Link>
        ) : (
          <Link to="/home" className="inline-flex min-h-12 items-center underline">
            Back to home
          </Link>
        )}
        <h1 className="text-section font-medium">Credit</h1>
      </div>
      {checkoutResult === 'success' && (
        <output className="bg-soft block rounded-md p-3">
          Payment received. Your balance updates in a moment.
        </output>
      )}
      {checkoutResult === 'cancelled' && (
        <output className="block rounded-md border p-3">
          Payment cancelled. Nothing was charged.
        </output>
      )}
      {body}
    </AppLayout>
  )
}
