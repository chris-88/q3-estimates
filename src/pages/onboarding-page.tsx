import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from 'react'
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { z } from 'zod'
import { useBusiness, useBusinessPatch, type BusinessPatch } from '@/api/business'
import { useHouseStatus } from '@/api/house'
import { profileKey, savePicks, saveTrades, useTraderProfile, type ProfileRow } from '@/api/profile'
import {
  CountyPicks,
  TradePicks,
  checkPicks,
  emptyPicks,
  picksToWrite,
  type PicksValue,
} from '@/components/profile-picks'
import { ErrorBlock, LoadingBlock } from '@/components/states'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  centsToEuros,
  eurosToCents,
  initialsFrom,
  parsePercent,
  type BusinessRow,
} from '@/lib/business'
import {
  PERCENT_CHOICES,
  canOpen,
  firstUnanswered,
  fixedDone,
  isStep,
  nextStep,
  previousStep,
  priceModeOf,
  progressOf,
  type Known,
  type PriceMode,
  type Step,
} from '@/lib/onboarding'
import { DEFAULT_VAT_RATE_PCT, formatEuro, formatEuroRange, taxLabel } from '@/lib/pricing'
import { labelFor } from '@/lib/profile'
import { cn } from '@/lib/utils'
import { DEFAULT_DAYS_A_MONTH, exampleRange, yearFigures } from '@/lib/worked-figures'
import { businessErrorText, useUser } from '@/session'

/*
 * Onboarding for a new trader, one question per screen (vault `q3-ux-review-6-estimates-tool`,
 * section 3). Each step has its own address (/#/setup/<step>), saves on Next, and the next one
 * slides in (200 ms, none under reduced motion). Where to resume is worked out from what was
 * saved (`src/lib/onboarding.ts`). Existing accounts were backfilled as done and house members
 * never come here.
 */

const SAVE_FAILED = 'Could not save that. Check your signal and try again.'
const now = () => new Date().toISOString()

/** Whole euro: "€3,600". */
const euro = (cents: number) => formatEuro(Math.round(cents / 100) * 100).replace(/\.00$/, '')

function picksFrom(profile: ProfileRow | null | undefined): PicksValue {
  if (!profile) return emptyPicks()
  const other = (profile as { trade_other?: unknown }).trade_other
  return {
    trades: [...(profile.trades ?? [])],
    tradeOther: typeof other === 'string' ? other : '',
    counties: [...(profile.counties ?? [])],
  }
}

function knownFrom(business: BusinessRow | null, picks: PicksValue): Known {
  return { business, trades: picks.trades, counties: picks.counties }
}

/** /#/setup: sends a trader to the first question without an answer. */
export function OnboardingIndex() {
  const user = useUser()
  const house = useHouseStatus(user.id)
  const business = useBusiness(user.id)
  const profile = useTraderProfile(user.id)
  if (house.data?.status === 'house') return <Navigate to="/home" replace />
  if (business.isError || profile.isError)
    return (
      <Frame>
        <ErrorBlock
          message={
            business.isError
              ? businessErrorText(business.error)
              : 'Could not load your answers. Check your signal and try again.'
          }
          onRetry={() => void (business.isError ? business.refetch() : profile.refetch())}
        />
      </Frame>
    )
  if (business.isPending || profile.isPending)
    return (
      <Frame>
        <LoadingBlock label="Loading your answers" />
      </Frame>
    )
  // Finished (or a server from before onboarding): nothing to ask.
  if (business.data !== null && business.data.setup_done_at !== null)
    return <Navigate to="/home" replace />
  const known = knownFrom(business.data, picksFrom(profile.data))
  const step = firstUnanswered(known)
  return (
    <Navigate
      to={`/setup/${step}`}
      replace
      state={business.data !== null ? { welcomeBack: fixedDone(known) } : undefined}
    />
  )
}

