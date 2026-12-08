import { useState } from 'react'
import { Link } from 'react-router'
import { FileText, Plus } from 'lucide-react'
import { AddCreditAction, useNewEstimateGate } from '@/components/add-credit'
import { AnswersCard, answersCardAbove, cardItems } from '@/components/answers-card'
import { useEstimateResponses } from '@/api/responses'
import { answeredDay, currentAnswer, unseen } from '@/lib/responses'
import { jobChip } from '@/lib/quotes'
import { useQuoteSummaries } from '@/api/quotes'
import { chosenName, useEstimateOptions } from '@/api/options'
import { choiceChipLabel, optionPricesLine, summaryChoice } from '@/lib/options'
import { formatEuroWhole } from '@/lib/pricing'
import { InstallHint, installHintDue } from '@/components/install-hint'
import { AppLayout } from '@/components/layout'
import { buttonVariants } from '@/components/ui/button'
import { useCreditSummary } from '@/api/credits'
import { useEstimateHistory } from '@/api/estimates'
import { useTraderProfile } from '@/api/profile'
import { AfterFirstSendCard, TwoQuickQuestions } from '@/components/profile-prompts'
import { profileComplete } from '@/lib/profile'
import { freeLeftLine } from '@/lib/credits'
import { formatMicros } from '@/lib/pricing'
import { ErrorBlock, LoadingBlock } from '@/components/states'
import { historyLine } from '@/lib/history'
import { cn } from '@/lib/utils'
import { senderIdentity, senderName } from '@/lib/sender'
import { useSender, useUser } from '@/session'

/** The credit balance, quiet, linking to Credits. Nothing while it loads or if it fails. */
function BalanceSlot() {
  const summary = useCreditSummary()
  if (!summary.data) return null
  const s = summary.data
  return (
    <Link
      to="/credits"
      className="border-rule flex min-h-12 shrink-0 flex-col items-end justify-center rounded-md border px-3 py-1 text-right"
    >
      <span className="text-sm font-medium">{formatMicros(s.availableMicros)}</span>
      <span className="text-muted-foreground text-xs">
        {freeLeftLine(s) ??
          (s.estimatesCovered === null || s.estimatesCovered === undefined
            ? 'Credit'
            : `enough for ${s.estimatesCovered}`)}
      </span>
    </Link>
  )
}

function EmptyHistory() {
  return (
    <div className="border-rule flex flex-col items-center gap-2 rounded-md border border-dashed px-4 py-8 text-center">
      <FileText aria-hidden="true" className="text-muted-foreground size-8" />
      <p className="font-medium">No estimates yet</p>
      <p className="text-muted-foreground max-w-[32ch] text-sm">
        Your drafts and the estimates you send will be listed here.
      </p>
    </div>
  )
}

