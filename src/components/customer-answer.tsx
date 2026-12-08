import { useEffect, useId, useRef, useState } from 'react'
import { FunctionError } from '@/api/functions'
import { sendCustomerAnswer } from '@/api/responses'
import { Button } from '@/components/ui/button'
import { RESPONSE_MESSAGE_MAX, type CustomerResponse } from '@/lib/estimate'
import {
  answerExplainer,
  customerAnsweredLine,
  customerNextLine,
  earlierAnswerLine,
} from '@/lib/responses'

/*
 * The customer's two answers, after the price (round 13; UX review 7, mock 1 to 4). The first tap
 * sends nothing: it opens a confirm panel in place, with an optional message, focus on its
 * heading. One answer per link; afterwards the page shows what was answered and when. The message
 * is plain text everywhere (React escapes it; line breaks are kept by CSS, never markup).
 */

type Answer = 'wants_quote' | 'declined'

/** The counter is announced from here on, not at every keystroke (round 13 grade, defect 4). */
const COUNT_ANNOUNCE_FROM = 450

type Stage =
  | { kind: 'choose' }
  | { kind: 'confirm'; answer: Answer }
  | { kind: 'answered'; response: CustomerResponse; conflict?: boolean; sent?: boolean }
  | { kind: 'gone' }

function sendProblem(error: unknown): string {
  if (error instanceof FunctionError) {
    if (error.code === 'rate_limited')
      return 'Too many tries from this connection. Wait a few minutes, then try again.'
    if (error.code === 'offline')
      return 'Could not send your answer. Check your connection and try again.'
    if (error.code === 'bad_request' && error.body.reason === 'message_too_long')
      return `Your message is too long: keep it to ${RESPONSE_MESSAGE_MAX} characters.`
    // Round 15: the estimate now offers options (a page opened before it was sent again).
    if (error.code === 'options_estimate')
      return 'This estimate now offers options to choose from. Reload the page to see them.'
  }
  return 'Could not send your answer. Try again in a minute.'
}

export function AnsweredBlock({
  response,
  business,
  takeFocus = false,
}: {
  response: CustomerResponse
  business: string
  /** Just sent (or a conflict shown): focus goes to the answer, never lost to the page. */
  takeFocus?: boolean
}) {
  const next = customerNextLine(response.answer, business)
  const block = useRef<HTMLOutputElement>(null)
  useEffect(() => {
    if (takeFocus) block.current?.focus()
  }, [takeFocus])
  return (
    <div className="flex flex-col gap-3">
      <output
        ref={block}
        tabIndex={-1}
        className="bg-soft border-action flex flex-col gap-1 rounded-md border-l-4 p-4"
      >
        <span className="block font-medium">
          {customerAnsweredLine(response.answer, business, response.answeredAt)}
        </span>
        {next && <span className="block">{next}</span>}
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

export function CustomerAnswer({
  token,
  business,
  initial,
  earlier = null,
  onAnswered,
  onQuoteSent,
}: {
  token: string
  business: string
  /** The stored answer when the page loads (null: not answered yet). */
  initial: CustomerResponse | null
  /** A revised link: the earlier version's answer (shown only while this link has none). */
  earlier?: { answer: string; answeredAt: string } | null
  onAnswered?: () => void
  /** The estimate's answers stopped because a quote went out meanwhile (409 quote_sent). */
  onQuoteSent?: () => void
}) {
  const id = useId()
  const [stage, setStage] = useState<Stage>(
    initial ? { kind: 'answered', response: initial } : { kind: 'choose' },
  )
  const [message, setMessage] = useState('')
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const panelHeading = useRef<HTMLHeadingElement>(null)
  const yesButton = useRef<HTMLButtonElement>(null)
  const noButton = useRef<HTMLButtonElement>(null)
  // Where focus goes next: the panel's heading on opening, the button tapped on Go back.
  const [focusTo, setFocusTo] = useState<'panel' | Answer | null>(null)

  useEffect(() => {
    if (focusTo === 'panel') panelHeading.current?.focus()
    if (focusTo === 'wants_quote') yesButton.current?.focus()
    if (focusTo === 'declined') noButton.current?.focus()
  }, [focusTo, stage])

  if (stage.kind === 'answered')
    return (
      <section aria-labelledby={`${id}-answered`} className="flex flex-col gap-3">
        <h2 id={`${id}-answered`} className="sr-only">
          Your answer
        </h2>
        {stage.conflict && (
          <p className="text-muted-foreground text-sm">This estimate was already answered.</p>
        )}
        <AnsweredBlock
          response={stage.response}
          business={business}
          takeFocus={stage.sent === true}
        />
      </section>
    )

  if (stage.kind === 'gone')
    return (
      <output className="block">
        This estimate can no longer be answered. Ring or email {business} if you would like to go
        ahead.
      </output>
    )

  if (stage.kind === 'choose')
    return (
      <section aria-labelledby={`${id}-choose`} className="flex flex-col gap-3">
        <h2 id={`${id}-choose`} className="text-title font-medium">
          What would you like to do?
        </h2>
        {earlier && (
          <p className="text-muted-foreground">
            {earlierAnswerLine(earlier.answer, earlier.answeredAt)}
          </p>
        )}
        <p>{answerExplainer()}</p>
        <Button
          ref={yesButton}
          className="h-12 w-full text-base"
          onClick={() => {
            setProblem(null)
            setStage({ kind: 'confirm', answer: 'wants_quote' })
            setFocusTo('panel')
          }}
        >
          Yes, I'd like a quote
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

  const yes = stage.answer === 'wants_quote'
  const length = [...message].length
  async function send() {
    if (sending) return
    setSending(true)
    setProblem(null)
    try {
      const outcome = await sendCustomerAnswer(
        token,
        stage.kind === 'confirm' ? stage.answer : 'wants_quote',
        message.trim() === '' ? null : message,
      )
      if (outcome.kind === 'not_available') setStage({ kind: 'gone' })
      else
        setStage({
          kind: 'answered',
          response: outcome.response,
          conflict: outcome.kind === 'conflict',
          sent: true,
        })
      onAnswered?.()
    } catch (error) {
      if (error instanceof FunctionError && error.code === 'quote_sent' && onQuoteSent) {
        onQuoteSent()
        return
      }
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
        {yes ? `Ask ${business} for a quote?` : `Tell ${business} you won't go ahead?`}
      </h2>
      <p>
        {yes
          ? `${business} will be in touch to confirm the details and send you one exact price.`
          : "They'll see your answer. You won't be asked again about this estimate."}
      </p>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-message`} className="font-medium">
          {yes ? 'Anything to add? (optional)' : 'Want to say why? (optional)'}
        </label>
        <textarea
          id={`${id}-message`}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          maxLength={RESPONSE_MESSAGE_MAX}
          rows={3}
          placeholder={
            yes ? 'For example, a good time to ring.' : "It helps them, but you don't have to."
          }
          aria-describedby={`${id}-count`}
          className="border-input min-h-24 rounded-md border bg-transparent px-3 py-2 text-base"
        />
        {/* Tied to the box by aria-describedby; read aloud only near the limit. */}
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
        variant={yes ? 'default' : 'outline'}
        className="h-12 w-full text-base"
        disabled={sending}
        onClick={() => void send()}
      >
        {sending ? 'Sending…' : yes ? "Send: yes, I'd like a quote" : "Send: no, I won't go ahead"}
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
