import { useQuery } from '@tanstack/react-query'
import { useParams } from 'react-router'
import { readPublicQuote, type QuoteKey } from '@/api/quotes'
import { formatDay, SenderMark } from '@/components/public-estimate-view'
import { ContactBlock, Shell, loadProblemText, useNoIndex } from '@/components/public-shell'
import { QuoteAnswer, QuoteAnsweredBlock } from '@/components/quote-answer'
import { LoadingBlock } from '@/components/states'
import { Button } from '@/components/ui/button'
import { TokenSchema, dublinDate, initialsFor, type PublicQuoteResponse } from '@/lib/estimate'
import { KeepCopy } from '@/components/keep-copy'
import { formatEuroWhole } from '@/lib/pricing'
import { deadQuoteLine, quoteDate, quoteFigure } from '@/lib/quotes'

/*
 * The customer's quote (round 14; UX review 8, mock 5 to 7), at `/#/q/<token>` or opened from the
 * estimate's page by the estimate's token. No View gate: the quote is free, so the first read is
 * the view. The price first, in the heavy box; one exact price, not a range; then the scope and
 * the note; then the answers, or the contact line when answers are off.
 */

type Quote = Extract<PublicQuoteResponse, { status: 'quote' }>['quote']

function Lines({ lines }: { lines: string[] }) {
  return (
    <ul className="flex flex-col gap-1.5 pl-5">
      {lines.map((line, index) => (
        <li key={index} className="list-disc">
          {line}
        </li>
      ))}
    </ul>
  )
}

export function QuoteDocument({
  quote,
  preview = false,
  quoteKey,
  children,
}: {
  quote: Quote
  /** Round 20: how "Email me a copy" names this quote. */
  quoteKey?: QuoteKey
  /** Inside the trader's confirm: the title is not the page's heading there. */
  preview?: boolean
  children?: React.ReactNode
}) {
  const { business } = quote
  const sentOn = formatDay(dublinDate(new Date(quote.sentAt)))
  return (
    <article className="quote-print flex flex-col gap-6">
      <SenderMark name={business.name} logoUrl={business.logoUrl} initials={business.initials} />
      {preview ? (
        // Inside the trader's confirm the title is not the page's heading.
        <div className="flex flex-col gap-1">
          <p className="text-muted-foreground text-sm">
            Quote {quote.quoteNumber} · {sentOn}
          </p>
          <h3 className="text-section font-medium">{quote.jobTitle}</h3>
        </div>
      ) : (
        <div className="flex flex-col gap-1">
          <h1 className="text-section font-medium">
            <span className="print:hidden">Here is your quote</span>
            <span className="hidden print:inline">Quote</span>
          </h1>
          <p className="text-muted-foreground text-sm">
            Quote {quote.quoteNumber} · {sentOn} · {quote.jobTitle}
          </p>
        </div>
      )}
      <section
        aria-label="Quote: the price for this work"
        className="border-action flex flex-col gap-1 rounded-md border-2 p-4"
      >
        <p className="text-sm">Quote: the price for this work</p>
        <p className="text-display font-bold">{formatEuroWhole(quote.priceCents)}</p>
        <p className="font-medium">{quote.taxLabel}</p>
        <p className="text-sm">Good until {quoteDate(quote.validUntil)}</p>
      </section>
      {!preview && <KeepCopy title={`Your quote from ${business.name}`} quoteKey={quoteKey} />}
      <p>
        This is one exact price, not a range. It follows the estimate {business.name} sent on{' '}
        {formatDay(quote.estimateDate)}.
      </p>
      <section className="flex flex-col gap-2">
        <h2 className="text-base font-medium">What's included</h2>
        <Lines lines={quote.inclusions} />
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-base font-medium">Not included</h2>
        {quote.exclusions.length > 0 ? (
          <Lines lines={quote.exclusions} />
        ) : (
          <p>{quote.exclusionsNoneSpecified ? 'None specified.' : 'Nothing listed.'}</p>
        )}
      </section>
      {quote.note && (
        <section className="flex flex-col gap-2">
          <h2 className="text-base font-medium">A note from {business.name}</h2>
          {/* Plain text as typed: React escapes it; CSS keeps the line breaks. */}
          <p className="break-words whitespace-pre-line">{quote.note}</p>
        </section>
      )}
      {children}
      <ContactBlock business={business} />
    </article>
  )
}

