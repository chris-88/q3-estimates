import { useEffect, useState } from 'react'
import { useQuoteSummaries, useMarkQuoteResponsesSeen } from '@/api/quotes'
import { Fold } from '@/components/fold'
import { QuoteBox } from '@/components/quote-box'
import { chosenName, useEstimateOptions } from '@/api/options'
import { choiceChipLabel, optionPricesLine } from '@/lib/options'
import { useSender } from '@/session'
import { Link, Navigate, useParams } from 'react-router'
import { useDelivery, useEstimate, useRevoke } from '@/api/estimates'
import { AppLayout } from '@/components/layout'
import { formatDay } from '@/components/public-estimate-view'
import { ErrorBlock, LoadingBlock } from '@/components/states'
import { Button, buttonVariants } from '@/components/ui/button'
import { useEstimateResponses, useMarkResponsesSeen } from '@/api/responses'
import { AnswerChip } from '@/components/answers-card'
import {
  STATE_LABELS,
  displayState,
  dublinDate,
  readScope,
  whatsAppNumber,
  type EstimateResponseRow,
} from '@/lib/estimate'
import {
  NEXT_STEP,
  answerKind,
  answeredDay,
  currentAnswer,
  earlierAnswer,
  firstName,
  responseLabel,
  traderAnsweredLine,
} from '@/lib/responses'
import { formatEuroRange } from '@/lib/pricing'
import { cn } from '@/lib/utils'

const day = (iso: string) => formatDay(dublinDate(new Date(iso)))

/** The estimate's own details: open as before, or folded under the quote once there is one. */
function EstimatePart({
  folded,
  summary,
  children,
}: {
  folded: boolean
  summary: string
  children: React.ReactNode
}) {
  if (!folded) return <>{children}</>
  return (
    <Fold label={summary} startOpen={false}>
      <div className="flex flex-col gap-6">{children}</div>
    </Fold>
  )
}

/**
 * The customer's answer to the version he sent (round 13; UX review 7, mock 7): the chip, who
 * answered and when, the message as typed (plain text, line breaks kept), the next step after a
 * yes, and ways to reach the customer from what the estimate holds (none: no dead button).
 */
