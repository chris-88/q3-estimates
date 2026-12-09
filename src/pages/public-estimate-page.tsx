import { useState } from 'react'
import { useParams } from 'react-router'
import { useMutation, useQuery } from '@tanstack/react-query'
import { callPublicFunction } from '@/api/functions'
import { readPublicQuote } from '@/api/quotes'
import { readEstimateView, type ChooseOutcome } from '@/api/options'
import { ChosenQuote, OptionChoice, type ChosenView } from '@/components/option-choice'
import { readDepositRule, type DepositRule } from '@/lib/deposit'
import { readPlan } from '@/lib/plan'
import { AnsweredBlock, CustomerAnswer } from '@/components/customer-answer'
import { QuoteScreen } from '@/pages/public-quote-page'
import { ContactBlock, Shell, loadProblemText, useNoIndex } from '@/components/public-shell'
import { PublicEstimateView, SenderMark } from '@/components/public-estimate-view'
import { answeredDay, deadAnsweredLine } from '@/lib/responses'
import { LoadingBlock } from '@/components/states'
import { Button } from '@/components/ui/button'
import {
  PublicEstimateResponseSchema,
  TokenSchema,
  dublinDate,
  initialsFor,
  type CustomerResponse,
  type PublicSnapshot,
} from '@/lib/estimate'

/*
 * The customer's page, `/#/e/<token>`. No sign-in, the trader's branding, and nothing about the
 * estimate until the customer taps "View estimate" (that tap is the delivery evidence). The token
 * stays in memory: it is never stored, never put in the title, never sent as a query.
 */

/** "There's a quote for this job now", with the way to it. */
function QuoteNotice({
  business,
  sentAt,
  onOpen,
}: {
  business: string
  sentAt: string
  onOpen: () => void
}) {
  const when = sentAt ? answeredDay(sentAt) : null
  return (
    <section
      aria-labelledby="quote-notice"
      className="border-action flex flex-col gap-2 rounded-md border-2 p-4"
    >
      <h2 id="quote-notice" className="text-title font-medium">
        There's a quote for this job now.
      </h2>
      <p>
        {business} sent you one exact price{when ? ` on ${when}` : ''}.
      </p>
      <Button className="h-12 w-full text-base" onClick={onOpen}>
        Open the quote
      </Button>
    </section>
  )
}

