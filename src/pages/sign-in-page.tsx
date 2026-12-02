import { useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { afterSignInPath } from '@/lib/sender'
import { captureOnce } from '@/lib/attribution'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import type { z } from 'zod'
import { CODE_LENGTH, codeSchema, emailSchema, useSendCode, useVerifyCode } from '@/api/auth'
import { FormField } from '@/components/form-field'
import { PublicLayout } from '@/components/layout'
import { Button } from '@/components/ui/button'
import { classifyAuthError, problemText, type SignInProblem } from '@/lib/auth-errors'
import {
  clearPendingSignIn,
  readPendingSignIn,
  savePendingSignIn,
  type PendingSignIn,
} from '@/lib/pending-sign-in'

/** The auth server sends at most one code a minute to an address. */
const RESEND_AFTER_SECONDS = 60

function useSecondsLeft(until: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (until <= now) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [until, now])
  return Math.max(0, Math.ceil((until - now) / 1000))
}

function Problem({ problem }: { problem: SignInProblem | null }) {
  if (!problem) return null
  return (
    <p role="alert" className="text-destructive">
      {problemText(problem)}
    </p>
  )
}

function EmailStep({ onSent }: { onSent: (pending: PendingSignIn) => void }) {
  // From the landing's "Start free" (?start=1) he has no account yet: the same code sets one up.
  const [searchParams] = useSearchParams()
  const starting = searchParams.get('start') !== null
  const send = useSendCode()
  const [problem, setProblem] = useState<SignInProblem | null>(null)
  const form = useForm<z.input<typeof emailSchema>, unknown, z.output<typeof emailSchema>>({
    resolver: zodResolver(emailSchema),
    defaultValues: { email: readPendingSignIn()?.email ?? '' },
  })
  const onSubmit = form.handleSubmit(({ email }) => {
    setProblem(null)
    send.mutate(email, {
      onSuccess: () => onSent({ email, sentAt: Date.now() }),
      onError: (error) => setProblem(classifyAuthError(error)),
    })
  })
  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <h1 className="text-section font-medium">
          {starting ? 'Start with your email' : 'Sign in or register'}
        </h1>
        <p className="text-muted-foreground">
          Enter your email and we will send you a six-digit code. No password needed. New here? The
          same code sets up your account.
        </p>
      </div>
      <FormField
        id="sign-in-email"
        label="Email"
        type="email"
        autoComplete="email"
        inputMode="email"
        autoCapitalize="none"
        spellCheck={false}
        error={form.formState.errors.email?.message}
        {...form.register('email')}
      />
      <Problem problem={problem} />
      <Button type="submit" className="h-12 w-full text-base" disabled={send.isPending}>
        {send.isPending ? 'Sending…' : 'Send code'}
      </Button>
    </form>
  )
}

function CodeStep({
  pending,
  onResent,
  onChangeEmail,
}: {
  pending: PendingSignIn
  onResent: (pending: PendingSignIn) => void
  onChangeEmail: () => void
}) {
  const navigate = useNavigate()
  const verify = useVerifyCode()
  const resend = useSendCode()
  const [problem, setProblem] = useState<SignInProblem | null>(null)
  const [resent, setResent] = useState(false)
  const [blockedUntil, setBlockedUntil] = useState(0)
  const secondsLeft = useSecondsLeft(
    Math.max(pending.sentAt + RESEND_AFTER_SECONDS * 1000, blockedUntil),
  )
  const heading = useRef<HTMLHeadingElement>(null)
  const form = useForm<z.input<typeof codeSchema>, unknown, z.output<typeof codeSchema>>({
    resolver: zodResolver(codeSchema),
    defaultValues: { code: '' },
  })

  useEffect(() => heading.current?.focus(), [])

  const onSubmit = form.handleSubmit(({ code }) => {
    if (verify.isPending) return
    setProblem(null)
    setResent(false)
    verify.mutate(
      { email: pending.email, code },
      {
        onSuccess: () => {
          clearPendingSignIn()
          void navigate(afterSignInPath(), { replace: true })
        },
        onError: (error) => {
          setProblem(classifyAuthError(error))
          form.setFocus('code')
        },
      },
    )
  })

  function sendAgain() {
    setProblem(null)
    setResent(false)
    resend.mutate(pending.email, {
      onSuccess: () => {
        setResent(true)
        form.reset({ code: '' })
        onResent({ email: pending.email, sentAt: Date.now() })
      },
      onError: (error) => {
        const p = classifyAuthError(error)
        if (p.kind === 'rate_limited') {
          setBlockedUntil(Date.now() + (p.retryAfterSeconds ?? RESEND_AFTER_SECONDS) * 1000)
        }
        setProblem(p)
      },
    })
  }

  const codeField = form.register('code', {
    onChange: (event: { target: { value: string } }) => {
      // Submit by itself once all six digits are in (typed, pasted or filled from the email).
      if (event.target.value.replace(/\s/g, '').length === CODE_LENGTH) void onSubmit()
    },
  })

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <h1 ref={heading} tabIndex={-1} className="text-section font-medium">
          Enter your code
        </h1>
        <p className="text-muted-foreground">
          We sent a six-digit code to <strong className="text-foreground">{pending.email}</strong>.
          It can take a minute to arrive. Check your spam folder if it does not.
        </p>
      </div>
      <FormField
        id="sign-in-code"
        label="Six-digit code"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={CODE_LENGTH + 2}
        className="w-44 text-center font-mono text-2xl tracking-[0.3em]"
        error={form.formState.errors.code?.message}
        {...codeField}
      />
      <Problem problem={problem} />
      {resent && (
        <output className="block text-sm">A new code is on its way. Use the latest one.</output>
      )}
      <Button type="submit" className="h-12 w-full text-base" disabled={verify.isPending}>
        {verify.isPending ? 'Checking…' : 'Sign in'}
      </Button>
      <div className="flex flex-col gap-1">
        <Button
          type="button"
          variant="outline"
          className="h-12 w-full text-base"
          disabled={secondsLeft > 0 || resend.isPending}
          onClick={sendAgain}
        >
          {resend.isPending
            ? 'Sending…'
            : secondsLeft > 0
              ? `Send a new code in ${secondsLeft}s`
              : 'Send a new code'}
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="h-12 w-full text-base underline"
          onClick={onChangeEmail}
        >
          Use a different email
        </Button>
      </div>
    </form>
  )
}

export function SignInPage() {
  useEffect(() => captureOnce(), [])
  const [pending, setPending] = useState<PendingSignIn | null>(() => readPendingSignIn())

  function remember(next: PendingSignIn) {
    savePendingSignIn(next)
    setPending(next)
  }

  return (
    <PublicLayout>
      <div className="max-w-form mx-auto flex w-full flex-col px-4 pt-4 pb-12">
        {pending ? (
          <CodeStep
            key={pending.email}
            pending={pending}
            onResent={remember}
            onChangeEmail={() => {
              clearPendingSignIn()
              setPending(null)
            }}
          />
        ) : (
          <EmailStep onSent={remember} />
        )}
      </div>
    </PublicLayout>
  )
}
