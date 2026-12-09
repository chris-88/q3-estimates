import { useState } from 'react'
import { Link } from 'react-router'
import { summaryProgress, tracksProgress, useWithdrawQuote } from '@/api/quotes'
import { JobProgressControls } from '@/components/job-progress'
import { UPDATE_CLEARS, nothingOutstanding, progressNextLine } from '@/lib/progress'
import { Button, buttonVariants } from '@/components/ui/button'
import { parseQuoteState, quoteStateLabel, type QuoteSummaryRow } from '@/lib/estimate'
import { formatEuroWhole } from '@/lib/pricing'
import { QUOTE_NEXT_STEP, quoteDate, traderQuoteAnsweredLine } from '@/lib/quotes'
import { answeredDay, firstName } from '@/lib/responses'
import { whatsAppNumber } from '@/lib/estimate'
import type { DepositRule } from '@/lib/deposit'
import { traderPlanLine, type PlanLine } from '@/lib/plan'
import {
  choiceChipLabel,
  choiceNextLine,
  summaryChoice,
  traderChoiceLine,
  updateAfterChoiceAsk,
} from '@/lib/options'
import { cn } from '@/lib/utils'

/*
 * The job screen's quote box (round 14; UX review 8, mock 4): the state, the number, the price
 * with its VAT line and good-until date, the customer's answer and message as plain text, the next
 * step after an accept, then an updated quote or withdrawing it.
 */

export function QuoteChip({ state }: { state: string }) {
  const accepted = parseQuoteState(state) === 'accepted'
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center self-start rounded-full border px-2.5 py-0.5 text-sm font-medium',
        accepted ? 'bg-panel text-on-panel border-panel' : 'border-edge text-muted-foreground',
      )}
    >
      {quoteStateLabel(state)}
    </span>
  )
}

export function QuoteBox({
  quote,
  estimateId,
  customerName,
  phone = null,
  email = null,
  choiceMessage = null,
  choicePlan = null,
}: {
  quote: QuoteSummaryRow
  estimateId: string
  customerName: string | null
  /** Round 15: the customer's contact, for the choice box's Ring. */
  phone?: string | null
  email?: string | null
  /** Round 15: the message sent with the choice (it is on the estimate's answer). */
  choiceMessage?: string | null
  /** Round 19: the chosen option's payment plan as sent (null: none). */
  choicePlan?: PlanLine[] | null
}) {
  const choice = summaryChoice(quote)
  if (choice.automatic && parseQuoteState(quote.state) !== 'withdrawn')
    return (
      <ChoiceBox
        quote={quote}
        estimateId={estimateId}
        customerName={customerName}
        phone={phone}
        email={email}
        message={choiceMessage}
        optionName={choice.optionName}
        depositCents={choice.depositCents}
        depositRule={choice.depositRule}
        plan={choicePlan}
      />
    )
  return <TraderQuoteBox quote={quote} estimateId={estimateId} customerName={customerName} />
}

