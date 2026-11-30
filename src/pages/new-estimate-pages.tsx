import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Mic, Square } from 'lucide-react'
import {
  createEstimate,
  discardRecording,
  estimateKey,
  processNotes,
  saveEstimate,
  uploadRecording,
} from '@/api/estimates'
import { supabase } from '@/lib/supabase'
import { estimateRowSchema, ESTIMATE_COLUMNS } from '@/lib/estimate-row'
import { AppLayout } from '@/components/layout'
import { Button, buttonVariants } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { MAX_AUDIO_SECONDS } from '@/lib/estimate'
import { keepRecording, readUnsentNotes, saveNotes, saveUnsentNotes } from '@/lib/notes-store'
import {
  runNewEstimate,
  type Attempt,
  type Deps,
  type Outcome,
  type StayProblem,
} from '@/lib/new-estimate'
import { clock, useRecorder } from '@/lib/recorder'
import { parseOne } from '@/lib/tolerant'
import { cn } from '@/lib/utils'
import { useUnsavedChanges } from '@/pwa'
import { useBusinessRow, useUser } from '@/session'

const STAY_TEXT: Record<StayProblem, string> = {
  offline: 'Could not reach Q3 Estimates. Check your signal and try again. Nothing is lost.',
  busy: 'Still reading the last try. Wait a few seconds, then try again.',
  rate_limited: 'Too many readings in the last hour. Try again later, or fill it in by hand.',
  upload: 'The recording did not upload. It is still here: check your signal and try again.',
}

function useRunner() {
  const user = useUser()
  const business = useBusinessRow()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const attemptRef = useRef<Attempt>({
    estimateId: null,
    operationId: crypto.randomUUID(),
    audioPath: null,
  })
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<StayProblem | null>(null)
  const [estimateId, setEstimateId] = useState<string | null>(null)

  async function run(
    input: { kind: 'text'; text: string } | { kind: 'audio'; durationSeconds: number; blob: Blob },
  ) {
    if (busy) return
    setBusy(true)
    setProblem(null)
    const deps: Deps = {
      createEstimate: () => createEstimate(business),
      upload: (estimateId, operationId) =>
        uploadRecording({
          userId: user.id,
          estimateId,
          operationId,
          blob: input.kind === 'audio' ? input.blob : new Blob(),
        }),
      process: processNotes,
      loadEstimate: async (estimateId) => {
        const { data, error } = await supabase
          .from('estimates')
          .select(ESTIMATE_COLUMNS)
          .eq('id', estimateId)
          .maybeSingle()
        if (error) throw error
        return data ? parseOne(estimateRowSchema, data, 'the new estimate') : null
      },
      saveScope: (estimateId, scope, customerName) =>
        saveEstimate(estimateId, { draft: scope, customer_name: customerName }),
      keepNotes: (estimateId, figures) => {
        if (input.kind === 'audio') keepRecording(estimateId, input.blob)
        saveNotes(estimateId, { notes: input.kind === 'text' ? input.text : null, figures })
        if (input.kind === 'text') saveUnsentNotes('')
      },
    }
    const outcome: Outcome = await runNewEstimate(
      attemptRef.current,
      input.kind === 'audio' ? { kind: 'audio', durationSeconds: input.durationSeconds } : input,
      deps,
    )
    setBusy(false)
    setEstimateId(attemptRef.current.estimateId)
    if (outcome.kind === 'stay') {
      setProblem(outcome.problem)
      return
    }
    void queryClient.invalidateQueries({ queryKey: estimateKey(outcome.estimateId) })
    void queryClient.invalidateQueries({ queryKey: ['estimates'] })
    void navigate(`/estimates/${outcome.estimateId}/edit`, {
      replace: true,
      state: { reading: outcome.reading },
    })
  }

  return { run, busy, problem, attemptRef, estimateId }
}

function StayProblemBlock({
  problem,
  estimateId,
}: {
  problem: StayProblem | null
  estimateId: string | null
}) {
  if (!problem) return null
  return (
    <div role="alert" className="flex flex-col gap-1">
      <p className="text-destructive">{STAY_TEXT[problem]}</p>
      {estimateId && problem !== 'upload' && (
        <Link
          to={`/estimates/${estimateId}/edit`}
          state={{ reading: 'failed' }}
          className="inline-flex min-h-12 items-center underline"
        >
          Fill it in by hand instead
        </Link>
      )}
    </div>
  )
}

export function TypeNotesPage() {
  const [text, setText] = useState(() => readUnsentNotes())
  const [error, setError] = useState<string | null>(null)
  const { run, busy, problem, estimateId } = useRunner()
  useUnsavedChanges(text.trim().length > 0)

  useEffect(() => {
    const timer = window.setTimeout(() => saveUnsentNotes(text), 400)
    return () => window.clearTimeout(timer)
  }, [text])

  return (
    <AppLayout>
      <div className="flex flex-col gap-2 pt-2">
        <h1 className="text-section font-medium">Type the job</h1>
        <p className="text-muted-foreground">
          Write it as you would say it: the job, where, what you will do, what you will not, and any
          figures. You check everything on the next screen.
        </p>
      </div>
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          if (!text.trim()) {
            setError('Type a few words about the job first.')
            return
          }
          setError(null)
          void run({ kind: 'text', text })
        }}
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="notes" className="text-base font-medium">
            Your notes
          </Label>
          <textarea
            id="notes"
            value={text}
            onChange={(event) => setText(event.target.value)}
            maxLength={20_000}
            rows={10}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'notes-error' : 'notes-hint'}
            className="border-input min-h-48 w-full rounded-md border bg-transparent p-3 text-base"
            placeholder="Bathroom in Phibsboro. Strip out, retile walls and floor, new suite. Customer supplies the tiles. About 5 days, materials around €1,200."
          />
          <p id="notes-hint" className="text-muted-foreground text-sm">
            Saved on this phone as you type.
          </p>
          {error && (
            <p id="notes-error" role="alert" className="text-destructive text-sm">
              {error}
            </p>
          )}
        </div>
        <StayProblemBlock problem={problem} estimateId={estimateId} />
        <Button type="submit" className="h-12 w-full text-base" disabled={busy}>
          {busy ? 'Reading your notes…' : problem ? 'Try again' : 'Continue'}
        </Button>
        <Link
          to="/record"
          className={cn(buttonVariants({ variant: 'ghost' }), 'h-12 w-full text-base underline')}
        >
          Record it instead
        </Link>
      </form>
    </AppLayout>
  )
}