/** /#/setup/:step */
export function OnboardingPage() {
  const user = useUser()
  const { step: param } = useParams()
  const location = useLocation()
  const house = useHouseStatus(user.id)
  const business = useBusiness(user.id)
  const profile = useTraderProfile(user.id)
  // The picks as answered on this visit; until touched, what was saved.
  const [picks, setPicks] = useState<PicksValue | null>(null)

  if (!isStep(param)) return <Navigate to="/setup" replace />
  if (house.data?.status === 'house') return <Navigate to="/home" replace />
  if (business.isError || profile.isError)
    return (
      <Frame>
        <ErrorBlock
          message={
            business.isError
              ? businessErrorText(business.error)
              : 'Could not load your answers. Check your signal and try again.'
          }
          onRetry={() => void (business.isError ? business.refetch() : profile.refetch())}
        />
      </Frame>
    )
  if (business.isPending || profile.isPending)
    return (
      <Frame>
        <LoadingBlock label="Loading your answers" />
      </Frame>
    )

  const currentPicks = picks ?? picksFrom(profile.data)
  const known = knownFrom(business.data, currentPicks)
  if (!canOpen(param, known)) return <Navigate to="/setup" replace />

  const welcomeBack = (location.state as { welcomeBack?: unknown } | null)?.welcomeBack
  const step: Step = param
  const progress = progressOf(step)
  // Done is an end, not a question: no Back there (each answer has its own Change link).
  const back = step === 'done' ? null : previousStep(step, priceModeOf(known))

  return (
    <Frame>
      <div className="flex min-h-12 items-center justify-between gap-4">
        {back ? (
          <Link to={`/setup/${back}`} className="inline-flex min-h-12 items-center underline">
            Back
          </Link>
        ) : (
          <img src="/brand/q3-mark-black.svg" alt="Q3 Interiors" className="h-8 w-auto" />
        )}
        {progress && <p className="text-muted-foreground text-sm">{progress.caption}</p>}
      </div>
      {progress && (
        <div className="grid grid-cols-6 gap-1.5" aria-hidden="true" data-testid="progress">
          {Array.from({ length: 6 }, (_, i) => (
            <span
              key={i}
              className={cn('h-1 rounded-full', i < progress.filled ? 'bg-action' : 'bg-rule')}
            />
          ))}
        </div>
      )}
      {typeof welcomeBack === 'number' && (
        <output className="bg-soft block rounded-md p-3">
          {`Welcome back. ${welcomeBack} of 6 done.`}
        </output>
      )}
      <StepBody
        key={step}
        step={step}
        userId={user.id}
        email={user.email ?? null}
        business={business.data}
        picks={currentPicks}
        setPicks={setPicks}
      />
    </Frame>
  )
}

function Frame({ children }: { children: ReactNode }) {
  return (
    // The slide starts 24px to the right; clipped so it never makes the page scroll sideways.
    <div className="flex min-h-dvh flex-col overflow-x-clip">
      <main className="max-w-form mx-auto flex w-full flex-1 flex-col gap-4 px-4 pt-3">
        {children}
      </main>
    </div>
  )
}

type StepProps = {
  step: Step
  userId: string
  email: string | null
  business: BusinessRow | null
  picks: PicksValue
  setPicks: (value: PicksValue) => void
}

/** How far the on-screen keyboard covers the page, so Next can sit just above it. */
function subscribeViewport(onChange: () => void) {
  const vv = window.visualViewport
  vv?.addEventListener('resize', onChange)
  vv?.addEventListener('scroll', onChange)
  return () => {
    vv?.removeEventListener('resize', onChange)
    vv?.removeEventListener('scroll', onChange)
  }
}
function keyboardInset(): number {
  const vv = window.visualViewport
  return vv ? Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)) : 0
}

function useFocusOnMount(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    ref.current?.focus({ preventScroll: true })
  }, [ref])
}

/** The question as the page heading. Focused on choice steps. */
function Question({
  children,
  headingRef,
}: {
  children: ReactNode
  headingRef?: RefObject<HTMLHeadingElement | null>
}) {
  return (
    <h1 ref={headingRef} tabIndex={-1} className="text-section font-medium">
      {children}
    </h1>
  )
}

