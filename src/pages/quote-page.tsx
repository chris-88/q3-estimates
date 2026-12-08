import { useId, useRef, useState } from 'react'
import { Link, Navigate, useParams } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { useEstimate } from '@/api/estimates'
import { useMarkResponsesSeen } from '@/api/responses'
import { FunctionError } from '@/api/functions'
import {
  publishQuote,
  quoteSummariesKey,
  useQuoteSummaries,
  useSentEstimate,
  type SentEstimate,
} from '@/api/quotes'
import { QuoteDocument } from '@/pages/public-quote-page'
import { AppLayout } from '@/components/layout'
import { ScopeList } from '@/components/scope-list'
import { ErrorBlock, LoadingBlock } from '@/components/states'
import { Button, buttonVariants } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { eurosToCents } from '@/lib/business'
import {
  QUOTE_MAX_CENTS,
  QUOTE_NOTE_MAX,
  effectiveTax,
  initialsFor,
  newItemId,
  readScope,
  type QuotePublishResponse,
  type ScopeItem,
} from '@/lib/estimate'
import { estimateForPublish, type EstimateRow } from '@/lib/estimate-row'
import { formatEuroRange } from '@/lib/pricing'
import {
  addDays,
  outsideRangeLine,
  confirmCommitment,
  defaultValidUntil,
  dublinToday,
  outsideRangeNote,
  quoteDate,
  quoteFigure,
  quotePriceLabel,
  validUntilProblem,
} from '@/lib/quotes'
import { firstName } from '@/lib/responses'
import { senderIdentity, senderName } from '@/lib/sender'
import { emailLink, shareMessage, whatsAppLink } from '@/lib/share'
import { cn } from '@/lib/utils'
import { useSender } from '@/session'

/*
 * The tradesman's quote (round 14; UX review 8, mock 2 and 3), at /#/estimates/:id/quote. One
 * typed price, never prefilled, labelled by the estimate's tax mode (no VAT arithmetic); the
 * estimate's range as a reference line and an amber note outside it; "Good until" as a date; the
 * scope from the estimate as sent, editable here; an optional note; then a confirm that states his
 * side, and the share step. Free: never an Add credit swap. Typed input survives a failed send.
 */

export function QuotePage() {
  const { id = '' } = useParams()
  const sender = useSender()
  const estimate = useEstimate(id)
  const sent = useSentEstimate(estimate.data?.current_version_id ?? null)

  // Q3's own estimates are quoted in the staff console.
  if (sender.kind === 'house') return <Navigate to={`/estimates/${id}`} replace />
  if (estimate.isPending || (estimate.data?.current_version_id && sent.isPending))
    return (
      <AppLayout>
        <LoadingBlock label="Loading the estimate" />
      </AppLayout>
    )
  if (estimate.isError || sent.isError)
    return (
      <AppLayout>
        <ErrorBlock
          message="Could not load the estimate. Check your signal and try again."
          onRetry={() => void (estimate.isError ? estimate.refetch() : sent.refetch())}
        />
      </AppLayout>
    )
  const row = estimate.data
  if (row === null) return <Navigate to="/home" replace />
  if (!row.current_version_id || !sent.data)
    return <Navigate to={`/estimates/${row.id}/edit`} replace />
  return <Compose key={row.current_version_id} row={row} sent={sent.data} />
}

const asItems = (lines: string[]): ScopeItem[] =>
  lines.map((text) => ({ id: newItemId(), text, confirmed: true, source: 'trader' as const }))
const texts = (items: ScopeItem[]) =>
  items.filter((i) => i.confirmed && i.text.trim()).map((i) => i.text.trim())

function publishProblem(error: unknown): string {
  if (error instanceof FunctionError) {
    if (error.code === 'version_changed')
      return 'Your estimate was revised since you opened this. Check the quote against it and send again.'
    if (error.code === 'not_for_house')
      return "Q3 Interiors' own quotes are sent from the staff console."
    if (error.code === 'not_sent') return 'Send the estimate first, then the quote.'
    if (error.code === 'rate_limited')
      return 'Too many sends just now. Wait a minute and try again.'
    if (error.code === 'offline')
      return 'Could not send the quote. Check your signal and try again. Nothing you typed is lost.'
    if (error.code === 'bad_request' && error.body.reason === 'valid_until')
      return 'Pick a good-until date after today and within a year.'
    if (error.code === 'bad_request' && error.body.reason === 'note_too_long')
      return `Keep the note to ${QUOTE_NOTE_MAX} characters.`
  }
  return 'Could not send the quote. Try again in a minute. Nothing you typed is lost.'
}

