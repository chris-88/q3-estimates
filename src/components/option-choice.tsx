import { useEffect, useId, useRef, useState } from 'react'
import { FunctionError } from '@/api/functions'
import { sendChoice, type ChooseOutcome, type PublicOption } from '@/api/options'
import { AnsweredBlock } from '@/components/customer-answer'
import { ContactBlock } from '@/components/public-shell'
import { SenderMark, formatDay } from '@/components/public-estimate-view'
import { Button } from '@/components/ui/button'
import { RESPONSE_MESSAGE_MAX, type CustomerResponse, type OptionKey } from '@/lib/estimate'
import {
  agreedBetween,
  chooseHeading,
  CHOOSE_QUOTE_LINE,
  noDepositLine,
  choseLine,
  depositLine,
  optionsExplainer,
  sharedFirstPoint,
} from '@/lib/options'
import { formatEuroWhole } from '@/lib/pricing'
import { nextSteps, type DepositRule } from '@/lib/deposit'
import { KeepCopy } from '@/components/keep-copy'
import { NextStepsList } from '@/components/next-steps'
import { NO_PROGRESS, stepsWithProgress, type JobProgress } from '@/lib/progress'
import type { QuoteKey } from '@/api/quotes'
import { HowYoudPay } from '@/components/plan-view'
import type { PlanLine } from '@/lib/plan'
import { dublinDate } from '@/lib/estimate'
import { quoteDate } from '@/lib/quotes'

/*
 * The customer's three options (round 15; UX review 9, mock 1 to 3). Cheapest first, equal
 * outlined buttons, no badge. The first tap sends nothing: a confirm opens in place of the cards
 * (focus on its heading) naming the option, the price and the deposit; "Send: I choose …" is then
 * the page's one filled button. A quiet no opens today's panel. Free text is plain text.
 */

const COUNT_ANNOUNCE_FROM = 450

type Stage =
  | { kind: 'choose' }
  | { kind: 'confirm'; option: PublicOption }
  | { kind: 'decline' }
  | { kind: 'declined'; response: CustomerResponse; conflict?: boolean }
  | { kind: 'gone' }

function sendProblem(error: unknown): string {
  if (error instanceof FunctionError) {
    if (error.code === 'rate_limited')
      return 'Too many tries from this connection. Wait a few minutes, then try again.'
    if (error.code === 'offline')
      return 'Could not send your choice. Check your connection and try again.'
    if (error.code === 'bad_request' && error.body.reason === 'message_too_long')
      return `Your message is too long: keep it to ${RESPONSE_MESSAGE_MAX} characters.`
    if (error.code === 'not_options')
      return 'This estimate has changed. Reload the page to see it as it is now.'
  }
  return 'Could not send your choice. Try again in a minute.'
}

function MessageBox({
  id,
  label,
  placeholder,
  value,
  onChange,
}: {
  id: string
  label: string
  placeholder: string
  value: string
  onChange: (value: string) => void
}) {
  const length = [...value].length
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      <textarea
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        maxLength={RESPONSE_MESSAGE_MAX}
        rows={3}
        placeholder={placeholder}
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
  )
}