/** A step's form: Enter is Next; Next sits at the bottom, above the keyboard when it is up. */
function StepForm({
  ready,
  busy,
  failed,
  onNext,
  nextLabel,
  children,
}: {
  ready: boolean
  busy: boolean
  failed: boolean
  onNext: () => void
  nextLabel?: string
  children: ReactNode
}) {
  const inset = useSyncExternalStore(subscribeViewport, keyboardInset, () => 0)
  // Opened from Done's Change link, the question goes back to Done: "Save", not "Next".
  const [searchParams] = useSearchParams()
  const label = nextLabel ?? (searchParams.get('change') ? 'Save' : 'Next')
  return (
    <form
      noValidate
      className="flex flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault()
        if (!busy) onNext()
      }}
    >
      {/* Only this part moves: a transform above the fixed bar would carry the bar with it. */}
      <div className="onboarding-step flex flex-col gap-4" data-testid="step">
        {children}
        {failed && (
          <p role="alert" className="text-destructive">
            {SAVE_FAILED}
          </p>
        )}
      </div>
      <div className="h-28 shrink-0" aria-hidden="true" />
      <div className="bg-background fixed inset-x-0 z-10 px-4 py-3" style={{ bottom: inset }}>
        <div className="max-w-form mx-auto">
          <Button
            type="submit"
            className={cn(
              'h-12 w-full text-base',
              !ready && 'bg-muted text-muted-foreground hover:bg-muted',
            )}
          >
            {busy ? 'Saving…' : label}
          </Button>
        </div>
      </div>
    </form>
  )
}

/** Saving and moving on, shared by every step. */
function useStepSave({ step, userId, business, picks }: StepProps) {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const patch = useBusinessPatch(userId)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  /** Saves (when there is something to save), then opens the next question. */
  async function save(change: BusinessPatch | null, mode?: PriceMode) {
    setBusy(true)
    setFailed(false)
    try {
      let row = business
      if (change) row = await patch.mutateAsync({ patch: change, create: business === null })
      const known = knownFrom(row, picks)
      const next = searchParams.get('change')
        ? firstUnanswered(known)
        : nextStep(step, mode ?? priceModeOf(known))
      void navigate(`/setup/${next}`)
    } catch {
      setFailed(true)
      setBusy(false)
    }
  }
  return { save, busy, failed, setFailed, setBusy }
}

/** Stamps the end of onboarding with the answer that completes it, once. */
const finishing = (business: BusinessRow | null): Pick<BusinessPatch, 'setup_done_at'> =>
  business?.setup_done_at ? {} : { setup_done_at: now() }

function StepBody(props: StepProps) {
  switch (props.step) {
    case 'name':
      return <NameStep {...props} />
    case 'trade':
      return <TradeStep {...props} />
    case 'area':
      return <AreaStep {...props} />
    case 'contact':
      return <ContactStep {...props} />
    case 'vat':
      return <VatStep {...props} />
    case 'pricing':
      return <PricingStep {...props} />
    case 'day-rate':
      return <DayRateStep {...props} />
    case 'costs':
      return <PercentStep {...props} kind="costs" />
    case 'profit':
      return <PercentStep {...props} kind="profit" />
    case 'done':
      return <DoneStep {...props} />
  }
}

function FieldError({ id, message }: { id: string; message: string | null }) {
  if (!message) return null
  return (
    <p id={id} role="alert" className="text-destructive text-sm">
      {message}
    </p>
  )
}

function NameStep(props: StepProps) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  useFocusOnMount(input)
  const [name, setName] = useState(props.business?.name ?? '')
  const [error, setError] = useState<string | null>(null)
  const { save, busy, failed } = useStepSave(props)
  const ready = name.trim() !== ''
  return (
    <StepForm
      ready={ready}
      busy={busy}
      failed={failed}
      onNext={() => {
        const value = name.trim()
        const refuse = (message: string) => {
          setError(message)
          input.current?.focus()
        }
        if (!value) return refuse('Enter your business name.')
        if (value.length > 120) return refuse('Keep the name to 120 characters.')
        setError(null)
        void save(
          props.business === null
            ? {
                name: value,
                initials: initialsFrom(value).slice(0, 3) || null,
                // The email he confirmed with the sign-in code: his contact on estimates until he
                // changes or clears it in Business details (round 10).
                email: usableEmail(props.email),
                range_pct: 10,
                setup_done_at: null,
              }
            : { name: value },
        )
      }}
    >
      <Question>
        <label htmlFor={`${id}-name`}>What&apos;s your business called?</label>
      </Question>
      <p id={`${id}-hint`} className="text-muted-foreground">
        As your customers know you. It goes at the top of every estimate.
      </p>
      <Input
        ref={input}
        id={`${id}-name`}
        value={name}
        onChange={(e) => setName(e.target.value)}
        autoComplete="organization"
        enterKeyHint="next"
        maxLength={120}
        aria-invalid={error ? true : undefined}
        aria-describedby={[`${id}-hint`, error ? `${id}-error` : ''].filter(Boolean).join(' ')}
        className="h-12 text-base"
      />
      <FieldError id={`${id}-error`} message={error} />
      <p className="text-muted-foreground text-sm">
        A few quick questions, then your first estimate. Your first 3 estimates are free.
      </p>
    </StepForm>
  )
}

