import { useRef, useState } from 'react'
import { Link, useParams } from 'react-router'
import { FunctionError } from '@/api/functions'
import { useLogoUrl } from '@/api/business'
import { markShared, useDelivery, useEstimate, usePublish } from '@/api/estimates'
import { AppLayout } from '@/components/layout'
import { PublicEstimateView, formatDay } from '@/components/public-estimate-view'
import { ErrorBlock, LoadingBlock } from '@/components/states'
import { Button, buttonVariants } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  NotPublishableSchema,
  PriceChangedSchema,
  buildEstimateOptions,
  buildPublicSnapshot,
  canPublish,
  dublinDate,
  type Channel,
  type PublishResponse,
} from '@/lib/estimate'
import { estimateForPublish, missingText, type EstimateRow } from '@/lib/estimate-row'
import { formatEuroRange, formatMicros } from '@/lib/pricing'
import { sendCost, type SendCost } from '@/lib/credits'
import { useCreditSummary } from '@/api/credits'
import { emailLink, shareMessage, whatsAppLink } from '@/lib/share'
import { cn } from '@/lib/utils'
import { useServerNotes } from '@/api/estimates'
import { enquiryConsoleUrl, senderIdentity, senderName, asSent } from '@/lib/sender'
import { useSender, useUser } from '@/session'
import { useTraderProfile } from '@/api/profile'
import {
  forgetWords,
  keepWords,
  startingWords,
  useEstimateOptions,
  type DraftWords,
} from '@/api/options'
import { OptionWordsSheet, OptionsRow } from '@/components/option-words'
import { forgetWeeks, planRuleLine, startingWeeks } from '@/lib/plan'
import {
  depositRuleLine,
  effectiveRule,
  forgetDeposit,
  startingDeposit,
  type DepositDraft,
} from '@/lib/deposit'
import {
  sendOptionsWayOut,
  optionPricesLine,
  sendOptionsCommitment,
  withOptionsRange,
  wordsProblem,
  wordsToSend,
} from '@/lib/options'

export function SendPage() {
  const { id = '' } = useParams()
  const estimate = useEstimate(id)
  if (estimate.isPending) {
    return (
      <AppLayout>
        <LoadingBlock label="Loading the estimate" />
      </AppLayout>
    )
  }
  if (estimate.isError || estimate.data === null) {
    return (
      <AppLayout>
        <ErrorBlock
          message="Could not load this estimate. Check your signal and try again."
          onRetry={() => void estimate.refetch()}
        />
      </AppLayout>
    )
  }
  return <SendGate row={estimate.data} />
}

/**
 * Round 15: a tradesman's estimate goes out with three options, their words starting from his
 * first trade's copy, so his profile is read first. Q3's own keep the range.
 */
function SendGate({ row }: { row: EstimateRow }) {
  const sender = useSender()
  const user = useUser()
  const house = sender.kind === 'house'
  const profile = useTraderProfile(user.id, !house)
  if (!house && profile.isPending)
    return (
      <AppLayout>
        <LoadingBlock label="Loading the estimate" />
      </AppLayout>
    )
  const firstTrade = profile.data?.trades?.[0] ?? null
  return <Send row={row} startWords={house ? null : startingWords(row.id, firstTrade)} />
}

type Problem =
  | { kind: 'price_changed'; lowerCents: number; upperCents: number }
  | { kind: 'missing'; codes: { code: string }[] }
  | { kind: 'offline' }
  | { kind: 'balance' }
  | { kind: 'rate_limited' }
  | { kind: 'deposit'; reason: 'no_materials' | 'pct' }
  | { kind: 'other' }

