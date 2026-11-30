import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import {
  createEstimate,
  estimateKey,
  processNotes,
  saveEstimate,
  saveServerNotes,
} from '@/api/estimates'
import { AppLayout } from '@/components/layout'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { ESTIMATE_COLUMNS, estimateRowSchema } from '@/lib/estimate-row'
import {
  MAX_NOTES_CHARS,
  runNewEstimate,
  type Attempt,
  type Deps,
  type StayProblem,
} from '@/lib/new-estimate'
import { readUnsentNotes, saveNotes, saveUnsentNotes } from '@/lib/notes-store'
import { supabase } from '@/lib/supabase'
import { parseOne } from '@/lib/tolerant'
import { useUnsavedChanges } from '@/pwa'
import { useBusinessRow } from '@/session'

const STAY_TEXT: Record<StayProblem, string> = {
  offline: 'Could not reach Q3 Estimates. Check your signal and try again. Your notes are kept.',
  busy: 'Still reading the last try. Wait a few seconds, then try again.',
  rate_limited: 'Too many readings in the last hour. Try again later, or fill it in by hand.',
}

/** Near the end of what `process` accepts, a gentle note appears (never a cut-off below it). */
const NEAR_LIMIT = MAX_NOTES_CHARS - 2_000

/**
 * New estimate: one large notes box. The trader dictates with the keyboard's own microphone or
 * types. The box is uncontrolled: React never writes its value after the first render, so iOS
 * dictation and the caret are never disturbed. What is in it is saved on this phone after every
 * pause, when it loses focus, and when the app goes to the background.
 */
export function NewEstimatePage() {
  const business = useBusinessRow()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const box = useRef<HTMLTextAreaElement>(null)
  const [initial] = useState(() => readUnsentNotes())
  const [length, setLength] = useState(initial.length)
  const [empty, setEmpty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<StayProblem | null>(null)
  const [estimateId, setEstimateId] = useState<string | null>(null)
  const attempt = useRef<Attempt>({ estimateId: null, operationId: crypto.randomUUID() })
  const pause = useRef<number | null>(null)
  const done = useRef(false)
  useUnsavedChanges(length > 0)

  useEffect(() => {
    const saveNow = () => {
      if (box.current && !done.current) saveUnsentNotes(box.current.value)
    }
    const hidden = () => {
      if (document.visibilityState === 'hidden') saveNow()
    }
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', saveNow)
    return () => {
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', saveNow)
      if (pause.current !== null) window.clearTimeout(pause.current)
      saveNow()
    }
  }, [])

  function onInput() {
    const value = box.current?.value ?? ''
    setLength(value.length)
    if (empty && value.trim()) setEmpty(false)
    if (pause.current !== null) window.clearTimeout(pause.current)
    pause.current = window.setTimeout(() => saveUnsentNotes(value), 500)
  }

  async function read() {
    const text = box.current?.value ?? ''
    if (!text.trim()) {
      setEmpty(true)
      box.current?.focus()
      return
    }
    if (busy) return
    saveUnsentNotes(text)
    setBusy(true)
    setProblem(null)
    const deps: Deps = {
      createEstimate: () => createEstimate(business),
      process: processNotes,
      loadEstimate: async (id) => {
        const { data, error } = await supabase
          .from('estimates')
          .select(ESTIMATE_COLUMNS)
          .eq('id', id)
          .maybeSingle()
        if (error) throw error
        return data ? parseOne(estimateRowSchema, data, 'the new estimate') : null
      },
      saveScope: (id, scope, customerName) =>
        saveEstimate(id, { draft: scope, customer_name: customerName }),
      keepNotes: (id, figures) => {
        saveNotes(id, { notes: text, figures })
        if (figures === null) void saveServerNotes(id, { notes: text.slice(0, MAX_NOTES_CHARS) })
      },
    }
    const outcome = await runNewEstimate(attempt.current, text, deps)
    setBusy(false)
    setEstimateId(outcome.estimateId)
    if (outcome.kind === 'stay') {
      setProblem(outcome.problem)
      return
    }
    // The notes now live with the estimate; the box starts empty next time.
    done.current = true
    saveUnsentNotes('')
    void queryClient.invalidateQueries({ queryKey: estimateKey(outcome.estimateId) })
    void queryClient.invalidateQueries({ queryKey: ['estimates'] })
    void navigate(`/estimates/${outcome.estimateId}/edit`, {
      replace: true,
      state: { reading: outcome.reading },
    })
  }

  return (
    <AppLayout>
      <h1 className="text-section pt-2 font-medium">New estimate</h1>
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          void read()
        }}
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="notes" className="text-base font-medium">
            The job
          </Label>
          <p id="notes-hint" className="text-muted-foreground">
            Tap the microphone on your keyboard and talk through the job, or type it.
          </p>
          <textarea
            id="notes"
            ref={box}
            defaultValue={initial}
            onInput={onInput}
            onBlur={() => {
              if (box.current) saveUnsentNotes(box.current.value)
            }}
            maxLength={MAX_NOTES_CHARS}
            autoCapitalize="sentences"
            autoCorrect="on"
            spellCheck
            aria-invalid={empty ? true : undefined}
            aria-describedby={empty ? 'notes-hint notes-error' : 'notes-hint notes-saved'}
            className="border-input min-h-[50dvh] w-full resize-y rounded-md border bg-transparent p-3 text-base leading-relaxed"
          />
          <p id="notes-saved" className="text-muted-foreground text-sm">
            Saved on this phone as you go, so nothing is lost if the app closes.
          </p>
          {length >= NEAR_LIMIT && (
            <p className="text-sm">
              {length >= MAX_NOTES_CHARS
                ? 'That is as much as one estimate can read. Read these notes now; you can add more on the next screen.'
                : 'You are close to the most one estimate can read. You can add more on the next screen.'}
            </p>
          )}
          {empty && (
            <p id="notes-error" role="alert" className="text-destructive text-sm">
              Say or type a few words about the job first.
            </p>
          )}
        </div>
        {problem && (
          <div role="alert" className="flex flex-col gap-1">
            <p className="text-destructive">{STAY_TEXT[problem]}</p>
            {estimateId && (
              <Link
                to={`/estimates/${estimateId}/edit`}
                state={{ reading: 'failed' }}
                className="inline-flex min-h-12 items-center underline"
              >
                Fill it in by hand instead
              </Link>
            )}
          </div>
        )}
        <Button type="submit" className="h-12 w-full text-base" disabled={busy}>
          {busy ? 'Reading your notes…' : problem ? 'Try again' : 'Read my notes'}
        </Button>
      </form>
    </AppLayout>
  )
}