/** Saves the picks once both lists have an answer (the profile needs both). */
async function storePicks(userId: string, picks: PicksValue, invalidate: () => Promise<void>) {
  await savePicks(userId, picksToWrite(picks))
  await invalidate()
}

function TradeStep(props: StepProps) {
  const heading = useRef<HTMLHeadingElement>(null)
  useFocusOnMount(heading)
  const queryClient = useQueryClient()
  const [error, setError] = useState<string | null>(null)
  const { save, busy, failed, setFailed, setBusy } = useStepSave(props)
  const problem = checkPicks(props.picks).trades ?? null
  return (
    <StepForm
      ready={problem === null}
      busy={busy}
      failed={failed}
      onNext={() => {
        if (problem) return setError(problem)
        setError(null)
        setBusy(true)
        // Saved now, so leaving here resumes at the area; with the counties when they are known.
        const write =
          props.picks.counties.length > 0
            ? savePicks(props.userId, picksToWrite(props.picks))
            : saveTrades(props.userId, picksToWrite(props.picks))
        write
          .then(() => queryClient.invalidateQueries({ queryKey: profileKey(props.userId) }))
          .then(() => save(null))
          .catch(() => {
            setFailed(true)
            setBusy(false)
          })
      }}
    >
      <TradePicks
        value={props.picks}
        onChange={(next) => {
          props.setPicks(next)
          if (error) setError(checkPicks(next).trades ?? null)
        }}
        error={error ?? undefined}
        legend={<Question headingRef={heading}>What&apos;s your trade?</Question>}
      />
    </StepForm>
  )
}

function AreaStep(props: StepProps) {
  const heading = useRef<HTMLHeadingElement>(null)
  useFocusOnMount(heading)
  const queryClient = useQueryClient()
  const [error, setError] = useState<string | null>(null)
  const { save, busy, failed, setFailed, setBusy } = useStepSave(props)
  const problem = checkPicks(props.picks).counties ?? null
  return (
    <StepForm
      ready={problem === null}
      busy={busy}
      failed={failed}
      onNext={() => {
        if (problem) return setError(problem)
        setError(null)
        setBusy(true)
        storePicks(props.userId, props.picks, () =>
          queryClient.invalidateQueries({ queryKey: profileKey(props.userId) }),
        )
          .then(() => save(null))
          .catch(() => {
            setFailed(true)
            setBusy(false)
          })
      }}
    >
      <CountyPicks
        value={props.picks}
        onChange={(next) => {
          props.setPicks(next)
          if (error) setError(checkPicks(next).counties ?? null)
        }}
        error={error ?? undefined}
        searchFirst
        legend={<Question headingRef={heading}>Where do you take work?</Question>}
        hint="Pick every county. Start typing to find one."
      />
    </StepForm>
  )
}

const PHONE = /^\+?[\d\s()-]{6,20}$/

/** The sign-in email as the business email, when the table will take it. */
function usableEmail(email: string | null): string | null {
  const value = email?.trim() ?? ''
  return value.length <= 254 && z.email().safeParse(value).success ? value : null
}