function AnswerBox({
  label,
  response,
  customerName,
  phone,
  email,
  sendQuote = null,
}: {
  label: string
  response: EstimateResponseRow
  customerName: string | null
  phone: string | null
  email: string | null
  /** The quote screen's address, when a quote can be sent from here (round 14). */
  sendQuote?: string | null
}) {
  const yes = answerKind(response.answer) === 'wants_quote'
  const who = firstName(customerName)
  const wa = phone ? whatsAppNumber(phone) : null
  const actions: { label: string; href: string; external?: boolean }[] = []
  if (phone)
    actions.push({
      label: who ? `Ring ${who}` : 'Ring your customer',
      href: `tel:${phone.replace(/[^\d+]/g, '')}`,
    })
  if (wa)
    actions.push({ label: 'Message on WhatsApp', href: `https://wa.me/${wa}`, external: true })
  if (email)
    actions.push({ label: who ? `Email ${who}` : 'Email your customer', href: `mailto:${email}` })
  return (
    <section
      aria-labelledby="answer-heading"
      className={cn(
        'flex flex-col gap-3 rounded-md p-4',
        yes ? 'border-action border-2' : 'border-rule border',
      )}
    >
      <AnswerChip answer={response.answer} label={label} />
      <h2 id="answer-heading" className="font-medium">
        {traderAnsweredLine(response.answer, customerName, response.answered_at)}
      </h2>
      {response.message && (
        <div className="flex flex-col gap-1">
          <p className="text-muted-foreground text-sm">Message</p>
          {/* Plain text as typed: React escapes it; CSS keeps the line breaks. */}
          <p className="bg-soft rounded-md p-3 break-words whitespace-pre-line">
            {response.message}
          </p>
        </div>
      )}
      {yes && (
        <p>
          {NEXT_STEP} {phone ? 'Ring first to check the details.' : ''}
        </p>
      )}
      {yes && sendQuote && (
        <Link to={sendQuote} className={cn(buttonVariants(), 'h-12 w-full text-base')}>
          Send a quote
        </Link>
      )}
      {actions.map((action, index) => (
        <a
          key={action.label}
          href={action.href}
          {...(action.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
          className={cn(
            // A yes has one filled action (the first); a no has none filled.
            buttonVariants({
              variant: yes && index === 0 && !sendQuote ? 'default' : 'outline',
            }),
            'h-12 w-full text-base',
          )}
        >
          {action.label}
        </a>
      ))}
    </section>
  )
}

/** A sent estimate: where it stands, a revised version, or withdrawing the link. */
export function EstimateStatusPage() {
  const { id = '' } = useParams()
  const estimate = useEstimate(id)
  const delivery = useDelivery(estimate.data)
  const revoke = useRevoke()
  const [confirming, setConfirming] = useState(false)
  const sender = useSender()
  const house = sender.kind === 'house'
  const quotes = useQuoteSummaries(!house)
  const quote = (quotes.data ?? []).find((q) => q.estimate_id === id) ?? null
  const markQuoteSeen = useMarkQuoteResponsesSeen()
  const unseenQuote = quote !== null && quote.answer !== null && quote.seen_at === null
  const { mutate: markQuoteSeenNow } = markQuoteSeen
  useEffect(() => {
    if (unseenQuote) markQuoteSeenNow(id)
  }, [unseenQuote, id, markQuoteSeenNow])
  const responses = useEstimateResponses()
  const storedOptions = useEstimateOptions(!house)
  const markSeen = useMarkResponsesSeen()
  const unseenHere = (responses.data ?? []).some((r) => r.estimate_id === id && r.seen_at === null)
  // Opening the estimate clears its Home card.
  const { mutate: markSeenNow } = markSeen
  useEffect(() => {
    if (unseenHere) markSeenNow(id)
  }, [unseenHere, id, markSeenNow])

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
  const rows = responses.data ?? []
  // Round 15d: an options estimate went out as three prices, never a range.
  const sentOptions = version
    ? (storedOptions.data ?? []).find((o) => o.versionId === version.id)
    : undefined
  const sentPrices = version
    ? sentOptions
      ? optionPricesLine(sentOptions.items)
      : formatEuroRange(version.lower_cents, version.upper_cents)
    : null
  // Round 15: a choice reads "Chose Upgraded", from the option's stored name.
  const answerLabel = (r: EstimateResponseRow) =>
    r.answer === 'chose'
      ? choiceChipLabel(
          chosenName(
            storedOptions.data ?? [],
            r.version_id,
            (r as Record<string, unknown>).option_key,
          ),
        )
      : responseLabel(r.answer)
  const answer = currentAnswer(rows, row.id, row.current_version_id)
  const earlier = answer ? null : earlierAnswer(rows, row.id, row.current_version_id)

  return (
    <AppLayout>
      <div className="flex flex-col gap-1 pt-2">
        <Link to="/home" className="inline-flex min-h-12 items-center underline">
          Back to home
        </Link>
        <h1 className="text-section font-medium">{scope.title ?? 'Untitled estimate'}</h1>
        {row.customer_name && <p className="text-muted-foreground">{row.customer_name}</p>}
      </div>

      {quote && (
        <QuoteBox
          quote={quote}
          estimateId={row.id}
          customerName={row.customer_name}
          phone={row.customer_phone}
          email={row.customer_email}
          choiceMessage={answer?.answer === 'chose' ? answer.message : null}
          choicePlan={
            (sentOptions?.items ?? []).find(
              (i) => i.key === (answer as Record<string, unknown> | null)?.option_key,
            )?.plan ?? null
          }
        />
      )}
      {quotes.isError && (
        <p role="alert" className="text-destructive">
          Could not load the quote.{' '}
          <button type="button" className="underline" onClick={() => void quotes.refetch()}>
            Try again
          </button>
        </p>
      )}

      <EstimatePart
        folded={quote !== null}
        summary={`The estimate${sentPrices ? ` · ${sentPrices}` : ''} · ${answer ? answerLabel(answer) : STATE_LABELS[state]}`}
      >
        {answer && (
          <AnswerBox
            label={answerLabel(answer)}
            response={answer}
            customerName={row.customer_name}
            phone={row.customer_phone}
            email={row.customer_email}
            sendQuote={!house && !quote ? `/estimates/${row.id}/quote` : null}
          />
        )}
        {earlier && (
          <p className="text-muted-foreground text-sm">
            An earlier version was answered: {responseLabel(earlier.answer)},{' '}
            {answeredDay(earlier.answered_at)}. The version you sent last has no answer yet.
          </p>
        )}
        {responses.isError && (
          <p role="alert" className="text-destructive">
            Could not load your customer's answer.{' '}
            <button type="button" className="underline" onClick={() => void responses.refetch()}>
              Try again
            </button>
          </p>
        )}

        <h2 className="text-title font-medium">The link</h2>
        <dl className="bg-soft grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-md p-4">
          <dt className="text-muted-foreground">Status</dt>
          <dd className="font-medium">{STATE_LABELS[state]}</dd>
          {version && (
            <>
              <dt className="text-muted-foreground">Sent</dt>
              <dd>
                {sentPrices}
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
      </EstimatePart>
      {/* No answer, or a no: a quote can still be sent, but nothing pushes it. */}
      {/* Only once both are in, so the outlined button never flashes before the filled one. */}
      {!house &&
        quotes.isSuccess &&
        responses.isSuccess &&
        !quote &&
        answerKind(answer?.answer) !== 'wants_quote' && (
          <Link
            to={`/estimates/${row.id}/quote`}
            className={cn(buttonVariants({ variant: 'outline' }), 'h-12 w-full text-base')}
          >
            Send a quote
          </Link>
        )}
    </AppLayout>
  )
}