function Send({ row, startWords }: { row: EstimateRow; startWords: DraftWords | null }) {
  const sender = useSender()
  const house = sender.kind === 'house'
  // Three options for a tradesman's estimate; Q3's own keep the range (the server refuses them).
  const [draftWords, setDraftWords] = useState(startWords)
  const [wordsOpen, setWordsOpen] = useState(false)
  const logo = useLogoUrl(sender.kind === 'business' ? sender.business.logo_path : null)
  const extras = useServerNotes(row.id)
  const delivery = useDelivery(row)
  const publish = usePublish()
  const summary = useCreditSummary({ enabled: !house })
  const idempotencyKey = useRef(crypto.randomUUID())
  const [problem, setProblem] = useState<Problem | null>(null)
  const [published, setPublished] = useState<PublishResponse | null>(null)
  const [now] = useState(() => new Date())

  const identity = senderIdentity(sender)
  // Priced as publish prices it: a house member's always "VAT included" (asHouseEstimate), so a
  // stale tax mode on a house draft never brings price_changed.
  const forPublish = withOptionsRange(draftWords !== null, asSent(sender, estimateForPublish(row)))
  const check = canPublish(forPublish, identity)
  const materialsCents =
    forPublish.pricing.mode === 'detailed'
      ? (forPublish.pricing.detailed.materialsCents ?? null)
      : null
  // Round 16: the deposit he set in the editor (kept on this phone), else the rule the version
  // sent last went out with, else 10%. Read here, not in a gate, so the screen stays mounted
  // when the publish changes the estimate's version.
  const stored = useEstimateOptions(!house && row.current_version_id !== null)
  const previousRule =
    (stored.data ?? []).find((o) => o.versionId === row.current_version_id)?.depositRule ?? null
  const depositDraft: DepositDraft | null = house ? null : startingDeposit(row.id, previousRule)
  const depositRule = depositDraft ? effectiveRule(depositDraft, materialsCents) : null
  const labourDays =
    forPublish.pricing.mode === 'detailed' && forPublish.pricing.detailed.labour.kind === 'days'
      ? forPublish.pricing.detailed.labour.days
      : null
  const jobWeeks = house
    ? null
    : startingWeeks(
        row.id,
        (stored.data ?? []).find((o) => o.versionId === row.current_version_id)?.jobWeeks,
        labourDays,
      )
  const ruleLoading = !house && row.current_version_id !== null && stored.isPending && !published

  if (published) {
    return (
      <Share
        row={row}
        url={published.url}
        expiresAt={published.expiresAt}
        enquiryRef={extras.data?.enquiryRef ?? null}
      />
    )
  }

  if (!check.ok) {
    return (
      <AppLayout>
        <h1 className="text-section pt-2 font-medium">Not ready to send yet</h1>
        <ul className="flex flex-col gap-1 pl-5">
          {check.missing.map((m) => (
            <li key={m.code} className="list-disc">
              {missingText(m, row.channel)}
            </li>
          ))}
        </ul>
        <Link
          to={`/estimates/${row.id}/edit`}
          className={cn(buttonVariants(), 'h-12 w-full text-base')}
        >
          Back to the estimate
        </Link>
      </AppLayout>
    )
  }

  const channel = forPublish.delivery.channel as Channel
  // The options at the worked-out price (the library's figures, never worked out here).
  const options = draftWords
    ? buildEstimateOptions(
        check.quote.centralCents,
        wordsToSend(draftWords.words),
        draftWords.trade,
        { rule: depositRule ?? undefined, materialsCents, jobWeeks },
      )
    : null
  const wordsWrong = draftWords ? wordsProblem(draftWords.words) : null
  const range =
    problem?.kind === 'price_changed'
      ? { lowerCents: problem.lowerCents, upperCents: problem.upperCents }
      : options
        ? { lowerCents: options.items[0]!.priceCents, upperCents: options.items[2]!.priceCents }
        : { lowerCents: check.quote.lowerCents, upperCents: check.quote.upperCents }
  const snapshot = buildPublicSnapshot({
    scope: forPublish.scope,
    business: {
      ...identity,
      initials: sender.kind === 'business' ? sender.business.initials : null,
    },
    house,
    range,
    taxLabel: check.taxLabel,
    publishedAt: now,
  })
  const preview = { ...snapshot, business: { ...snapshot.business, logoUrl: logo.data ?? null } }
  const replacing = row.current_version_id !== null
  // House estimates are never charged.
  const cost: SendCost | null = house ? null : summary.data ? sendCost(summary.data, row.id) : null
  const short = problem?.kind === 'balance' || (cost?.kind === 'charge' && !cost.enough)

  function confirm() {
    if (publish.isPending) return
    setProblem(null)
    publish.mutate(
      {
        estimateId: row.id,
        idempotencyKey: idempotencyKey.current,
        confirmedLowerCents: range.lowerCents,
        confirmedUpperCents: range.upperCents,
        channel,
        ...(draftWords
          ? {
              presentation: 'options' as const,
              options: { trade: draftWords.trade, words: wordsToSend(draftWords.words) },
              ...(depositRule ? { deposit: depositRule } : {}),
              jobWeeks,
            }
          : {}),
      },
      {
        onSuccess: (response) => {
          forgetWords(row.id)
          forgetDeposit(row.id)
          forgetWeeks(row.id)
          setPublished(response)
        },
        onError: (error) => {
          if (!(error instanceof FunctionError)) return setProblem({ kind: 'other' })
          if (error.code === 'price_changed') {
            const parsed = PriceChangedSchema.safeParse(error.body)
            // A new tap with the server's figures is a new publish.
            idempotencyKey.current = crypto.randomUUID()
            return setProblem(
              parsed.success ? { kind: 'price_changed', ...parsed.data } : { kind: 'other' },
            )
          }
          if (error.code === 'not_publishable') {
            const parsed = NotPublishableSchema.safeParse(error.body)
            return setProblem({ kind: 'missing', codes: parsed.success ? parsed.data.missing : [] })
          }
          if (error.code === 'insufficient_balance' || error.code === 'payments_not_configured')
            return setProblem({ kind: 'balance' })
          if (error.code === 'offline') return setProblem({ kind: 'offline' })
          if (error.code === 'rate_limited') return setProblem({ kind: 'rate_limited' })
          // Round 16: the deposit rule refused (no materials figure, or an off-step percentage).
          if (error.code === 'bad_request' && draftWords)
            return setProblem({
              kind: 'deposit',
              reason: error.body.reason === 'no_materials' ? 'no_materials' : 'pct',
            })
          setProblem({ kind: 'other' })
        },
      },
    )
  }

  return (
    <AppLayout>
      <div className="flex flex-col gap-1 pt-2">
        <Link
          to={`/estimates/${row.id}/edit`}
          className="inline-flex min-h-12 items-center underline"
        >
          Back to the estimate
        </Link>
        <h1 className="text-section font-medium">Check and send</h1>
        <p className="text-muted-foreground">
          {options
            ? 'This is what your customer will see, with the three options in one row here.'
            : 'This is exactly what your customer will see.'}
        </p>
      </div>

      <div className="border-rule rounded-md border p-4">
        <PublicEstimateView
          estimate={preview}
          headingLevel={2}
          {...(options && draftWords
            ? {
                priceSlot: (
                  <OptionsRow
                    items={options.items}
                    trade={draftWords.trade}
                    taxLabel={check.taxLabel}
                    onChangeWords={() => setWordsOpen(true)}
                  />
                ),
              }
            : {})}
        />
      </div>
      {options && draftWords && (
        <OptionWordsSheet
          open={wordsOpen}
          onClose={() => setWordsOpen(false)}
          items={options.items}
          trade={draftWords.trade}
          words={draftWords.words}
          onChange={(next) => {
            setDraftWords(next)
            keepWords(row.id, next)
          }}
        />
      )}

      <section aria-labelledby="confirm-heading" className="flex flex-col gap-3">
        <h2 id="confirm-heading" className="text-title font-medium">
          {options && problem?.kind !== 'price_changed'
            ? `Send ${optionPricesLine(options.items)}, ${check.taxLabel}?`
            : `Send ${formatEuroRange(range.lowerCents, range.upperCents)}, ${check.taxLabel}?`}
        </h2>
        {options && (
          <>
            <p className="font-medium">
              {sendOptionsCommitment(row.customer_name, depositRule ?? undefined, materialsCents)}
            </p>
            {depositRule && <p>{depositRuleLine(depositRule, materialsCents)}</p>}
            <p>{planRuleLine(jobWeeks)}</p>
            <p className="text-muted-foreground text-sm">
              {sendOptionsWayOut(depositRule ?? undefined)}
            </p>
          </>
        )}
        {wordsWrong && (
          <p role="alert" className="text-destructive">
            {wordsWrong}{' '}
            <button type="button" className="underline" onClick={() => setWordsOpen(true)}>
              Change the words
            </button>
          </p>
        )}
        {replacing && (
          <p className="border-primary rounded-md border p-3">
            This replaces the estimate you sent
            {delivery.data?.version
              ? ` on ${formatDay(dublinDate(new Date(delivery.data.version.created_at)))}`
              : ''}
            . The link you sent before will stop working.
          </p>
        )}
        <p className="text-muted-foreground text-sm">
          It counts as delivered when your customer opens the link and taps View estimate.
        </p>
        <CostLine cost={cost} />
        {problem && <ProblemText problem={problem} channel={row.channel} />}
        {short ? (
          <Link
            to={`/credits?back=${encodeURIComponent(`/estimates/${row.id}/send`)}`}
            className={cn(buttonVariants(), 'h-12 w-full text-base')}
          >
            Add credit
          </Link>
        ) : (
          <Button
            className="h-12 w-full text-base"
            disabled={publish.isPending || wordsWrong !== null || ruleLoading}
            onClick={confirm}
          >
            {publish.isPending
              ? 'Creating the link…'
              : problem?.kind === 'price_changed'
                ? 'Yes, send this price'
                : 'Yes, create the link'}
          </Button>
        )}
      </section>
    </AppLayout>
  )
}

