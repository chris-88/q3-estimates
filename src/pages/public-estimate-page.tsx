import { useEffect, useState } from 'react'
import { useParams } from 'react-router'
import { useMutation, useQuery } from '@tanstack/react-query'
import { FunctionError, callPublicFunction } from '@/api/functions'
import { CustomerAnswer } from '@/components/customer-answer'
import { PublicEstimateView, SenderMark } from '@/components/public-estimate-view'
import { answeredDay } from '@/lib/responses'
import { LoadingBlock } from '@/components/states'
import { Button } from '@/components/ui/button'
import { PublicEstimateResponseSchema, PublicViewResponseSchema, TokenSchema } from '@/lib/estimate'

/*
 * The customer's page, `/#/e/<token>`. No sign-in, the trader's branding, and nothing about the
 * estimate until the customer taps "View estimate" (that tap is the delivery evidence). The token
 * stays in memory: it is never stored, never put in the title, never sent as a query.
 */

function useNoIndex() {
  useEffect(() => {
    const meta = document.createElement('meta')
    meta.name = 'robots'
    meta.content = 'noindex, nofollow'
    document.head.appendChild(meta)
    const referrer = document.createElement('meta')
    referrer.name = 'referrer'
    referrer.content = 'no-referrer'
    document.head.appendChild(referrer)
    return () => {
      meta.remove()
      referrer.remove()
    }
  }, [])
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <main className="max-w-form mx-auto flex w-full flex-1 flex-col gap-6 px-4 pt-6 pb-10">
        {children}
      </main>
      <footer className="text-muted-foreground px-4 pb-6 text-center text-xs">
        Sent with Q3 Estimates
      </footer>
    </div>
  )
}

function problemText(error: unknown): string {
  if (error instanceof FunctionError && error.code === 'rate_limited')
    return 'Too many tries from this connection. Wait a few minutes, then try again.'
  if (error instanceof FunctionError && error.code === 'offline')
    return 'Could not load the estimate. Check your connection and try again.'
  return 'Something went wrong loading the estimate. Try again in a minute.'
}

function NotAvailable() {
  return (
    <div className="flex flex-col gap-2 pt-8">
      <h1 className="text-section font-medium">This estimate is not available</h1>
      <p className="text-muted-foreground">
        The link may be mistyped, out of date or withdrawn. Ask the person who sent it for a new
        link.
      </p>
    </div>
  )
}

function Problem({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-col gap-3 pt-8">
      <p>{problemText(error)}</p>
      <Button variant="outline" className="h-12 self-start px-6" onClick={onRetry}>
        Try again
      </Button>
    </div>
  )
}

export function PublicEstimatePage() {
  const { token = '' } = useParams()
  // One page per link: moving to another link without a page load starts afresh, never showing
  // the last link's estimate or answer.
  return <PublicEstimate key={token} token={token} />
}

function PublicEstimate({ token }: { token: string }) {
  useNoIndex()
  const valid = TokenSchema.safeParse(token).success
  const [tapped, setTapped] = useState(false)
  // Answered on this visit (the stored answer counts too, from the view's `response`).
  const [answeredNow, setAnswered] = useState(false)

  const landing = useQuery({
    queryKey: ['public-estimate', token],
    enabled: valid,
    retry: false,
    gcTime: 0,
    queryFn: () => callPublicFunction('public-estimate', { token }, PublicEstimateResponseSchema),
  })
  const view = useMutation({
    mutationFn: () =>
      callPublicFunction('public-estimate-view', { token }, PublicViewResponseSchema),
  })
  const answered =
    answeredNow || (view.data?.status === 'viewed' && (view.data.response ?? null) !== null)

  if (!valid) {
    return (
      <Shell>
        <NotAvailable />
      </Shell>
    )
  }

  if (tapped && view.data?.status === 'viewed') {
    const estimate = view.data.estimate
    return (
      <Shell>
        <PublicEstimateView
          estimate={estimate}
          nextStepOutlined={answered}
          answers={
            <CustomerAnswer
              token={token}
              business={estimate.business.name}
              house={estimate.house === true}
              initial={view.data.response ?? null}
              onAnswered={() => setAnswered(true)}
            />
          }
        />
      </Shell>
    )
  }
  if (tapped && view.data?.status === 'not_available') {
    return (
      <Shell>
        <NotAvailable />
      </Shell>
    )
  }

  if (landing.isPending) {
    return (
      <Shell>
        <LoadingBlock label="Loading the estimate" />
      </Shell>
    )
  }
  if (landing.isError) {
    return (
      <Shell>
        <Problem error={landing.error} onRetry={() => void landing.refetch()} />
      </Shell>
    )
  }
  if (landing.data.status === 'not_available') {
    return (
      <Shell>
        <NotAvailable />
      </Shell>
    )
  }

  const { business } = landing.data
  return (
    <Shell>
      <div className="flex flex-col gap-6 pt-4">
        <SenderMark
          name={business.name}
          logoUrl={business.logoUrl}
          initials={business.initials}
          house={landing.data.house === true}
        />
        <div className="flex flex-col gap-2">
          <h1 className="text-section font-medium">{business.name} has sent you an estimate</h1>
          {landing.data.response && (
            <p className="font-medium">
              You answered this estimate on {answeredDay(landing.data.response.answeredAt)}.
            </p>
          )}
          <p className="text-muted-foreground">
            Tapping View estimate lets {business.name} know you have opened it.
          </p>
        </div>
        {view.isError && (
          <p role="alert" className="text-destructive">
            {problemText(view.error)}
          </p>
        )}
        <Button
          className="h-12 w-full text-base"
          disabled={view.isPending}
          onClick={() => {
            setTapped(true)
            view.mutate()
          }}
        >
          {view.isPending ? 'Opening…' : 'View estimate'}
        </Button>
      </div>
    </Shell>
  )
}