/** The quote by either token: what both the quote's page and the estimate's "Open the quote" show. */
export function QuoteScreen({ quoteKey }: { quoteKey: QuoteKey }) {
  const read = useQuery({
    queryKey: ['public-quote', quoteKey],
    retry: false,
    gcTime: 0,
    queryFn: () => readPublicQuote(quoteKey),
  })
  if (read.isPending) return <LoadingBlock label="Loading the quote" />
  if (read.isError)
    return (
      <div role="alert" className="flex flex-col gap-3 pt-8">
        <p>{loadProblemText(read.error, 'quote')}</p>
        <Button
          variant="outline"
          className="h-12 self-start px-6"
          onClick={() => void read.refetch()}
        >
          Try again
        </Button>
      </div>
    )
  const data = read.data
  if (data.status === 'not_available') {
    const answered = data.answered
    return (
      <div className="flex flex-col gap-4 pt-4">
        {answered && (
          <SenderMark
            name={answered.business.name}
            logoUrl={null}
            initials={initialsFor(answered.business.name)}
          />
        )}
        <h1 className="text-section font-medium">
          {answered ? 'This quote is no longer available' : 'This quote is not available'}
        </h1>
        {answered ? (
          <>
            <output className="bg-soft border-action block rounded-md border-l-4 p-4 font-medium">
              {deadQuoteLine(answered.answer, answered.business.name, answered.answeredAt)}
            </output>
            <ContactBlock business={answered.business} />
          </>
        ) : (
          <p className="text-muted-foreground">
            The link may be mistyped, out of date or withdrawn. Ask the person who sent it for a new
            link.
          </p>
        )}
      </div>
    )
  }
  if (data.status === 'expired')
    return (
      <div className="flex flex-col gap-4 pt-4">
        <SenderMark
          name={data.business.name}
          logoUrl={data.business.logoUrl}
          initials={data.business.initials}
        />
        <p className="text-muted-foreground text-sm">Quote {data.quoteNumber}</p>
        <h1 className="text-section font-medium">
          This quote was good until {quoteDate(data.validUntil)}
        </h1>
        {data.response ? (
          <QuoteAnsweredBlock response={data.response} business={data.business.name} />
        ) : (
          <p>Ring {data.business.name} for an updated one.</p>
        )}
        <ContactBlock business={data.business} />
      </div>
    )

  const { quote } = data
  const figure = quoteFigure(quote.priceCents, quote.taxLabel)
  return (
    <QuoteDocument quote={quote} quoteKey={quoteKey}>
      {data.answersEnabled || data.response ? (
        <QuoteAnswer
          quoteKey={quoteKey}
          business={quote.business.name}
          figure={figure}
          initial={data.response}
          startDate={data.progress?.startDate ?? null}
        />
      ) : (
        <p className="font-medium">Ring or email {quote.business.name} to accept.</p>
      )}
    </QuoteDocument>
  )
}

export function PublicQuotePage() {
  const { token = '' } = useParams()
  // One page per link, as the estimate's.
  return <PublicQuote key={token} token={token} />
}

function PublicQuote({ token }: { token: string }) {
  useNoIndex()
  const valid = TokenSchema.safeParse(token).success
  return (
    <Shell>
      {valid ? (
        <QuoteScreen quoteKey={{ token }} />
      ) : (
        <div className="flex flex-col gap-2 pt-8">
          <h1 className="text-section font-medium">This quote is not available</h1>
          <p className="text-muted-foreground">
            The link may be mistyped, out of date or withdrawn. Ask the person who sent it for a new
            link.
          </p>
        </div>
      )}
    </Shell>
  )
}