function ContactStep(props: StepProps) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  useFocusOnMount(input)
  const b = props.business
  const [phone, setPhone] = useState(b?.phone ?? '')
  // The email is already saved (from the sign-in); it can be changed here or in Business details.
  const [email, setEmail] = useState(b?.email ?? '')
  const [editingEmail, setEditingEmail] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [emailError, setEmailError] = useState<string | null>(null)
  const { save, busy, failed } = useStepSave(props)
  const savedEmail = b?.email ?? null
  const hasEmail = email.trim() !== ''

  function next(skipPhone: boolean) {
    const p = skipPhone ? '' : phone.trim()
    const e = email.trim()
    if (e !== '' && !z.email().safeParse(e).success) {
      setEmailError('Enter an email address, like you@example.com.')
      return
    }
    setEmailError(null)
    if (p !== '' && !PHONE.test(p)) {
      setError('Enter a phone number, like 087 123 4567.')
      return input.current?.focus()
    }
    if (p === '' && (!skipPhone || e === '')) {
      setError(
        savedEmail || hasEmail
          ? 'Enter a phone number, or tap Skip, email only.'
          : 'Enter a phone number, so customers can reach you.',
      )
      return input.current?.focus()
    }
    setError(null)
    void save({ phone: p === '' ? null : p, email: e === '' ? null : e })
  }

  return (
    <StepForm ready={phone.trim() !== ''} busy={busy} failed={failed} onNext={() => next(false)}>
      <Question>
        <label htmlFor={`${id}-phone`}>What number can customers ring?</label>
      </Question>
      <p id={`${id}-hint`} className="text-muted-foreground">
        It goes on your estimates, so they can reach you.
      </p>
      <Input
        ref={input}
        id={`${id}-phone`}
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        enterKeyHint="next"
        value={phone}
        onChange={(e) => setPhone(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={[`${id}-hint`, error ? `${id}-error` : ''].filter(Boolean).join(' ')}
        className="h-12 text-base"
      />
      <FieldError id={`${id}-error`} message={error} />
      {editingEmail ? (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-email`} className="font-medium">
            Email on your estimates
          </label>
          <Input
            id={`${id}-email`}
            type="email"
            inputMode="email"
            autoComplete="email"
            enterKeyHint="next"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={emailError ? true : undefined}
            className="h-12 text-base"
          />
          <FieldError id={`${id}-email-error`} message={emailError} />
        </div>
      ) : (
        hasEmail && (
          <p className="flex flex-wrap items-center gap-x-2">
            <span>
              Your estimates also show <span className="font-medium break-all">{email}</span>
            </span>
            <button
              type="button"
              className="inline-flex min-h-12 items-center underline"
              aria-label="Change the email on your estimates"
              onClick={() => setEditingEmail(true)}
            >
              Change
            </button>
          </p>
        )
      )}
      {hasEmail && (
        <button
          type="button"
          className="border-input inline-flex min-h-12 items-center justify-center self-start rounded-md border px-4 font-medium"
          onClick={() => next(true)}
          disabled={busy}
        >
          Skip, email only
        </button>
      )}
    </StepForm>
  )
}

/** A choice as a large card with a native radio. */
function ChoiceCard({
  name,
  value,
  checked,
  onChange,
  title,
  detail,
}: {
  name: string
  value: string
  checked: boolean
  onChange: (value: string) => void
  title: string
  detail?: ReactNode
}) {
  return (
    <label
      className={cn(
        'flex min-h-12 cursor-pointer items-start gap-3 rounded-md border p-4',
        checked ? 'border-primary bg-soft border-2' : 'border-input',
      )}
    >
      <input
        type="radio"
        name={name}
        value={value}
        checked={checked}
        onChange={() => onChange(value)}
        className="mt-0.5 size-5 shrink-0"
      />
      <span className="flex flex-col gap-0.5">
        <span className="font-medium">{title}</span>
        {detail && <span className="text-muted-foreground text-sm">{detail}</span>}
      </span>
    </label>
  )
}

function VatStep(props: StepProps) {
  const id = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  useFocusOnMount(heading)
  const b = props.business
  const [mode, setMode] = useState(
    b && ['none', 'included', 'plus'].includes(b.tax_mode) ? b.tax_mode : '',
  )
  const [rate, setRate] = useState(b?.tax_rate_pct === null || !b ? '' : String(b.tax_rate_pct))
  const [error, setError] = useState<string | null>(null)
  const [rateError, setRateError] = useState<string | null>(null)
  const { save, busy, failed } = useStepSave(props)
  const example = exampleRange(10)
  const range = example ? formatEuroRange(example.lowerCents, example.upperCents) : ''
  const typedRate = parsePercent(rate.trim())
  const rateOk = typedRate !== null && typedRate > 0 && typedRate <= 100
  // "VAT included" adds VAT to a worked-out price (round 11b): the example says so, from the lib.
  const withVat = exampleRange(10, { mode: 'included', ratePct: null })
  const includedDetail = withVat
    ? `VAT at ${DEFAULT_VAT_RATE_PCT}% is added: a €4,000 job before VAT reads ${euro(withVat.lowerCents)} – ${euro(withVat.upperCents)}, VAT included`
    : null
  const sees = (m: string, r: number | null) => {
    const label = taxLabel(m, r)
    return label.ok ? `Your customer sees: ${range}, ${label.label}` : null
  }
  return (
    <StepForm
      ready={mode !== '' && (mode !== 'plus' || rateOk)}
      busy={busy}
      failed={failed}
      onNext={() => {
        if (mode === '') return setError('Pick one.')
        setError(null)
        if (mode === 'plus' && !rateOk)
          return setRateError('Enter the VAT rate you charge, like 13.5.')
        setRateError(null)
        // The rate goes in the same write as "plus": the table requires it.
        void save({
          tax_mode: mode as 'none' | 'included' | 'plus',
          tax_rate_pct: mode === 'plus' ? typedRate : null,
        })
      }}
    >
      <fieldset className="flex flex-col gap-3">
        <legend className="mb-3">
          <Question headingRef={heading}>Do you charge VAT?</Question>
        </legend>
        <ChoiceCard
          name={`${id}-vat`}
          value="none"
          checked={mode === 'none'}
          onChange={setMode}
          title="No"
          detail={`Your customer sees: ${range}`}
        />
        <ChoiceCard
          name={`${id}-vat`}
          value="included"
          checked={mode === 'included'}
          onChange={setMode}
          title="Yes, included in my prices"
          detail={includedDetail}
        />
        <ChoiceCard
          name={`${id}-vat`}
          value="plus"
          checked={mode === 'plus'}
          onChange={setMode}
          title="Yes, I add VAT on top"
          detail={rateOk ? sees('plus', typedRate) : 'You type your rate next'}
        />
        <FieldError id={`${id}-error`} message={error} />
      </fieldset>
      {mode === 'plus' && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-rate`} className="font-medium">
            VAT rate (%)
          </label>
          <p id={`${id}-rate-hint`} className="text-muted-foreground text-sm">
            The rate you charge on this work.
          </p>
          <Input
            id={`${id}-rate`}
            inputMode="decimal"
            enterKeyHint="next"
            value={rate}
            onChange={(e) => setRate(e.target.value)}
            aria-invalid={rateError ? true : undefined}
            aria-describedby={[`${id}-rate-hint`, rateError ? `${id}-rate-error` : '']
              .filter(Boolean)
              .join(' ')}
            className="h-12 w-28 text-base"
          />
          <FieldError id={`${id}-rate-error`} message={rateError} />
        </div>
      )}
    </StepForm>
  )
}