function Compose({ row, sent }: { row: EstimateRow; sent: SentEstimate }) {
  const id = useId()
  const sender = useSender()
  const queryClient = useQueryClient()
  const markEstimateAnswersSeen = useMarkResponsesSeen()
  const identity = senderIdentity(sender)
  const tax = effectiveTax(estimateForPublish(row), identity)
  const title = readScope(row.draft).title ?? 'the job'
  const today = dublinToday()

  const [price, setPrice] = useState('')
  const [validUntil, setValidUntil] = useState(defaultValidUntil(today))
  const [inclusions, setInclusions] = useState(() => asItems(sent.inclusions))
  const [exclusions, setExclusions] = useState(() => asItems(sent.exclusions))
  const [noneSpecified, setNoneSpecified] = useState(sent.exclusionsNoneSpecified)
  const [editingScope, setEditingScope] = useState(false)
  const [note, setNote] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [confirming, setConfirming] = useState(false)
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [published, setPublished] = useState<QuotePublishResponse | null>(null)
  const idempotencyKey = useRef(crypto.randomUUID())
  const priceInput = useRef<HTMLInputElement>(null)
  const confirmHeading = useRef<HTMLHeadingElement>(null)

  const cents = price.trim() === '' ? null : eurosToCents(price)
  const priceOk = cents !== null && cents > 0 && cents <= QUOTE_MAX_CENTS
  const outside = priceOk ? outsideRangeNote(cents, sent.lowerCents, sent.upperCents) : null
  const outsideLine = priceOk ? outsideRangeLine(cents, sent.lowerCents, sent.upperCents) : null
  const [previewing, setPreviewing] = useState(false)
  const summaries = useQuoteSummaries()
  const existingNumber =
    (summaries.data ?? []).find((q) => q.estimate_id === row.id)?.quote_number ?? null
  const figure = priceOk ? quoteFigure(cents, sent.taxLabel) : null
  const included = texts(inclusions)
  const excluded = texts(exclusions)
  const noteLength = [...note].length
  const customer = firstName(row.customer_name)

  if (published) return <QuoteShare row={row} result={published} />

  function check() {
    const found: Record<string, string> = {}
    if (!priceOk) found.price = 'Type your price in euro, like 9800.'
    const dateProblem = validUntilProblem(validUntil, today)
    if (dateProblem) found.validUntil = dateProblem
    if (included.length === 0) found.scope = "Keep at least one line under What's included."
    if (noteLength > QUOTE_NOTE_MAX) found.note = `Keep the note to ${QUOTE_NOTE_MAX} characters.`
    setErrors(found)
    if (found.price) priceInput.current?.focus()
    if (Object.keys(found).length > 0) return
    setProblem(null)
    setConfirming(true)
    requestAnimationFrame(() => confirmHeading.current?.focus())
  }

  async function send() {
    if (sending || cents === null || !row.current_version_id) return
    setSending(true)
    setProblem(null)
    try {
      const result = await publishQuote({
        estimateId: row.id,
        estimateVersionId: row.current_version_id,
        idempotencyKey: idempotencyKey.current,
        priceCents: cents,
        validUntil,
        scope: {
          inclusions: included,
          exclusions: excluded,
          exclusionsNoneSpecified: excluded.length === 0 && noneSpecified,
        },
        note: note.trim() === '' ? null : note,
        channel: row.channel === 'whatsapp' || row.channel === 'email' ? row.channel : 'share',
      })
      void queryClient.invalidateQueries({ queryKey: quoteSummariesKey })
      // Sending the quote is acting on the estimate's answer: its Home card is done with.
      markEstimateAnswersSeen.mutate(row.id)
      setPublished(result)
    } catch (error) {
      setProblem(publishProblem(error))
      if (error instanceof FunctionError && error.code === 'version_changed') {
        // The estimate moved on: read it again; the typed price and note stay as they are.
        idempotencyKey.current = crypto.randomUUID()
        void queryClient.invalidateQueries({ queryKey: ['estimate', row.id] })
      }
    } finally {
      setSending(false)
    }
  }

  return (
    <AppLayout>
      <div className="flex flex-col gap-1 pt-2">
        <Link to={`/estimates/${row.id}`} className="inline-flex min-h-12 items-center underline">
          Back
        </Link>
        <h1 className="text-section font-medium">Quote for {title}</h1>
        <p className="text-muted-foreground">
          A quote is one exact price for the work. Your customer can accept it.
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-price`} className="font-medium">
          {quotePriceLabel(tax.mode)}
        </label>
        <Input
          ref={priceInput}
          id={`${id}-price`}
          inputMode="decimal"
          value={price}
          onChange={(e) => setPrice(e.target.value)}
          aria-invalid={errors.price ? true : undefined}
          aria-describedby={[outside ? `${id}-outside` : '', `${id}-range`]
            .filter(Boolean)
            .join(' ')}
          className="h-12 w-44 text-base"
        />
        {outside && (
          // A note, not an error: directly under the price so it shows with the keyboard up.
          <p
            id={`${id}-outside`}
            className="rounded-md border-l-4 border-amber-600 bg-amber-50 p-3 text-sm"
          >
            {outside}
          </p>
        )}
        <p id={`${id}-range`} className="text-muted-foreground text-sm">
          Your estimate was {formatEuroRange(sent.lowerCents, sent.upperCents)}.
        </p>
        {errors.price && (
          <p role="alert" className="text-destructive text-sm">
            {errors.price}
          </p>
        )}
      </div>

      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2">
        <dt className="text-muted-foreground">Your customer sees</dt>
        <dd className="text-right font-medium">{figure ?? '—'}</dd>
      </dl>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-until`} className="font-medium">
          Good until
        </label>
        <Input
          id={`${id}-until`}
          type="date"
          min={addDays(today, 1)}
          value={validUntil}
          onChange={(e) => setValidUntil(e.target.value)}
          aria-invalid={errors.validUntil ? true : undefined}
          className="h-12 w-48 text-base"
        />
        {!errors.validUntil && validUntil && (
          <p className="text-muted-foreground text-sm">{quoteDate(validUntil)}</p>
        )}
        {errors.validUntil && (
          <p role="alert" className="text-destructive text-sm">
            {errors.validUntil}
          </p>
        )}
      </div>

      <section aria-labelledby={`${id}-scope`} className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between gap-3">
          <h2 id={`${id}-scope`} className="font-medium">
            What's included{' '}
            <span className="text-muted-foreground text-sm font-normal">
              · {included.length} from your estimate
            </span>
          </h2>
          <button
            type="button"
            className="inline-flex min-h-12 items-center underline"
            aria-expanded={editingScope}
            onClick={() => setEditingScope(!editingScope)}
          >
            {editingScope ? 'Done' : 'Change'}
          </button>
        </div>
        {editingScope ? (
          <div className="flex flex-col gap-4">
            <ScopeList
              title="What's included"
              hideTitle
              removeOnly
              items={inclusions}
              addLabel="Add a line, like Strip out the old suite"
              onChange={setInclusions}
            />
            <ScopeList
              title="Not included"
              removeOnly
              items={exclusions}
              addLabel="Add a line, like Supply of tiles"
              onChange={setExclusions}
            >
              {excluded.length === 0 && (
                <label className="flex min-h-12 cursor-pointer items-center gap-3">
                  <input
                    type="checkbox"
                    className="size-5"
                    checked={noneSpecified}
                    onChange={(e) => setNoneSpecified(e.target.checked)}
                  />
                  <span>None specified</span>
                </label>
              )}
            </ScopeList>
          </div>
        ) : (
          <ul className="flex flex-col gap-1 pl-5">
            {included.map((line, index) => (
              <li key={index} className="list-disc">
                {line}
              </li>
            ))}
          </ul>
        )}
        {errors.scope && (
          <p role="alert" className="text-destructive text-sm">
            {errors.scope}
          </p>
        )}
      </section>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-note`} className="font-medium">
          Note for your customer (optional)
        </label>
        <textarea
          id={`${id}-note`}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={QUOTE_NOTE_MAX}
          rows={3}
          placeholder="For example, what changed since the estimate."
          aria-describedby={`${id}-note-count`}
          className="border-input min-h-24 rounded-md border bg-transparent px-3 py-2 text-base"
        />
        <p id={`${id}-note-count`} className="text-muted-foreground text-sm">
          {`${noteLength} of ${QUOTE_NOTE_MAX}`}
        </p>
        {errors.note && (
          <p role="alert" className="text-destructive text-sm">
            {errors.note}
          </p>
        )}
      </div>

      {!confirming ? (
        <Button className="h-12 w-full text-base" onClick={check}>
          Check and send
        </Button>
      ) : (
        <section
          aria-labelledby={`${id}-confirm`}
          className="border-action flex flex-col gap-3 rounded-md border-2 p-4"
        >
          <h2
            id={`${id}-confirm`}
            ref={confirmHeading}
            tabIndex={-1}
            className="text-title font-medium"
          >
            {customer ? `Send this quote to ${customer}?` : 'Send this quote?'}
          </h2>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            <dt className="text-muted-foreground">Price</dt>
            <dd className="text-right font-medium">{figure}</dd>
            <dt className="text-muted-foreground">Good until</dt>
            <dd className="text-right">{quoteDate(validUntil)}</dd>
            <dt className="text-muted-foreground">Included</dt>
            <dd className="text-right">
              {included.length} {included.length === 1 ? 'item' : 'items'} · Not included:{' '}
              {excluded.length}
            </dd>
          </dl>
          {outsideLine && <p className="font-medium">{outsideLine}</p>}
          <p>{confirmCommitment(row.customer_name)}</p>
          <button
            type="button"
            className={cn(buttonVariants({ variant: 'outline' }), 'h-12 w-full text-base')}
            aria-expanded={previewing}
            onClick={() => setPreviewing(!previewing)}
          >
            {previewing ? 'Hide the preview' : `Preview what ${customer ?? 'your customer'} sees`}
          </button>
          {previewing && cents !== null && (
            <div className="border-rule rounded-md border p-3">
              <QuoteDocument
                preview
                quote={{
                  schemaVersion: 1,
                  business: {
                    name: identity.name ?? '',
                    logoUrl: null,
                    initials: initialsFor(identity.name ?? ''),
                    phone: identity.phone,
                    email: identity.email,
                  },
                  jobTitle: title,
                  priceCents: cents,
                  taxLabel: sent.taxLabel ?? '',
                  inclusions: included,
                  exclusions: excluded,
                  exclusionsNoneSpecified: excluded.length === 0 && noneSpecified,
                  note: note.trim() === '' ? null : note,
                  validUntil,
                  quotedOn: today,
                  estimateDate: sent.sentOn,
                  quoteNumber: existingNumber ?? 'Q-…',
                  versionNumber: 1,
                  sentAt: `${today}T12:00:00.000Z`,
                }}
              />
            </div>
          )}
          {problem && (
            <p role="alert" className="text-destructive">
              {problem}
            </p>
          )}
          <Button className="h-12 w-full text-base" disabled={sending} onClick={() => void send()}>
            {sending ? 'Creating the link…' : 'Yes, create the quote link'}
          </Button>
          <button
            type="button"
            className="inline-flex min-h-12 items-center justify-center underline"
            disabled={sending}
            onClick={() => setConfirming(false)}
          >
            Not yet
          </button>
        </section>
      )}
      <p className="text-muted-foreground text-sm">Quotes are free to send.</p>
    </AppLayout>
  )
}

function QuoteShare({ row, result }: { row: EstimateRow; result: QuotePublishResponse }) {
  const name = senderName(useSender())
  const [copied, setCopied] = useState(false)
  const [shareFailed, setShareFailed] = useState(false)
  const linkInput = useRef<HTMLInputElement>(null)
  // No price anywhere in the message: the brief's line.
  const message = shareMessage({
    customerName: row.customer_name,
    businessName: name,
    jobTitle: readScope(row.draft).title,
    url: result.url,
    kind: 'quote',
  })
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function'

  async function copy() {
    try {
      await navigator.clipboard.writeText(result.url)
      setCopied(true)
    } catch {
      linkInput.current?.select()
    }
  }

  return (
    <AppLayout>
      <div className="flex flex-col gap-2 pt-2">
        <h1 className="text-section font-medium">Your quote link is ready</h1>
        <p>
          Quote {result.quoteNumber}
          {result.versionNumber > 1 ? `, version ${result.versionNumber}` : ''}, good until{' '}
          {quoteDate(result.validUntil)}. Send it to your customer now.
        </p>
      </div>
      {row.channel === 'whatsapp' ? (
        <a
          href={whatsAppLink(row.customer_phone, message)}
          target="_blank"
          rel="noopener noreferrer"
          className={cn(buttonVariants(), 'h-12 w-full text-base')}
        >
          Send on WhatsApp
        </a>
      ) : row.channel === 'email' ? (
        <a
          href={emailLink(row.customer_email, name, message, 'quote')}
          className={cn(buttonVariants(), 'h-12 w-full text-base')}
        >
          Write the email
        </a>
      ) : canShare ? (
        <Button
          className="h-12 w-full text-base"
          onClick={() =>
            void navigator
              .share({ title: `Quote from ${name}`, text: message })
              .catch((error: unknown) => {
                if (!(error instanceof DOMException && error.name === 'AbortError'))
                  setShareFailed(true)
              })
          }
        >
          Share the link
        </Button>
      ) : (
        <Button className="h-12 w-full text-base" onClick={() => void copy()}>
          Copy the link
        </Button>
      )}
      <div className="flex flex-col gap-1.5">
        <label htmlFor="quote-link" className="text-base font-medium">
          The link
        </label>
        <div className="flex gap-2">
          <Input
            id="quote-link"
            ref={linkInput}
            readOnly
            value={result.url}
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
      <p className="bg-soft rounded-md p-4 text-sm">
        This link is shown only here. If you lose it, send the quote again: that makes a new link,
        keeps the number, and the old link stops working.
      </p>
      <Link
        to={`/estimates/${row.id}`}
        className={cn(buttonVariants({ variant: 'outline' }), 'h-12 w-full text-base')}
      >
        Back to the job
      </Link>
    </AppLayout>
  )
}