function problemText(error: unknown): string {
  return loadProblemText(error, 'estimate')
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
      <div className="flex flex-col gap-4 pt-4">
        <SenderMark
          name={answered.business.name}
          logoUrl={null}
          initials={initialsFor(answered.business.name)}
        />
        <h1 className="text-section font-medium">This estimate is no longer available</h1>
        <output className="bg-soft border-action block rounded-md border-l-4 p-4 font-medium">
          {deadAnsweredLine(answered.answer, answered.business.name, answered.answeredAt)}
        </output>
        <ContactBlock business={answered.business} />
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
  const [openQuote, setOpenQuote] = useState(false)
  const [quoteSentNow, setQuoteSentNow] = useState(false)

  const landing = useQuery({
    queryKey: ['public-estimate', token],
    enabled: valid,
    retry: false,
    gcTime: 0,
    queryFn: () => callPublicFunction('public-estimate', { token }, PublicEstimateResponseSchema),
  })
  const view = useMutation({ mutationFn: () => readEstimateView(token) })
  const [chosen, setChosen] = useState<{ view: ChosenView; conflict: boolean } | null>(null)

  if (!valid) {
    return (
      <Shell>
        <NotAvailable />
      </Shell>
    )
  }

  // The quote for this job, opened by the estimate's own token (no second token anywhere).
  if (openQuote) {
    return (
      <Shell>
        <QuoteScreen quoteKey={{ estimateToken: token }} />
      </Shell>
    )
  }

  // Round 15: chosen just now (or first, elsewhere): the page becomes the quote.
  if (chosen) {
    return (
      <Shell>
        <ChosenQuote
          view={chosen.view}
          conflict={chosen.conflict}
          takeFocus
          quoteKey={{ estimateToken: token }}
        />
      </Shell>
    )
  }

  if (tapped && view.data?.view.status === 'viewed') {
    const { options, depositRule } = view.data
    const data = view.data.view
    const estimate = data.estimate
    const quote = data.quote ?? (quoteSentNow ? { quoteNumber: '', sentAt: '' } : null)
    const stored = data.response ?? null
    // Three options (never on Q3's own estimates): chosen already, or still to choose.
    if (options && estimate.house !== true) {
      if (stored?.answer === 'chose')
        return (
          <Shell>
            <Reopened token={token} stored={stored} depositRule={depositRule} />
          </Shell>
        )
      if (!quote)
        return (
          <Shell>
            <PublicEstimateView
              estimate={estimate}
              priceSlot={
                <OptionChoice
                  token={token}
                  business={estimate.business.name}
                  taxLabel={estimate.taxLabel}
                  options={options}
                  depositRule={depositRule}
                  initial={stored}
                  onChosen={(outcome) => {
                    const made = chosenFromAnswer(outcome, estimate, depositRule)
                    if (made) setChosen({ view: made, conflict: outcome.kind === 'conflict' })
                    else view.mutate()
                  }}
                  onQuoteSent={() => setQuoteSentNow(true)}
                />
              }
            />
          </Shell>
        )
    }
    return (
      <Shell>
        {quote && (
          <QuoteNotice
            business={estimate.business.name}
            sentAt={quote.sentAt}
            onOpen={() => setOpenQuote(true)}
          />
        )}
        <PublicEstimateView
          estimate={estimate}
          answers={
            quote ? (
              // Once a price exists, the range cannot be answered: only an answer already given.
              stored && <AnsweredBlock response={stored} business={estimate.business.name} />
            ) : (
              <CustomerAnswer
                token={token}
                business={estimate.business.name}
                initial={stored}
                earlier={stored ? null : (data.earlierResponse ?? null)}
                onQuoteSent={() => setQuoteSentNow(true)}
              />
            )
          }
        />
      </Shell>
    )
  }
  if (tapped && view.data?.view.status === 'not_available') {
    return (
      <Shell>
        <NotAvailable answered={view.data.view.answered ?? null} />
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

/** The quote a choice made, from the choice's own answer and the estimate as sent. */
function chosenFromAnswer(
  outcome: Extract<ChooseOutcome, { kind: 'chose' | 'conflict' }>,
  estimate: PublicSnapshot,
  viewRule: DepositRule | null,
): ChosenView | null {
  const { quote, response } = outcome
  if (!quote) return null
  return {
    business: estimate.business,
    house: estimate.house === true,
    jobTitle: estimate.jobTitle,
    quoteNumber: quote.quoteNumber,
    quotedOn: dublinDate(new Date(response.answeredAt)),
    priceCents: quote.priceCents,
    taxLabel: quote.taxLabel,
    validUntil: quote.validUntil,
    option: quote.option,
    depositCents: quote.deposit.cents,
    plan: readPlan((quote as { plan?: unknown }).plan),
    // The quote's own rule when the server returns it, else this version's.
    depositRule: readDepositRule((quote as { depositRule?: unknown }).depositRule) ?? viewRule,
    answeredAt: response.answeredAt,
    message: response.message,
    inclusions: estimate.inclusions,
    exclusions: estimate.exclusions,
    exclusionsNoneSpecified: estimate.exclusionsNoneSpecified,
  }
}

/**
 * The link opened again after a choice: the quote it made, read by the estimate's own token, with
 * its origin, option words and deposit as stored on it (round 15c). An updated quote sent by hand
 * since (origin `trader`) is the round 14 quote page, with its own accept or no.
 */
function Reopened({
  token,
  stored,
  depositRule,
}: {
  token: string
  stored: CustomerResponse
  /** This version's rule; the quote was sent under it. */
  depositRule: DepositRule | null
}) {
  const quoteKey = { estimateToken: token }
  const read = useQuery({
    queryKey: ['public-quote', quoteKey],
    retry: false,
    gcTime: 0,
    queryFn: () => readPublicQuote(quoteKey),
  })
  if (read.isPending) return <LoadingBlock label="Loading the quote" />
  const data = read.data
  const option = data?.status === 'quote' ? (data.option ?? null) : null
  if (data?.status === 'quote' && data.origin === 'customer_choice' && option) {
    const q = data.quote
    return (
      <ChosenQuote
        quoteKey={quoteKey}
        view={{
          business: q.business,
          jobTitle: q.jobTitle,
          quoteNumber: q.quoteNumber,
          quotedOn: q.quotedOn,
          priceCents: q.priceCents,
          taxLabel: q.taxLabel,
          validUntil: q.validUntil,
          option,
          depositCents: data.deposit?.cents ?? null,
          plan: readPlan(data.paymentPlan),
          progress: data.progress,
          depositRule,
          answeredAt: stored.answeredAt,
          message: stored.message,
          inclusions: q.inclusions,
          exclusions: q.exclusions,
          exclusionsNoneSpecified: q.exclusionsNoneSpecified,
        }}
      />
    )
  }
  return <QuoteScreen quoteKey={quoteKey} />
}