export function RecordPage() {
  const { state, start, stop, discard } = useRecorder()
  const { run, busy, problem, attemptRef, estimateId } = useRunner()
  const playbackUrl = useMemo(
    () => (state.status === 'recorded' ? URL.createObjectURL(state.blob) : null),
    [state],
  )
  useEffect(() => () => (playbackUrl ? URL.revokeObjectURL(playbackUrl) : undefined), [playbackUrl])
  useUnsavedChanges(state.status === 'recorded' || state.status === 'recording')

  useEffect(() => {
    if (state.status !== 'recorded' && state.status !== 'recording') return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [state.status])

  function throwAway() {
    if (attemptRef.current.audioPath) void discardRecording(attemptRef.current.audioPath)
    attemptRef.current = {
      estimateId: attemptRef.current.estimateId,
      operationId: crypto.randomUUID(),
      audioPath: null,
    }
    discard()
  }

  const left = state.status === 'recording' ? MAX_AUDIO_SECONDS - state.seconds : MAX_AUDIO_SECONDS
  const typeInstead = (
    <Link to="/type" className={cn(buttonVariants(), 'h-12 w-full text-base')}>
      Type it instead
    </Link>
  )

  let body
  switch (state.status) {
    case 'unsupported':
      body = (
        <>
          <p>
            This browser cannot record here. You can type your notes instead; it works the same way.
          </p>
          {typeInstead}
        </>
      )
      break
    case 'denied':
      body = (
        <>
          <p role="alert">
            Q3 Estimates is not allowed to use the microphone. To record, allow the microphone for
            this site in your phone&apos;s settings. Or type your notes instead.
          </p>
          {typeInstead}
        </>
      )
      break
    case 'failed':
      body = (
        <>
          <p role="alert">
            The microphone could not start. Close other apps that may be using it and try again, or
            type your notes instead.
          </p>
          <Button variant="outline" className="h-12 w-full text-base" onClick={() => void start()}>
            Try again
          </Button>
          {typeInstead}
        </>
      )
      break
    case 'idle':
    case 'requesting':
      body = (
        <>
          <p className="text-muted-foreground">
            Talk through the job: where it is, what you will do, what you will not, and any figures.
            Up to {MAX_AUDIO_SECONDS / 60} minutes.
          </p>
          <Button
            className="h-16 w-full gap-3 text-lg"
            disabled={state.status === 'requesting'}
            onClick={() => void start()}
          >
            <Mic aria-hidden="true" className="size-6" />
            {state.status === 'requesting' ? 'Waiting for the microphone…' : 'Start recording'}
          </Button>
          <Link
            to="/type"
            className={cn(buttonVariants({ variant: 'ghost' }), 'h-12 w-full text-base underline')}
          >
            Type it instead
          </Link>
        </>
      )
      break
    case 'recording':
      body = (
        <>
          <output
            aria-live="off"
            className="text-display block text-center font-medium tabular-nums"
          >
            {clock(state.seconds)}
          </output>
          {left <= 30 && (
            <output className="block text-center font-medium">
              {Math.ceil(left)} seconds left. Recording stops at {MAX_AUDIO_SECONDS / 60} minutes.
            </output>
          )}
          <Button className="h-16 w-full gap-3 text-lg" onClick={stop}>
            <Square aria-hidden="true" className="size-5" />
            Stop
          </Button>
        </>
      )
      break
    case 'recorded':
      body = (
        <>
          <p>Recorded {clock(state.seconds)}. Listen back if you like, then continue.</p>
          {playbackUrl && (
            // oxlint-disable-next-line jsx-a11y/media-has-caption
            <audio controls src={playbackUrl} className="w-full" />
          )}
          {state.tooBig && (
            <p role="alert" className="text-destructive">
              This recording is too large to send. Record a shorter one, or type your notes.
            </p>
          )}
          <StayProblemBlock problem={problem} estimateId={estimateId} />
          <Button
            className="h-12 w-full text-base"
            disabled={busy || state.tooBig}
            onClick={() =>
              void run({ kind: 'audio', durationSeconds: state.seconds, blob: state.blob })
            }
          >
            {busy ? 'Sending your recording…' : problem ? 'Try again' : 'Continue'}
          </Button>
          <Button
            variant="outline"
            className="h-12 w-full text-base"
            disabled={busy}
            onClick={throwAway}
          >
            Discard and record again
          </Button>
        </>
      )
      break
  }

  return (
    <AppLayout>
      <div className="flex flex-col gap-2 pt-2">
        <h1 className="text-section font-medium">Record the job</h1>
      </div>
      <div className="flex flex-col gap-4">{body}</div>
    </AppLayout>
  )
}