function PricingStep(props: StepProps) {
  const id = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  useFocusOnMount(heading)
  const b = props.business
  const [choice, setChoice] = useState<string>(
    b?.default_price_mode === 'single'
      ? 'single'
      : b && (b.daily_rate_cents !== null || b.company_cost_pct !== null || b.profit_pct !== null)
        ? 'detailed'
        : '',
  )
  const [error, setError] = useState<string | null>(null)
  const { save, busy, failed } = useStepSave(props)
  return (
    <StepForm
      ready={choice !== ''}
      busy={busy}
      failed={failed}
      onNext={() => {
        if (choice === '') return setError('Pick one.')
        setError(null)
        const mode: PriceMode = choice === 'single' ? 'single' : 'detailed'
        void save(
          { default_price_mode: mode, ...(mode === 'single' ? finishing(props.business) : {}) },
          mode,
        )
      }}
    >
      <fieldset className="flex flex-col gap-3">
        <legend className="mb-3">
          <Question headingRef={heading}>How do you price a job?</Question>
        </legend>
        <ChoiceCard
          name={`${id}-mode`}
          value="detailed"
          checked={choice === 'detailed'}
          onChange={setChoice}
          title="Days, materials, then my costs and profit"
          detail="Three numbers now; every estimate works the price out."
        />
        <ChoiceCard
          name={`${id}-mode`}
          value="single"
          checked={choice === 'single'}
          onChange={setChoice}
          title="I put in one price for each job"
          detail="Nothing more to set. You can switch any time."
        />
        <FieldError id={`${id}-error`} message={error} />
      </fieldset>
    </StepForm>
  )
}

const LATER = 'Not sure? You can change these any time.'

