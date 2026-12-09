import { useEffect, useId, useRef, useState } from 'react'
import { FunctionError } from '@/api/functions'
import { sendQuoteAnswer, type QuoteKey } from '@/api/quotes'
import { Button } from '@/components/ui/button'
import { RESPONSE_MESSAGE_MAX, type CustomerResponse } from '@/lib/estimate'
import { acceptExplainer, quoteAnsweredLine, quoteNextLine } from '@/lib/quotes'
import { DoneMark } from '@/components/next-steps'
import { startDateStep } from '@/lib/progress'

/*
 * The customer's answer to a quote (round 14; UX review 8, mock 6 and 7): "Accept the quote" or
 * "No, I won't go ahead", confirmed in place as the estimate's answers are (focus to the panel's
 * heading, Go back returns it, the counter read out only near the limit, focus to the answer once
 * sent). The message is plain text.
 */

type Answer = 'accepted' | 'declined'
const COUNT_ANNOUNCE_FROM = 450

function sendProblem(error: unknown): string {
  if (error instanceof FunctionError) {
    if (error.code === 'rate_limited')
      return 'Too many tries from this connection. Wait a few minutes, then try again.'
    if (error.code === 'offline')
      return 'Could not send your answer. Check your connection and try again.'
    if (error.code === 'bad_request' && error.body.reason === 'message_too_long')
      return `Your message is too long: keep it to ${RESPONSE_MESSAGE_MAX} characters.`
  }
  return 'Could not send your answer. Try again in a minute.'
}

export function QuoteAnsweredBlock({
  response,
  business,
  takeFocus = false,
  startDate = null,
}: {
  response: CustomerResponse
  business: string
  takeFocus?: boolean
  /** Round 21: the start date the tradesman set on an accepted quote (a hand quote has no deposit). */
  startDate?: string | null
}) {
  const block = useRef<HTMLOutputElement>(null)
  useEffect(() => {
    if (takeFocus) block.current?.focus()
  }, [takeFocus])
  const next = quoteNextLine(response.answer, business)
  return (
    <div className="flex flex-col gap-3">
      <output
        ref={block}
        tabIndex={-1}
        className="bg-soft border-action flex flex-col gap-1 rounded-md border-l-4 p-4"
      >
        <span className="block font-medium">
          {quoteAnsweredLine(response.answer, business, response.answeredAt)}
        </span>
        {response.answer === 'accepted' && startDate ? (
          <span className="block">
            <DoneMark />
            {startDateStep(startDate)}
          </span>
        ) : (
          next && <span className="block">{next}</span>
        )}
        {response.message && (
          // Plain text as typed: React escapes it; CSS keeps the line breaks.
          <span className="block break-words whitespace-pre-line">
            Your message: “{response.message}”
          </span>
        )}
      </output>
      <p>Changed your mind? Ring or email {business}.</p>
    </div>
  )
}

type Stage =
  | { kind: 'choose' }
  | { kind: 'confirm'; answer: Answer }
  | { kind: 'answered'; response: CustomerResponse; conflict?: boolean; sent?: boolean }
  | { kind: 'closed'; text: string }

