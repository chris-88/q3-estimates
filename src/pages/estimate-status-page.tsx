import { useState } from 'react'
import { Link, Navigate, useParams } from 'react-router'
import { useDelivery, useEstimate, useRevoke } from '@/api/estimates'
import { AppLayout } from '@/components/layout'
import { formatDay } from '@/components/public-estimate-view'
import { ErrorBlock, LoadingBlock } from '@/components/states'
import { Button, buttonVariants } from '@/components/ui/button'
import { STATE_LABELS, displayState, dublinDate, readScope } from '@/lib/estimate'
import { formatEuroRange } from '@/lib/pricing'
import { cn } from '@/lib/utils'

const day = (iso: string) => formatDay(dublinDate(new Date(iso)))

/** A sent estimate: where it stands, a revised version, or withdrawing the link. */
export function EstimateStatusPage() {
  const { id = '' } = useParams()
  const estimate = useEstimate(id)
  const delivery = useDelivery(estimate.data)
  const revoke = useRevoke()
  const [confirming, setConfirming] = useState(false)

  if (estimate.isPending) {
    return (
      <AppLayout>
        <LoadingBlock label="Loading the estimate" />
      </AppLayout>
    )
  }
  if (estimate.isError) {
    return (
      <AppLayout>
        <ErrorBlock
          message="Could not load this estimate. Check your signal and try again."
          onRetry={() => void estimate.refetch()}
        />
      </AppLayout>
    )
  }
  const row = estimate.data
  if (row === null) return <Navigate to="/home" replace />
  if (row.state === 'draft' && row.current_version_id === null) {
    return <Navigate to={`/estimates/${row.id}/edit`} replace />
  }

  const scope = readScope(row.draft)
  const link = delivery.data?.link ?? null
  const version = delivery.data?.version ?? null
  const state = displayState({ state: row.state, linkExpiresAt: link?.expires_at ?? null })
  const linkLive = link !== null && link.revoked_at === null && state !== 'expired'

  return (
    <AppLayout>
      <div className="flex flex-col gap-1 pt-2">
        <Link to="/home" className="inline-flex min-h-12 items-center underline">
          Back to home
        </Link>
        <h1 className="text-section font-medium">{scope.title ?? 'Untitled estimate'}</h1>
        {row.customer_name && <p className="text-muted-foreground">{row.customer_name}</p>}
      </div>

      <dl className="bg-soft grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-md p-4">
        <dt className="text-muted-foreground">Status</dt>
        <dd className="font-medium">{STATE_LABELS[state]}</dd>
        {version && (
          <>
            <dt className="text-muted-foreground">Sent</dt>
            <dd>
              {formatEuroRange(version.lower_cents, version.upper_cents)}
              {version.version_number > 1 ? ` · version ${version.version_number}` : ''}
              {` · ${day(version.created_at)}`}
            </dd>
          </>
        )}
        {link?.first_viewed_at && (
          <>
            <dt className="text-muted-foreground">Opened</dt>
            <dd>{day(link.first_viewed_at)}</dd>
          </>
        )}
        {linkLive && link.expires_at && (
          <>
            <dt className="text-muted-foreground">Link works until</dt>
            <dd>{day(link.expires_at)}</dd>
          </>
        )}
      </dl>
      {delivery.isError && (
        <p role="alert" className="text-destructive">
          Could not load the delivery details.{' '}
          <button type="button" className="underline" onClick={() => void delivery.refetch()}>
            Try again
          </button>
        </p>
      )}
      <p className="text-muted-foreground text-sm">
        An estimate counts as delivered when your customer taps View estimate on the link.
      </p>

      <section aria-labelledby="change-heading" className="flex flex-col gap-3">
        <h2 id="change-heading" className="text-title font-medium">
          Change it
        </h2>
        <p className="text-sm">
          Sending a revised version makes a new link and withdraws the one you sent before.
        </p>
        <Link
          to={`/estimates/${row.id}/edit`}
          className={cn(buttonVariants({ variant: 'outline' }), 'h-12 w-full text-base')}
        >
          Edit and send a revised version
        </Link>
      </section>

      {linkLive && (
        <section aria-labelledby="withdraw-heading" className="flex flex-col gap-3">
          <h2 id="withdraw-heading" className="text-title font-medium">
            Withdraw the link
          </h2>
          {!confirming ? (
            <Button
              variant="outline"
              className="h-12 w-full text-base"
              onClick={() => setConfirming(true)}
            >
              Withdraw the link
            </Button>
          ) : (
            <div
              role="alertdialog"
              aria-labelledby="withdraw-confirm"
              className="border-destructive flex flex-col gap-3 rounded-md border p-4"
            >
              <p id="withdraw-confirm" className="font-medium">
                Withdraw this link? Your customer will see that the estimate is not available.
              </p>
              {revoke.isError && (
                <p role="alert" className="text-destructive">
                  Could not withdraw it. Check your signal and try again.
                </p>
              )}
              <Button
                variant="destructive"
                className="h-12 w-full text-base"
                disabled={revoke.isPending}
                onClick={() => revoke.mutate(row.id, { onSuccess: () => setConfirming(false) })}
              >
                {revoke.isPending ? 'Withdrawing…' : 'Yes, withdraw it'}
              </Button>
              <Button
                variant="ghost"
                className="h-12 w-full text-base"
                onClick={() => setConfirming(false)}
              >
                Keep it
              </Button>
            </div>
          )}
        </section>
      )}
      {revoke.isSuccess && (
        <output className="block">The link is withdrawn. It no longer opens.</output>
      )}
    </AppLayout>
  )
}