function DayRateStep(props: StepProps) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  useFocusOnMount(input)
  const b = props.business
  const [text, setText] = useState(
    b?.daily_rate_cents == null ? '' : centsToEuros(b.daily_rate_cents),
  )
  const [error, setError] = useState<string | null>(null)
  const { save, busy, failed } = useStepSave(props)
  const cents = text.trim() === '' ? null : eurosToCents(text)
  const valid = cents !== null && cents > 0 && cents <= 10_000_000
  const year = valid
    ? yearFigures({ dailyRateCents: cents, companyCostPct: null, profitPct: null })
    : null
  return (
    <StepForm
      ready={valid}
      busy={busy}
      failed={failed}
      onNext={() => {
        if (!valid) {
          setError('Enter an amount in euro, like 300.')
          return input.current?.focus()
        }
        setError(null)
        void save({ daily_rate_cents: cents })
      }}
    >
      <Question>
        <label htmlFor={`${id}-rate`}>What do you pay yourself for a day&apos;s work?</label>
      </Question>
      <p id={`${id}-hint`} className="text-muted-foreground">
        Before running costs and profit.
      </p>
      <div className="flex items-center gap-2">
        <span aria-hidden="true" className="text-base">
          €
        </span>
        <Input
          ref={input}
          id={`${id}-rate`}
          inputMode="decimal"
          enterKeyHint="next"
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={[`${id}-hint`, error ? `${id}-error` : ''].filter(Boolean).join(' ')}
          className="h-12 w-32 text-base"
        />
      </div>
      <FieldError id={`${id}-error`} message={error} />
      <p className="bg-soft rounded-md p-3" aria-live="polite">
        {year
          ? `At ${DEFAULT_DAYS_A_MONTH} days a month, that is ${euro(year.yearPayCents)} a year.`
          : `Put in a day's pay to see what a year of it comes to.`}
      </p>
      <p className="text-muted-foreground text-sm">{LATER}</p>
    </StepForm>
  )
}

