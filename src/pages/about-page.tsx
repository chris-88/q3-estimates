import { useEffect, useRef, useState } from 'react'
import { Link, Navigate } from 'react-router'
import { useSaveAbout, useTraderProfile, type AboutPatch, type ProfileRow } from '@/api/profile'
import { AppLayout } from '@/components/layout'
import { ErrorBlock, LoadingBlock } from '@/components/states'
import { Input } from '@/components/ui/input'
import {
  BUSINESS_TYPES,
  HEARD_FROM,
  JOB_SIZE_BANDS,
  TEAM_SIZE_BANDS,
  WebsiteSchema,
  YEARS_TRADING_BANDS,
} from '@/lib/profile'
import { cn } from '@/lib/utils'
import { useSender, useUser } from '@/session'

/*
 * "About your business": every answer optional, each saved on its own as soon as it is given
 * (texts after a pause). The two ticks come last, both off unless the trader turns them on.
 */

type Option = { readonly key: string; readonly label: string }

function Choice({
  legend,
  options,
  value,
  onPick,
}: {
  legend: string
  options: readonly Option[]
  value: string | null
  onPick: (key: string | null) => void
}) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-base font-medium">{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => (
          <button
            key={o.key}
            type="button"
            aria-pressed={value === o.key}
            onClick={() => onPick(value === o.key ? null : o.key)}
            className={cn(
              'min-h-12 rounded-md border px-3 text-base',
              value === o.key ? 'bg-panel text-on-panel border-panel' : 'border-input',
            )}
          >
            {o.label}
          </button>
        ))}
      </div>
    </fieldset>
  )
}

const YES_NO = [
  { key: 'yes', label: 'Yes' },
  { key: 'no', label: 'No' },
] as const

const yesNo = (v: unknown) => (v === true ? 'yes' : v === false ? 'no' : null)
const str = (v: unknown) => (typeof v === 'string' ? v : null)

function TextAnswer({
  id,
  label,
  hint,
  initial,
  maxLength,
  check,
  onSave,
  inputMode,
}: {
  id: string
  label: string
  hint?: string
  initial: string
  maxLength: number
  check?: (v: string) => string | null
  onSave: (v: string | null) => void
  inputMode?: 'url' | 'text'
}) {
  const [text, setText] = useState(initial)
  const [error, setError] = useState<string | null>(null)
  const timer = useRef<number | null>(null)
  useEffect(() => () => (timer.current ? window.clearTimeout(timer.current) : undefined), [])
  function changed(next: string) {
    setText(next)
    if (timer.current) window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      const value = next.trim()
      const problem = value && check ? check(value) : null
      setError(problem)
      if (!problem) onSave(value || null)
    }, 800)
  }
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-base font-medium">
        {label}
      </label>
      {hint && <p className="text-muted-foreground text-sm">{hint}</p>}
      <Input
        id={id}
        value={text}
        maxLength={maxLength}
        inputMode={inputMode}
        className="h-12 text-base"
        aria-invalid={error ? true : undefined}
        onChange={(e) => changed(e.target.value)}
      />
      {error && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
    </div>
  )
}

export function AboutPage() {
  const sender = useSender()
  const user = useUser()
  const profile = useTraderProfile(user.id, sender.kind === 'business')
  if (sender.kind === 'house') return <Navigate to="/account" replace />
  let body
  if (profile.isPending) body = <LoadingBlock label="Loading your answers" />
  else if (profile.isError)
    body = (
      <ErrorBlock
        message="Could not load your answers. Check your signal and try again."
        onRetry={() => void profile.refetch()}
      />
    )
  else if (profile.data === null) return <Navigate to="/home" replace />
  else body = <About userId={user.id} row={profile.data} />
  return (
    <AppLayout>
      <div className="flex flex-col gap-1 pt-2">
        <Link to="/account" className="inline-flex min-h-12 items-center underline">
          Back to your account
        </Link>
        <h1 className="text-section font-medium">About your business</h1>
        <p className="text-muted-foreground">
          All optional, and saved as you go. It helps us understand who uses Q3 Estimates.
        </p>
      </div>
      {body}
    </AppLayout>
  )
}