function CostLine({ cost }: { cost: SendCost | null }) {
  if (!cost || cost.kind === 'house') return null
  if (cost.kind === 'free') return <p className="text-sm">This is one of your 3 free estimates.</p>
  if (cost.kind === 'paid_already')
    return <p className="text-sm">Already paid for: sending this revision is free.</p>
  return (
    <p className="text-sm">
      This estimate: {formatMicros(cost.priceMicros)}, charged when your customer opens it.
      Available: {formatMicros(cost.availableMicros)}.
    </p>
  )
}

function ProblemText({ problem, channel }: { problem: Problem; channel: string | null }) {
  switch (problem.kind) {
    case 'price_changed':
      return (
        <p role="alert" className="text-destructive">
          The price worked out on our side is{' '}
          {formatEuroRange(problem.lowerCents, problem.upperCents)}. Check it above and confirm
          again.
        </p>
      )
    case 'missing':
      return (
        <div role="alert" className="text-destructive">
          <p>Something still needs fixing:</p>
          <ul className="pl-5">
            {problem.codes.map((m) => (
              <li key={m.code} className="list-disc">
                {missingText(m, channel)}
              </li>
            ))}
          </ul>
        </div>
      )
    case 'offline':
      return (
        <p role="alert" className="text-destructive">
          Could not reach Q3 Estimates. Check your signal and tap again; it will not send twice.
        </p>
      )
    case 'balance':
      return (
        <p role="alert" className="text-destructive">
          Your available credit does not cover this estimate. Nothing was sent and your estimate is
          saved: add credit, then come back to send it.
        </p>
      )
    case 'rate_limited':
      return (
        <p role="alert" className="text-destructive">
          Too many tries just now. Wait a minute and tap again.
        </p>
      )
    case 'deposit':
      return (
        <p role="alert" className="text-destructive">
          {problem.reason === 'no_materials'
            ? 'The cost of materials needs a materials figure on a detailed price. Go back to the estimate and add it, or choose a percentage.'
            : 'The deposit percentage was not accepted. Go back to the estimate and set it again, in steps of 5.'}
        </p>
      )
    case 'other':
      return (
        <p role="alert" className="text-destructive">
          Something went wrong on our side. Try again in a minute.
        </p>
      )
  }
}