export function OptionChoice({
  token,
  business,
  taxLabel,
  options,
  depositRule = null,
  initial = null,
  onChosen,
  onQuoteSent,
}: {
  token: string
  business: string
  taxLabel: string
  options: PublicOption[]
  /** Round 16: the tradesman's deposit rule (null: an older server, read as 10%). */
  depositRule?: DepositRule | null
  /** A no already given on this link. */
  initial?: CustomerResponse | null
  /** A choice made (now, or first by someone else: `conflict`): the page becomes the quote. */
  onChosen: (outcome: Extract<ChooseOutcome, { kind: 'chose' | 'conflict' }>) => void
  /** A quote was sent by hand first (409 quote_sent). */
  onQuoteSent: () => void
}) {
  const id = useId()
  const [stage, setStage] = useState<Stage>(
    initial ? { kind: 'declined', response: initial } : { kind: 'choose' },
  )
  const [message, setMessage] = useState('')
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const panelHeading = useRef<HTMLHeadingElement>(null)
  const buttons = useRef<Partial<Record<OptionKey | 'declined', HTMLButtonElement | null>>>({})
  const [focusTo, setFocusTo] = useState<'panel' | OptionKey | 'declined' | null>(null)
  const [justDeclined, setJustDeclined] = useState(false)

  useEffect(() => {
    if (focusTo === 'panel') panelHeading.current?.focus()
    else if (focusTo) buttons.current[focusTo]?.focus()
  }, [focusTo, stage])

  if (stage.kind === 'declined')
    return (
      <section aria-labelledby={`${id}-answered`} className="flex flex-col gap-3">
        <h2 id={`${id}-answered`} className="sr-only">
          Your answer
        </h2>
        {stage.conflict && (
          <p className="text-muted-foreground text-sm">This estimate was already answered.</p>
        )}
        <AnsweredBlock response={stage.response} business={business} takeFocus={justDeclined} />
      </section>
    )

  if (stage.kind === 'gone')
    return (
      <output className="block">
        This estimate can no longer be answered. Ring or email {business} if you would like to go
        ahead.
      </output>
    )

  function back(to: OptionKey | 'declined') {
    setProblem(null)
    setMessage('')
    setStage({ kind: 'choose' })
    setFocusTo(to)
  }

  async function send(choice: OptionKey | 'declined') {
    if (sending) return
    setSending(true)
    setProblem(null)
    try {
      const outcome = await sendChoice(token, choice, message.trim() === '' ? null : message)
      if (outcome.kind === 'not_available') setStage({ kind: 'gone' })
      else if (outcome.kind === 'declined') {
        setJustDeclined(true)
        setStage({ kind: 'declined', response: outcome.response })
      } else if (outcome.kind === 'conflict' && outcome.response.answer !== 'chose') {
        setJustDeclined(true)
        setStage({ kind: 'declined', response: outcome.response, conflict: true })
      } else onChosen(outcome)
    } catch (error) {
      if (error instanceof FunctionError && error.code === 'quote_sent') return onQuoteSent()
      setProblem(sendProblem(error))
    } finally {
      setSending(false)
    }
  }

  const shared = sharedFirstPoint(options)
  const problemLine = problem && (
    <p role="alert" className="text-destructive">
      {problem}
    </p>
  )

  if (stage.kind === 'confirm') {
    const { option } = stage
    const deposit = depositLine(depositRule, option.depositCents, business)
    return (
      <section
        aria-labelledby={`${id}-confirm`}
        className="border-action flex flex-col gap-3 rounded-md border-2 p-4"
      >
        <div className="flex flex-col gap-1">
          <h2
            id={`${id}-confirm`}
            ref={panelHeading}
            tabIndex={-1}
            className="text-title font-medium"
          >
            {chooseHeading(option.name, option.priceCents)}
          </h2>
          <p>{taxLabel}</p>
        </div>
        <p>{CHOOSE_QUOTE_LINE}</p>
        {option.plan ? (
          // One clear statement of the deposit: the plan's first line, then who arranges it.
          <>
            <HowYoudPay lines={option.plan} />
            <p>
              {option.plan.some((l) => l.key === 'deposit')
                ? `${business} will be in touch to arrange the deposit and a start date.`
                : noDepositLine(business)}
            </p>
          </>
        ) : deposit ? (
          <p>
            <strong className="font-bold">{deposit.required}</strong> {deposit.arrange}
          </p>
        ) : (
          <p>{noDepositLine(business)}</p>
        )}
        <p>{agreedBetween(business)}</p>
        <MessageBox
          id={`${id}-message`}
          label="Anything to add? (optional)"
          placeholder="For example, a good time to ring."
          value={message}
          onChange={setMessage}
        />
        {problemLine}
        <Button
          className="h-12 w-full text-base"
          disabled={sending}
          onClick={() => void send(option.key)}
        >
          {sending ? 'Sending…' : `Send: I choose ${option.name}`}
        </Button>
        <button
          type="button"
          className="inline-flex min-h-12 items-center justify-center underline"
          disabled={sending}
          onClick={() => back(option.key)}
        >
          Go back
        </button>
      </section>
    )
  }

  if (stage.kind === 'decline')
    return (
      <section
        aria-labelledby={`${id}-confirm`}
        className="border-action flex flex-col gap-3 rounded-md border-2 p-4"
      >
        <h2
          id={`${id}-confirm`}
          ref={panelHeading}
          tabIndex={-1}
          className="text-title font-medium"
        >
          Tell {business} you won't go ahead?
        </h2>
        <p>They'll see your answer. You won't be asked again about this estimate.</p>
        <MessageBox
          id={`${id}-message`}
          label="Want to say why? (optional)"
          placeholder="It helps them, but you don't have to."
          value={message}
          onChange={setMessage}
        />
        {problemLine}
        <Button
          variant="outline"
          className="h-12 w-full text-base"
          disabled={sending}
          onClick={() => void send('declined')}
        >
          {sending ? 'Sending…' : "Send: no, I won't go ahead"}
        </Button>
        <button
          type="button"
          className="inline-flex min-h-12 items-center justify-center underline"
          disabled={sending}
          onClick={() => back('declined')}
        >
          Go back
        </button>
      </section>
    )

  return (
    <section aria-labelledby={`${id}-choose`} className="flex flex-col gap-3">
      <h2 id={`${id}-choose`} className="text-title font-medium">
        Choose an option
      </h2>
      <p>{optionsExplainer(taxLabel)}</p>
      {shared && <p className="font-medium">{shared}</p>}
      <ul className="flex flex-col gap-3">
        {options.map((option) => (
          <li key={option.key}>
            <article
              aria-labelledby={`${id}-${option.key}`}
              className="border-edge flex flex-col gap-2 rounded-md border p-4"
            >
              <div className="flex items-baseline justify-between gap-3">
                <h3 id={`${id}-${option.key}`} className="text-title font-medium">
                  {option.name}
                </h3>
                <p className="text-title font-bold">{formatEuroWhole(option.priceCents)}</p>
              </div>
              <p className="break-words">{option.summary}</p>
              {(shared ? option.points.slice(1) : option.points).length > 0 && (
                <ul className="flex flex-col gap-1 pl-5">
                  {(shared ? option.points.slice(1) : option.points).map((point, index) => (
                    <li key={index} className="list-disc break-words">
                      {point}
                    </li>
                  ))}
                </ul>
              )}
              <Button
                ref={(el) => {
                  buttons.current[option.key] = el
                }}
                variant="outline"
                className="mt-1 h-12 w-full text-base"
                onClick={() => {
                  setProblem(null)
                  setStage({ kind: 'confirm', option })
                  setFocusTo('panel')
                }}
              >
                Choose {option.name}
              </Button>
            </article>
          </li>
        ))}
      </ul>
      <button
        ref={(el) => {
          buttons.current.declined = el
        }}
        type="button"
        className="inline-flex min-h-12 items-center self-start underline"
        onClick={() => {
          setProblem(null)
          setStage({ kind: 'decline' })
          setFocusTo('panel')
        }}
      >
        No, I won't go ahead
      </button>
    </section>
  )
}