function About({ userId, row }: { userId: string; row: ProfileRow }) {
  const save = useSaveAbout(userId)
  const [answers, setAnswers] = useState<Record<string, unknown>>(row)
  const put = (patch: AboutPatch) => {
    setAnswers((a) => ({ ...a, ...patch }))
    save.mutate(patch)
  }
  const band = (key: keyof AboutPatch) => (v: string | null) => put({ [key]: v } as AboutPatch)
  const bool = (key: 'vat_registered' | 'insured') => (v: string | null) =>
    put({ [key]: v === null ? null : v === 'yes' })

  return (
    <div className="flex flex-col gap-6">
      <output aria-live="polite" className="text-muted-foreground block text-sm">
        {save.isPending
          ? 'Saving…'
          : save.isError
            ? 'Not saved: check your signal and change it again.'
            : save.isSuccess
              ? 'Saved'
              : ''}
      </output>
      <Choice
        legend="Years trading"
        options={YEARS_TRADING_BANDS}
        value={str(answers.years_trading_band)}
        onPick={band('years_trading_band')}
      />
      <Choice
        legend="Team size"
        options={TEAM_SIZE_BANDS}
        value={str(answers.team_size_band)}
        onPick={band('team_size_band')}
      />
      <Choice
        legend="Business type"
        options={BUSINESS_TYPES}
        value={str(answers.business_type)}
        onPick={band('business_type')}
      />
      <Choice
        legend="Registered for VAT"
        options={YES_NO}
        value={yesNo(answers.vat_registered)}
        onPick={bool('vat_registered')}
      />
      <Choice
        legend="Public liability insurance"
        options={YES_NO}
        value={yesNo(answers.insured)}
        onPick={bool('insured')}
      />
      <TextAnswer
        id="registrations"
        label="Registrations you hold"
        hint="For example Safe Electric or RGI."
        initial={str(answers.registrations) ?? ''}
        maxLength={200}
        onSave={(v) => put({ registrations: v })}
      />
      <Choice
        legend="The size of job you usually take"
        options={JOB_SIZE_BANDS}
        value={str(answers.job_size_band)}
        onPick={band('job_size_band')}
      />
      <TextAnswer
        id="website"
        label="Website or Instagram"
        hint="The full address, starting https://"
        initial={str(answers.website) ?? ''}
        maxLength={200}
        inputMode="url"
        check={(v) =>
          WebsiteSchema.safeParse(v).success ? null : 'Start the address with https://'
        }
        onSave={(v) => put({ website: v })}
      />
      <Choice
        legend="How you heard about Q3 Estimates"
        options={HEARD_FROM}
        value={str(answers.heard_from)}
        onPick={band('heard_from')}
      />
      {answers.heard_from === 'other' && (
        <TextAnswer
          id="heard-other"
          label="Where you heard about it"
          initial={str(answers.heard_from_other) ?? ''}
          maxLength={80}
          onSave={(v) => put({ heard_from_other: v })}
        />
      )}

      <section aria-label="Contact" className="border-rule flex flex-col gap-3 border-t pt-6">
        <div className="flex flex-col gap-1">
          <label className="flex min-h-12 cursor-pointer items-center gap-3 font-medium">
            <input
              type="checkbox"
              className="size-5 shrink-0"
              aria-describedby="work-interest-help"
              checked={answers.q3_work_interest === true}
              onChange={(e) => put({ q3_work_interest: e.target.checked })}
            />
            Tell me about work through Q3 Interiors.
          </label>
          <p id="work-interest-help" className="text-muted-foreground pl-8 text-sm">
            Q3 Interiors may contact you on your business phone or email about working together. No
            obligation either way.
          </p>
        </div>
        <label className="flex min-h-12 cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            className="mt-1 size-5 shrink-0"
            checked={answers.product_emails === true}
            onChange={(e) => put({ product_emails: e.target.checked })}
          />
          <span className="font-medium">Email me about new features.</span>
        </label>
      </section>
    </div>
  )
}