function Share({
  row,
  url,
  expiresAt,
  enquiryRef,
}: {
  row: EstimateRow
  url: string
  expiresAt: string
  enquiryRef: string | null
}) {
  const name = senderName(useSender())
  const [copied, setCopied] = useState(false)
  const [shareFailed, setShareFailed] = useState(false)
  const linkInput = useRef<HTMLInputElement>(null)
  const forPublish = estimateForPublish(row)
  const message = shareMessage({
    customerName: row.customer_name,
    businessName: name,
    jobTitle: forPublish.scope.title,
    url,
  })
  const opened = () =>
    void markShared(row.id).catch(() => markShared(row.id).catch(() => undefined))
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function'

  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
    } catch {
      linkInput.current?.select()
    }
  }

  async function shareSheet() {
    try {
      await navigator.share({ title: `Estimate from ${name}`, text: message })
      opened()
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) setShareFailed(true)
    }
  }

  const primary =
    row.channel === 'whatsapp' ? (
      <a
        href={whatsAppLink(row.customer_phone, message)}
        target="_blank"
        rel="noopener noreferrer"
        onClick={opened}
        className={cn(buttonVariants(), 'h-12 w-full text-base')}
      >
        Send on WhatsApp
      </a>
    ) : row.channel === 'email' ? (
      <a
        href={emailLink(row.customer_email, name, message)}
        onClick={opened}
        className={cn(buttonVariants(), 'h-12 w-full text-base')}
      >
        Write the email
      </a>
    ) : canShare ? (
      <Button className="h-12 w-full text-base" onClick={() => void shareSheet()}>
        Share the link
      </Button>
    ) : (
      <Button
        className="h-12 w-full text-base"
        onClick={() => {
          void copy()
          opened()
        }}
      >
        Copy the link
      </Button>
    )

  return (
    <AppLayout>
      <div className="flex flex-col gap-2 pt-2">
        <h1 className="text-section font-medium">Your link is ready</h1>
        <p>Send it to your customer now.</p>
      </div>
      {primary}
      <div className="flex flex-col gap-1.5">
        <label htmlFor="estimate-link" className="text-base font-medium">
          The link
        </label>
        <div className="flex gap-2">
          <Input
            id="estimate-link"
            ref={linkInput}
            readOnly
            value={url}
            className="h-12 flex-1 text-base"
            onFocus={(event) => event.target.select()}
          />
          <Button variant="outline" className="h-12 px-4" onClick={() => void copy()}>
            {copied ? 'Copied' : 'Copy'}
          </Button>
        </div>
        {shareFailed && (
          <p role="alert" className="text-destructive text-sm">
            Sharing did not open. Copy the link and paste it into a message instead.
          </p>
        )}
      </div>
      <div className="bg-soft flex flex-col gap-2 rounded-md p-4 text-sm">
        <p>
          This link is shown only here. If you lose it, send the estimate again: that makes a new
          link and the old one stops working.
        </p>
        <p>
          It counts as delivered when your customer opens it and taps View estimate. The link works
          until {formatDay(dublinDate(new Date(expiresAt)))}.
        </p>
      </div>
      {enquiryRef && (
        <a
          href={enquiryConsoleUrl(enquiryRef)}
          className="inline-flex min-h-12 items-center underline"
        >
          Back to the enquiry
        </a>
      )}
      <Link
        to="/home"
        className={cn(buttonVariants({ variant: 'outline' }), 'h-12 w-full text-base')}
      >
        Back to home
      </Link>
    </AppLayout>
  )
}