/** What the chosen quote shows (from the choice's answer, or read again by the estimate's token). */
export type ChosenView = {
  business: {
    name: string
    logoUrl: string | null
    initials: string | null
    phone: string | null
    email: string | null
  }
  house?: boolean
  jobTitle: string
  quoteNumber: string
  /** YYYY-MM-DD */
  quotedOn: string
  priceCents: number
  taxLabel: string
  validUntil: string
  option: { name: string; summary: string; points: string[] }
  depositCents: number | null
  /** Round 16: null from an older server (read as 10%). */
  depositRule: DepositRule | null
  /** Round 19: the payment plan (null: none, as before). */
  plan?: PlanLine[] | null
  /** Round 21: what the tradesman has marked (absent: nothing, as before). */
  progress?: JobProgress
  answeredAt: string
  message: string | null
  inclusions: string[]
  exclusions: string[]
  exclusionsNoneSpecified: boolean
}

/**
 * After choosing, and whenever the link is opened again (mock 3): the quote at the chosen price,
 * "You chose …", the deposit, the scope and what the option means, as sent. No payment button,
 * no accept or no buttons: the choice was the acceptance.
 */
export function ChosenQuote({
  view,
  conflict = false,
  takeFocus = false,
  quoteKey,
}: {
  view: ChosenView
  conflict?: boolean
  takeFocus?: boolean
  /** Round 20: how "Email me a copy" names this quote (the estimate's token). */
  quoteKey?: QuoteKey
}) {
  const id = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (takeFocus) heading.current?.focus()
  }, [takeFocus])
  const { business, option } = view
  const plan = view.plan ?? null
  const steps = stepsWithProgress(
    nextSteps(business.name, option.name, view.depositRule, view.depositCents, plan),
    business.name,
    plan ? (plan.find((l) => l.key === 'deposit')?.cents ?? view.depositCents) : view.depositCents,
    view.progress ?? NO_PROGRESS,
  )
  // In the extended window (round 17) the good-until date may have passed: say so, never hide it.
  const [today] = useState(() => dublinDate(new Date()))
  const lapsed = view.validUntil < today
  return (
    <article className="quote-print flex flex-col gap-6">
      <SenderMark
        name={business.name}
        logoUrl={business.logoUrl}
        initials={business.initials}
        house={view.house === true}
      />
      <div className="flex flex-col gap-1">
        <h1 ref={heading} tabIndex={-1} className="text-section font-medium">
          <span className="print:hidden">Here is your quote</span>
          <span className="hidden print:inline">Quote</span>
        </h1>
        <p className="text-muted-foreground text-sm">
          Quote {view.quoteNumber} · {formatDay(view.quotedOn)} · {view.jobTitle}
        </p>
        <p className="text-sm">{choseLine(option.name, view.answeredAt)}</p>
      </div>
      <section
        aria-labelledby={`${id}-price`}
        className="border-action flex flex-col gap-1 rounded-md border-2 p-4"
      >
        <h2 id={`${id}-price`} className="text-sm font-normal">
          Quote: {option.name}
        </h2>
        <p className="text-display font-bold">{formatEuroWhole(view.priceCents)}</p>
        <p className="font-medium">{view.taxLabel}</p>
        <p className="text-sm">Good until {quoteDate(view.validUntil)}</p>
        {lapsed && (
          <p className="text-sm">
            That date has passed. Ring {business.name} to check the price still stands.
          </p>
        )}
      </section>
      {conflict && (
        <p className="text-muted-foreground text-sm">This estimate was already answered.</p>
      )}
      <KeepCopy title={`Your quote from ${business.name}`} quoteKey={quoteKey} />
      <section aria-labelledby={`${id}-next`} className="flex flex-col gap-2">
        <h2 id={`${id}-next`} className="text-title font-medium">
          What happens next
        </h2>
        <NextStepsList steps={steps} />
      </section>
      {plan && <HowYoudPay lines={plan} />}
      {view.message && (
        <div className="bg-soft border-action rounded-md border-l-4 p-4">
          <p className="break-words whitespace-pre-line">Your message: “{view.message}”</p>
        </div>
      )}
      <section className="flex flex-col gap-2">
        <h2 className="text-base font-medium">What's included</h2>
        <ul className="flex flex-col gap-1.5 pl-5">
          {view.inclusions.map((line, index) => (
            <li key={index} className="list-disc break-words">
              {line}
            </li>
          ))}
        </ul>
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-base font-medium">Not included</h2>
        {view.exclusions.length > 0 ? (
          <ul className="flex flex-col gap-1.5 pl-5">
            {view.exclusions.map((line, index) => (
              <li key={index} className="list-disc break-words">
                {line}
              </li>
            ))}
          </ul>
        ) : (
          <p>{view.exclusionsNoneSpecified ? 'None specified.' : 'Nothing listed.'}</p>
        )}
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-base font-medium">{option.name} means</h2>
        <p className="break-words">{option.summary}</p>
        {option.points.length > 0 && (
          <ul className="flex flex-col gap-1.5 pl-5">
            {option.points.map((point, index) => (
              <li key={index} className="list-disc break-words">
                {point}
              </li>
            ))}
          </ul>
        )}
      </section>
      <p>Changed your mind? Ring or email {business.name}.</p>
      <ContactBlock business={business} />
    </article>
  )
}