function PercentStep(props: StepProps & { kind: 'costs' | 'profit' }) {
  const id = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  useFocusOnMount(heading)
  const b = props.business
  const saved = props.kind === 'costs' ? b?.company_cost_pct : b?.profit_pct
  const savedText = saved == null ? '' : String(saved)
  const [choice, setChoice] = useState(
    savedText === ''
      ? ''
      : (PERCENT_CHOICES as readonly string[]).includes(savedText)
        ? savedText
        : 'other',
  )
  const [other, setOther] = useState(choice === 'other' ? savedText : '')
  const [error, setError] = useState<string | null>(null)
  const { save, busy, failed } = useStepSave(props)
  const pct =
    choice === 'other' ? parsePercent(other.trim()) : choice === '' ? null : Number(choice)
  const valid = pct !== null && pct >= 0 && (props.kind === 'costs' ? pct <= 100 : pct < 100)
  const figures =
    b?.daily_rate_cents != null && valid
      ? yearFigures({
          dailyRateCents: b.daily_rate_cents,
          companyCostPct: props.kind === 'costs' ? pct : (b.company_cost_pct ?? null),
          profitPct: props.kind === 'profit' ? pct : null,
        })
      : null
  const basis =
    b?.daily_rate_cents != null
      ? `At ${euro(b.daily_rate_cents)} a day, ${DEFAULT_DAYS_A_MONTH} days a month`
      : null
  const line =
    figures && basis
      ? props.kind === 'costs'
        ? `${basis}: ${euro(figures.runningCostsCents ?? 0)} a year to run the business.`
        : `${basis}: ${euro(figures.profitCents ?? 0)} a year profit.`
      : null
  const copy =
    props.kind === 'costs'
      ? {
          question: 'What do you add for running costs?',
          hint: 'The van, insurance, phone and tools, as a share on top of each job.',
          other: 'Running costs (%)',
          error: 'Enter a percentage from 0 to 100.',
        }
      : {
          question: 'What profit do you add?',
          hint: "The share of every job's price that is profit.",
          other: 'Profit (%)',
          error: 'Enter a percentage from 0 to 99.',
        }
  return (
    <StepForm
      ready={valid}
      busy={busy}
      failed={failed}
      onNext={() => {
        if (!valid) return setError(choice === '' ? 'Pick one, or Other to type it.' : copy.error)
        setError(null)
        void save(
          props.kind === 'costs'
            ? { company_cost_pct: pct }
            : { profit_pct: pct, ...finishing(props.business) },
        )
      }}
    >
      <fieldset className="flex flex-col gap-3" aria-describedby={`${id}-hint`}>
        <legend className="mb-2">
          <Question headingRef={heading}>{copy.question}</Question>
        </legend>
        <p id={`${id}-hint`} className="text-muted-foreground">
          {copy.hint}
        </p>
        <div className="flex flex-wrap gap-2">
          {[...PERCENT_CHOICES, 'other'].map((value) => (
            <label
              key={value}
              className={cn(
                'flex min-h-12 min-w-16 cursor-pointer items-center justify-center gap-2 rounded-md border px-3 font-medium',
                choice === value ? 'bg-panel text-on-panel border-panel' : 'border-input',
              )}
            >
              <input
                type="radio"
                name={`${id}-pct`}
                value={value}
                checked={choice === value}
                onChange={() => setChoice(value)}
                className="sr-only"
              />
              {value === 'other' ? 'Other' : `${value}%`}
            </label>
          ))}
        </div>
      </fieldset>
      {choice === 'other' && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-other`} className="font-medium">
            {copy.other}
          </label>
          <Input
            id={`${id}-other`}
            inputMode="decimal"
            enterKeyHint="next"
            value={other}
            onChange={(e) => setOther(e.target.value)}
            className="h-12 w-28 text-base"
          />
        </div>
      )}
      <FieldError id={`${id}-error`} message={error} />
      {line && (
        <p className="bg-soft rounded-md p-3" aria-live="polite">
          {line}
        </p>
      )}
      <p className="text-muted-foreground text-sm">{LATER}</p>
    </StepForm>
  )
}

function DoneStep(props: StepProps) {
  const heading = useRef<HTMLHeadingElement>(null)
  useFocusOnMount(heading)
  const navigate = useNavigate()
  const patch = useBusinessPatch(props.userId)
  const [failed, setFailed] = useState(false)
  const b = props.business
  if (!b) return <Navigate to="/setup" replace />
  const trades = props.picks.trades
    .map((key) =>
      key === 'other' && props.picks.tradeOther.trim()
        ? props.picks.tradeOther.trim()
        : (labelFor('trade', key) ?? key),
    )
    .join(', ')
  const counties = props.picks.counties.map((key) => labelFor('county', key) ?? key).join(', ')
  const vat = taxLabel(b.tax_mode, b.tax_rate_pct)
  const single = b.default_price_mode === 'single'
  const pricing = single
    ? 'One price for each job'
    : [
        b.daily_rate_cents != null ? `${euro(b.daily_rate_cents)} a day` : null,
        b.company_cost_pct != null ? `${b.company_cost_pct}% running costs` : null,
        b.profit_pct != null ? `${b.profit_pct}% profit` : null,
      ]
        .filter(Boolean)
        .join(' · ')
  // `change` is each link's name as it reads aloud: "Change how customers reach you".
  const rows: { label: string; value: string; step: Step; change: string }[] = [
    { label: 'Business', value: b.name, step: 'name', change: 'Change business name' },
    { label: 'Trade', value: trades, step: 'trade', change: 'Change your trade' },
    { label: 'Where you work', value: counties, step: 'area', change: 'Change where you work' },
    {
      label: 'Customers reach you on',
      // Both, one under the other: the phone (if any) and the email (if any).
      value: [b.phone, b.email].filter(Boolean).join('\n'),
      step: 'contact',
      change: 'Change how customers reach you',
    },
    { label: 'VAT', value: vat.ok ? vat.label : 'Not set', step: 'vat', change: 'Change VAT' },
    { label: 'Pricing', value: pricing, step: 'pricing', change: 'Change how you price a job' },
  ]
  return (
    <StepForm
      ready
      busy={patch.isPending}
      failed={failed}
      nextLabel="Write your first estimate"
      onNext={() => {
        setFailed(false)
        if (b.setup_done_at) return void navigate('/new')
        patch
          .mutateAsync({ patch: { setup_done_at: now() }, create: false })
          .then(() => navigate('/new'))
          .catch(() => setFailed(true))
      }}
    >
      <Question headingRef={heading}>You&apos;re set up</Question>
      <p className="text-muted-foreground">Your first 3 estimates are free.</p>
      <dl className="divide-rule border-rule divide-y rounded-md border">
        {rows.map((row) => (
          <div key={row.step} className="flex items-start gap-3 px-4 py-2">
            <div className="flex min-w-0 flex-1 flex-col">
              <dt className="text-muted-foreground text-sm">{row.label}</dt>
              <dd className="break-words whitespace-pre-line">{row.value}</dd>
            </div>
            <Link
              to={`/setup/${row.step}?change=1`}
              className="inline-flex min-h-12 shrink-0 items-center underline"
              aria-label={row.change}
            >
              Change
            </Link>
          </div>
        ))}
      </dl>
      <p className="text-muted-foreground text-sm">
        Each estimate starts at ± 10% either side of your price; you set it on the estimate.
      </p>
    </StepForm>
  )
}
