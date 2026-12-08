import { useEffect, useState } from 'react'
import { useParams } from 'react-router'
import { useMutation, useQuery } from '@tanstack/react-query'
import { FunctionError, callPublicFunction } from '@/api/functions'
import { CustomerAnswer } from '@/components/customer-answer'
import { PublicEstimateView, SenderMark } from '@/components/public-estimate-view'
import { Mail, Phone } from 'lucide-react'
import { answeredDay, deadAnsweredLine } from '@/lib/responses'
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

type Answered = {
  answer: string
  answeredAt: string
  business: { name: string; phone: string | null; email: string | null }
}

function NotAvailable({ answered = null }: { answered?: Answered | null }) {
  // Round 13e, mock 9: a withdrawn, expired or replaced link that was answered keeps the one fact
  // that matters, the answer arrived, and how to reach the sender. No price, scope or message.
  if (answered)
    return (
      <div className="flex flex-col gap-4 pt-8">
        <h1 className="text-section font-medium">This estimate is no longer available</h1>
        <output className="bg-soft border-action block rounded-md border-l-4 p-4 font-medium">
          {deadAnsweredLine(answered.answer, answered.business.name, answered.answeredAt)}
        </output>
        {(answered.business.phone || answered.business.email) && (
          <section aria-labelledby="dead-contact" className="flex flex-col gap-1">
            <h2 id="dead-contact" className="text-base font-medium">
              Contact {answered.business.name}
            </h2>
            {answered.business.phone && (
              <a
                href={`tel:${answered.business.phone.replace(/[^\d+]/g, '')}`}
                className="inline-flex min-h-12 items-center gap-2 underline"
              >
                <Phone aria-hidden="true" className="size-5" />
                {answered.business.phone}
              </a>
            )}
            {answered.business.email && (
              <a
                href={`mailto:${answered.business.email}`}
                className="inline-flex min-h-12 items-center gap-2 break-all underline"
              >
                <Mail aria-hidden="true" className="size-5" />
                {answered.business.email}
              </a>
            )}
          </section>
        )}
      </div>
    )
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
          answers={
            <CustomerAnswer
              token={token}
              business={estimate.business.name}
              initial={view.data.response ?? null}
              earlier={view.data.response ? null : (view.data.earlierResponse ?? null)}
            />
          }
        />
      </Shell>
    )
  }
  if (tapped && view.data?.status === 'not_available') {
    return (
      <Shell>
        <NotAvailable answered={view.data.answered ?? null} />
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
        <NotAvailable answered={landing.data.answered ?? null} />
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