export function QuoteAnswer({
  quoteKey,
  business,
  figure,
  initial,
  startDate = null,
}: {
  quoteKey: QuoteKey
  business: string
  /** "€9,800, VAT included". */
  figure: string
  initial: CustomerResponse | null
  startDate?: string | null
}) {
  const id = useId()
  const [stage, setStage] = useState<Stage>(
    initial ? { kind: 'answered', response: initial } : { kind: 'choose' },
  )
  const [message, setMessage] = useState('')
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const panelHeading = useRef<HTMLHeadingElement>(null)
  const acceptButton = useRef<HTMLButtonElement>(null)
  const noButton = useRef<HTMLButtonElement>(null)
  const [focusTo, setFocusTo] = useState<'panel' | Answer | null>(null)

  useEffect(() => {
    if (focusTo === 'panel') panelHeading.current?.focus()
    if (focusTo === 'accepted') acceptButton.current?.focus()
    if (focusTo === 'declined') noButton.current?.focus()
  }, [focusTo, stage])

  if (stage.kind === 'answered')
    return (
      <section aria-labelledby={`${id}-answered`} className="flex flex-col gap-3">
        <h2 id={`${id}-answered`} className="sr-only">
          Your answer
        </h2>
        {stage.conflict && (
          <p className="text-muted-foreground text-sm">This quote was already answered.</p>
        )}
        <QuoteAnsweredBlock
          response={stage.response}
          business={business}
          takeFocus={stage.sent === true}
          startDate={startDate}
        />
      </section>
    )

  if (stage.kind === 'closed') return <output className="block">{stage.text}</output>

  if (stage.kind === 'choose')
    return (
      <section aria-labelledby={`${id}-choose`} className="flex flex-col gap-3">
        <h2 id={`${id}-choose`} className="text-title font-medium">
          What would you like to do?
        </h2>
        <p>{acceptExplainer(business, figure)}</p>
        <Button
          ref={acceptButton}
          className="h-12 w-full text-base"
          onClick={() => {
            setProblem(null)
            setStage({ kind: 'confirm', answer: 'accepted' })
            setFocusTo('panel')
          }}
        >
          Accept the quote
        </Button>
        <Button
          ref={noButton}
          variant="outline"
          className="h-12 w-full text-base"
          onClick={() => {
            setProblem(null)
            setStage({ kind: 'confirm', answer: 'declined' })
            setFocusTo('panel')
          }}
        >
          No, I won't go ahead
        </Button>
      </section>
    )

  const accept = stage.answer === 'accepted'
  const length = [...message].length
  async function send() {
    if (sending || stage.kind !== 'confirm') return
    setSending(true)
    setProblem(null)
    try {
      const outcome = await sendQuoteAnswer(
        quoteKey,
        stage.answer,
        message.trim() === '' ? null : message,
      )
      if (outcome.kind === 'answered' || outcome.kind === 'conflict')
        setStage({
          kind: 'answered',
          response: outcome.response,
          conflict: outcome.kind === 'conflict',
          sent: true,
        })
      else
        setStage({
          kind: 'closed',
          text:
            outcome.kind === 'expired'
              ? `This quote is past its good-until date. Ring ${business} for an updated one.`
              : outcome.kind === 'off'
                ? `Ring or email ${business} to accept.`
                : `This quote can no longer be answered. Ring or email ${business}.`,
        })
    } catch (error) {
      setProblem(sendProblem(error))
    } finally {
      setSending(false)
    }
  }

  return (
    <section
      aria-labelledby={`${id}-confirm`}
      className="border-action flex flex-col gap-3 rounded-md border-2 p-4"
    >
      <h2 id={`${id}-confirm`} ref={panelHeading} tabIndex={-1} className="text-title font-medium">
        {accept ? `Accept this quote for ${figure}?` : `Tell ${business} you won't go ahead?`}
      </h2>
      <p>
        {accept
          ? `${business} will be in touch to agree a start date.`
          : "They'll see your answer. You won't be asked again about this quote."}
      </p>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-message`} className="font-medium">
          {accept ? 'Anything to add? (optional)' : 'Want to say why? (optional)'}
        </label>
        <textarea
          id={`${id}-message`}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          maxLength={RESPONSE_MESSAGE_MAX}
          rows={3}
          placeholder={
            accept
              ? "For example, when you'd like the work to start."
              : "It helps them, but you don't have to."
          }
          aria-describedby={`${id}-count`}
          className="border-input min-h-24 rounded-md border bg-transparent px-3 py-2 text-base"
        />
        <p id={`${id}-count`} className="text-muted-foreground text-sm">
          {`${length} of ${RESPONSE_MESSAGE_MAX}`}
        </p>
        <p className="sr-only" aria-live="polite">
          {length >= COUNT_ANNOUNCE_FROM ? `${RESPONSE_MESSAGE_MAX - length} characters left` : ''}
        </p>
      </div>
      {problem && (
        <p role="alert" className="text-destructive">
          {problem}
        </p>
      )}
      <Button
        variant={accept ? 'default' : 'outline'}
        className="h-12 w-full text-base"
        disabled={sending}
        onClick={() => void send()}
      >
        {sending ? 'Sending…' : accept ? 'Send: I accept the quote' : "Send: no, I won't go ahead"}
      </Button>
      <button
        type="button"
        className="inline-flex min-h-12 items-center justify-center underline"
        disabled={sending}
        onClick={() => {
          setProblem(null)
          setStage({ kind: 'choose' })
          setFocusTo(stage.answer)
        }}
      >
        Go back
      </button>
    </section>
  )
}
