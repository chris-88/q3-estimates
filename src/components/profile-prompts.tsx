import { useState } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { profileKey, savePicks } from '@/api/profile'
import {
  ProfilePicks,
  checkPicks,
  emptyPicks,
  picksToWrite,
  type PicksErrors,
} from '@/components/profile-picks'
import { Button, buttonVariants } from '@/components/ui/button'
import { cn } from '@/lib/utils'

/** For accounts from before the two questions: answered once, on Home only, never mid-task. */
export function TwoQuickQuestions({ userId }: { userId: string }) {
  const queryClient = useQueryClient()
  const [value, setValue] = useState(emptyPicks)
  const [errors, setErrors] = useState<PicksErrors>({})
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  async function save() {
    const found = checkPicks(value)
    setErrors(found)
    if (found.trades || found.counties) return
    setBusy(true)
    setFailed(false)
    try {
      await savePicks(userId, picksToWrite(value))
      await queryClient.invalidateQueries({ queryKey: profileKey(userId) })
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-labelledby="two-questions" className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h1 id="two-questions" className="text-section font-medium">
          Two quick questions
        </h1>
        <p className="text-muted-foreground">
          What you do and where. It helps us understand who uses Q3 Estimates. Your estimates are
          all still here.
        </p>
      </div>
      <ProfilePicks
        value={value}
        onChange={(next) => {
          setValue(next)
          if (errors.trades || errors.counties) setErrors(checkPicks(next))
        }}
        errors={errors}
      />
      {failed && (
        <p role="alert" className="text-destructive">
          Could not save. Check your signal and try again.
        </p>
      )}
      <Button className="h-12 w-full text-base" disabled={busy} onClick={() => void save()}>
        {busy ? 'Saving…' : 'Save and carry on'}
      </Button>
    </section>
  )
}

const DISMISSED = 'q3.estimates.aboutCardDismissed'

function dismissedFor(userId: string): boolean {
  try {
    return window.localStorage.getItem(`${DISMISSED}.${userId}`) !== null
  } catch {
    return false
  }
}

export function forgetAboutCard(userId: string) {
  try {
    window.localStorage.setItem(`${DISMISSED}.${userId}`, '1')
  } catch {
    // Shows again next time.
  }
}

/** Offered once the first estimate is sent; dismissed for good, or by visiting the page. */
export function AboutCard({ userId }: { userId: string }) {
  const [hidden, setHidden] = useState(() => dismissedFor(userId))
  if (hidden) return null
  return (
    <section aria-labelledby="about-card" className="bg-soft flex flex-col gap-2 rounded-md p-4">
      <h2 id="about-card" className="font-medium">
        Tell us about your business: 2 minutes, all optional
      </h2>
      <div className="flex flex-wrap gap-2">
        <Link
          to="/settings/about"
          onClick={() => forgetAboutCard(userId)}
          className={cn(buttonVariants({ variant: 'outline' }), 'h-12 px-4')}
        >
          Tell us
        </Link>
        <Button
          variant="ghost"
          className="h-12 px-4"
          onClick={() => {
            forgetAboutCard(userId)
            setHidden(true)
          }}
        >
          No thanks
        </Button>
      </div>
    </section>
  )
}