function TraderQuoteBox({
  quote,
  estimateId,
  customerName,
}: {
  quote: QuoteSummaryRow
  estimateId: string
  customerName: string | null
}) {
  const withdraw = useWithdrawQuote()
  const [confirming, setConfirming] = useState(false)
  const [askingUpdate, setAskingUpdate] = useState(false)
  const state = parseQuoteState(quote.state)
  const accepted = quote.answer === 'accepted'
  const live = state === 'sent' || state === 'viewed'
  return (
    <section
      aria-labelledby="quote-heading"
      className={cn(
        'flex flex-col gap-3 rounded-md p-4',
        accepted ? 'border-action border-2' : 'border-rule border',
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <QuoteChip state={quote.state} />
        {quote.viewed_at && state !== 'withdrawn' && (
          <span className="text-muted-foreground text-sm">
            viewed {answeredDay(quote.viewed_at)}
          </span>
        )}
      </div>
      <h2 id="quote-heading" className="text-muted-foreground text-sm font-normal">
        Quote {quote.quote_number}
        {quote.version_number > 1 ? ` · version ${quote.version_number}` : ''} · sent{' '}
        {answeredDay(quote.sent_at)}
      </h2>
      <p className="text-section font-bold">{formatEuroWhole(quote.price_cents)}</p>
      <p>
        {quote.tax_label} · good until {quoteDate(quote.valid_until)}
      </p>
      {state === 'withdrawn' && (
        <p className="text-muted-foreground">You withdrew this quote. Its link no longer opens.</p>
      )}
      {quote.answer && quote.answered_at && (
        <div className="flex flex-col gap-2">
          <p className="font-medium">
            {traderQuoteAnsweredLine(quote.answer, customerName, quote.answered_at)}
          </p>
          {quote.message && (
            <div className="flex flex-col gap-1">
              <p className="text-muted-foreground text-sm">Message</p>
              {/* Plain text as typed: React escapes it; CSS keeps the line breaks. */}
              <p className="bg-soft rounded-md p-3 break-words whitespace-pre-line">
                {quote.message}
              </p>
            </div>
          )}
          {accepted && (
            <>
              <p className="font-medium">
                {progressNextLine(QUOTE_NEXT_STEP, false, null, summaryProgress(quote))}
              </p>
              {/* A hand-sent quote has no deposit: only the start date. */}
              {tracksProgress(quote) && (
                <JobProgressControls
                  estimateId={estimateId}
                  depositCents={null}
                  progress={summaryProgress(quote)}
                />
              )}
            </>
          )}
        </div>
      )}
      {accepted ? (
        // An accepted price is an agreement: replacing it is asked first, and the control is quiet.
        !askingUpdate ? (
          <button
            type="button"
            className="inline-flex min-h-12 items-center self-start underline"
            onClick={() => setAskingUpdate(true)}
          >
            Edit and send an updated quote
          </button>
        ) : (
          <div
            role="alertdialog"
            aria-labelledby="update-quote-confirm"
            className="border-rule flex flex-col gap-3 rounded-md border p-4"
          >
            <p id="update-quote-confirm" className="font-medium">
              {firstName(customerName) ?? 'Your customer'} accepted{' '}
              {formatEuroWhole(quote.price_cents)}. An updated quote replaces it and asks again.
            </p>
            {tracksProgress(quote) && <p>{UPDATE_CLEARS}</p>}
            <Link
              to={`/estimates/${estimateId}/quote`}
              className={cn(buttonVariants({ variant: 'outline' }), 'h-12 w-full text-base')}
            >
              Continue
            </Link>
            <Button
              variant="ghost"
              className="h-12 w-full text-base"
              onClick={() => setAskingUpdate(false)}
            >
              Go back
            </Button>
          </div>
        )
      ) : (
        <Link
          to={`/estimates/${estimateId}/quote`}
          className={cn(buttonVariants({ variant: 'outline' }), 'h-12 w-full text-base')}
        >
          Edit and send an updated quote
        </Link>
      )}
      {live &&
        (!confirming ? (
          <Button
            variant="outline"
            className="h-12 w-full text-base"
            onClick={() => setConfirming(true)}
          >
            Withdraw the quote
          </Button>
        ) : (
          <div
            role="alertdialog"
            aria-labelledby="withdraw-quote-confirm"
            className="border-destructive flex flex-col gap-3 rounded-md border p-4"
          >
            <p id="withdraw-quote-confirm" className="font-medium">
              {accepted
                ? `${firstName(customerName) ?? 'Your customer'} accepted ${formatEuroWhole(quote.price_cents)}. Withdraw it? They will see that it is not available.`
                : 'Withdraw this quote? Your customer will see that it is not available.'}
            </p>
            {withdraw.isError && (
              <p role="alert" className="text-destructive">
                Could not withdraw it. Check your signal and try again.
              </p>
            )}
            <Button
              variant="destructive"
              className="h-12 w-full text-base"
              disabled={withdraw.isPending}
              onClick={() => withdraw.mutate(estimateId, { onSuccess: () => setConfirming(false) })}
            >
              {withdraw.isPending ? 'Withdrawing…' : 'Yes, withdraw it'}
            </Button>
            <Button
              variant="ghost"
              className="h-12 w-full text-base"
              onClick={() => setConfirming(false)}
            >
              Keep it
            </Button>
          </div>
        ))}
    </section>
  )
}

/**
 * The customer chose an option and the quote went out by itself (round 15; UX review 9, mock 6):
 * "Aoife chose Upgraded: €10,000. Quote Q-0001 has been sent.", the message as typed, the next
 * step with the deposit, Ring filled, and an updated quote asked first (mock 7).
 */
function ChoiceBox({
  quote,
  estimateId,
  customerName,
  phone,
  email,
  message,
  optionName,
  depositCents,
  depositRule,
  plan,
}: {
  quote: QuoteSummaryRow
  estimateId: string
  customerName: string | null
  phone: string | null
  email: string | null
  message: string | null
  optionName: string | null
  depositCents: number | null
  depositRule: DepositRule | null
  plan: PlanLine[] | null
}) {
  const [asking, setAsking] = useState(false)
  const who = firstName(customerName)
  // Round 21: the deposit taken and the start date move the Next line and the filled button.
  const progress = summaryProgress(quote)
  const hasDeposit = depositCents !== null && depositCents > 0
  const settled = nothingOutstanding(hasDeposit, progress)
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
      aria-labelledby="quote-heading"
      className="border-action flex flex-col gap-3 rounded-md border-2 p-4"
    >
      <span className="bg-panel text-on-panel border-panel inline-flex shrink-0 items-center self-start rounded-full border px-2.5 py-0.5 text-sm font-medium">
        {choiceChipLabel(optionName)}
      </span>
      <h2 id="quote-heading" className="font-medium">
        {traderChoiceLine(customerName, optionName, quote.price_cents, quote.quote_number)}
      </h2>
      <p className="text-muted-foreground text-sm">
        {quote.tax_label} · good until {quoteDate(quote.valid_until)}
        {quote.answered_at ? ` · chosen ${answeredDay(quote.answered_at)}` : ''}
      </p>
      {message && (
        <div className="flex flex-col gap-1">
          <p className="text-muted-foreground text-sm">Message</p>
          {/* Plain text as typed: React escapes it; CSS keeps the line breaks. */}
          <p className="bg-soft rounded-md p-3 break-words whitespace-pre-line">{message}</p>
        </div>
      )}
      <p className="font-medium">
        {progressNextLine(
          choiceNextLine(depositRule, depositCents),
          hasDeposit,
          depositCents,
          progress,
        )}
      </p>
      {plan && <p className="text-muted-foreground text-sm">{traderPlanLine(plan)}</p>}
      {tracksProgress(quote) && (
        <JobProgressControls
          estimateId={estimateId}
          depositCents={depositCents}
          progress={progress}
        />
      )}
      {actions.map((action, index) => (
        <a
          key={action.label}
          href={action.href}
          {...(action.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
          className={cn(
            // Ring stays, but is no longer filled once nothing is outstanding.
            buttonVariants({ variant: index === 0 && !settled ? 'default' : 'outline' }),
            'h-12 w-full text-base',
          )}
        >
          {action.label}
        </a>
      ))}
      {!asking ? (
        <button
          type="button"
          className="inline-flex min-h-12 items-center self-center underline"
          onClick={() => setAsking(true)}
        >
          Send an updated quote
        </button>
      ) : (
        <div
          role="alertdialog"
          aria-labelledby="update-choice-confirm"
          className="border-rule flex flex-col gap-3 rounded-md border p-4"
        >
          <p id="update-choice-confirm" className="font-medium">
            {updateAfterChoiceAsk(customerName, optionName, quote.price_cents)}
          </p>
          {tracksProgress(quote) && <p>{UPDATE_CLEARS}</p>}
          <Link
            to={`/estimates/${estimateId}/quote`}
            className={cn(buttonVariants({ variant: 'outline' }), 'h-12 w-full text-base')}
          >
            Continue
          </Link>
          <Button
            variant="ghost"
            className="h-12 w-full text-base"
            onClick={() => setAsking(false)}
          >
            Go back
          </Button>
        </div>
      )}
    </section>
  )
}