function History() {
  const user = useUser()
  const sender = useSender()
  const history = useEstimateHistory(user.id)
  const responses = useEstimateResponses()
  const quotes = useQuoteSummaries(sender.kind === 'business')
  const storedOptions = useEstimateOptions(sender.kind === 'business')
  let body
  if (history.isPending) body = <LoadingBlock label="Loading your estimates" />
  else if (history.isError)
    body = (
      <ErrorBlock
        message="Could not load your estimates. Check your signal and try again."
        onRetry={() => void history.refetch()}
      />
    )
  else if (history.data.length === 0) body = <EmptyHistory />
  else {
    const identity = senderIdentity(sender)
    body = (
      <ul className="divide-rule border-rule flex flex-col divide-y rounded-md border">
        {history.data.map((entry) => {
          const response = currentAnswer(
            responses.data ?? [],
            entry.estimate.id,
            entry.estimate.current_version_id,
          )
          const line = historyLine(
            entry,
            identity,
            undefined,
            sender.kind === 'house',
            response,
            sender.kind !== 'house',
          )
          // Round 15d: an options estimate went out as three prices, never a range.
          const sent = entry.version
            ? (storedOptions.data ?? []).find((o) => o.versionId === entry.version?.id)
            : undefined
          const prices = sent ? optionPricesLine(sent.items) : line.range
          // One chip per job (round 14): a quote that is not withdrawn, else the answer, else the
          // link's state.
          const quote = (quotes.data ?? []).find((q) => q.estimate_id === entry.estimate.id)
          const quoteShows = quote !== undefined && quote.state !== 'withdrawn'
          // Round 15: a choice reads "Chose Upgraded", from the option's stored name.
          const chose = response?.answer === 'chose'
          const choiceName = chose
            ? chosenName(
                storedOptions.data ?? [],
                response.version_id,
                (response as Record<string, unknown>).option_key,
              )
            : null
          const auto = quote ? summaryChoice(quote) : null
          const chip = jobChip(
            quote?.state ?? null,
            line.answer ? (chose ? choiceChipLabel(choiceName) : line.status) : null,
            line.answer === 'wants_quote' || (chose && choiceName !== null),
            auto?.automatic ? choiceChipLabel(auto.optionName) : null,
          )
          return (
            <li key={entry.estimate.id}>
              <Link
                to={`/estimates/${entry.estimate.id}`}
                className="hover:bg-soft flex min-h-16 flex-col gap-0.5 px-4 py-3"
              >
                <span className="flex items-baseline justify-between gap-3">
                  <span className="font-medium">{line.title}</span>
                  {chip ? (
                    <span
                      className={cn(
                        'inline-flex shrink-0 items-center rounded-full border px-2.5 py-0.5 text-sm font-medium',
                        chip.tone === 'filled'
                          ? 'bg-panel text-on-panel border-panel'
                          : 'border-edge text-muted-foreground',
                      )}
                    >
                      {chip.label}
                    </span>
                  ) : (
                    <span className="shrink-0 text-sm font-medium">{line.status}</span>
                  )}
                </span>
                <span className="text-muted-foreground text-sm">
                  {(quoteShows
                    ? [
                        line.customer,
                        `Quote ${formatEuroWhole(quote.price_cents)}`,
                        answeredDay(quote.sent_at),
                      ]
                    : [line.customer, line.date, prices]
                  )
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </Link>
            </li>
          )
        })}
      </ul>
    )
  }
  return (
    <section aria-labelledby="history-heading" className="flex flex-col gap-3">
      <h2 id="history-heading" className="text-title font-medium">
        Your estimates
      </h2>
      {body}
    </section>
  )
}

export function HomePage() {
  const sender = useSender()
  const user = useUser()
  // Decided once per visit: the card that shows stays put while this Home is open.
  const [installDue] = useState(installHintDue)
  const gate = useNewEstimateGate(sender)
  const profile = useTraderProfile(user.id, sender.kind === 'business')
  const history = useEstimateHistory(user.id)
  // Answers he has not opened yet (round 13): their card ranks first of all cards.
  const responses = useEstimateResponses()
  // Only once History is in, so the card names the customer and the job from the first frame.
  const quotes = useQuoteSummaries(sender.kind === 'business')
  const fresh = history.data ? cardItems(unseen(responses.data ?? []), quotes.data ?? []) : []
  const answersAbove = fresh.length > 0 && answersCardAbove(fresh)
  const needsPicks =
    sender.kind === 'business' &&
    profile.data !== undefined &&
    !(profile.data?.profile_complete || profileComplete(profile.data))
  if (needsPicks) {
    return (
      <AppLayout>
        <TwoQuickQuestions userId={user.id} />
      </AppLayout>
    )
  }
  const sentOne = (history.data ?? []).some((e) => e.estimate.current_version_id !== null)
  return (
    <AppLayout>
      <div className="flex items-start justify-between gap-3 pt-2">
        <div>
          <p className="text-muted-foreground text-sm">
            {sender.kind === 'house' ? 'Sending as' : 'Your business'}
          </p>
          <h1 className="text-title font-medium">{senderName(sender)}</h1>
        </div>
        {sender.kind === 'business' && <BalanceSlot />}
      </div>

      {answersAbove && <AnswersCard items={fresh} entries={history.data ?? []} />}

      {gate.kind === 'top_up' ? (
        <AddCreditAction reason={gate.reason} />
      ) : (
        <div className="flex flex-col gap-2">
          <Link to="/new" className={cn(buttonVariants(), 'h-16 w-full gap-3 text-lg')}>
            <Plus aria-hidden="true" className="size-6" />
            New estimate
          </Link>
          <p className="text-muted-foreground text-sm">
            Tap the microphone on your keyboard and talk through the job, or type it.
          </p>
        </div>
      )}

      {/*
       * Under the main action, so the next job is still the first thing he sees, and one card at
       * a time: the install card (once per phone), else after the first send "Plan your year",
       * then "Tell us about your business" (UX review 6, findings 8 and grade 4).
       */}
      {fresh.length > 0 ? (
        !answersAbove && <AnswersCard items={fresh} entries={history.data ?? []} />
      ) : installDue ? (
        <InstallHint />
      ) : (
        sender.kind === 'business' && sentOne && <AfterFirstSendCard userId={user.id} />
      )}

      <History />
    </AppLayout>
  )
}
