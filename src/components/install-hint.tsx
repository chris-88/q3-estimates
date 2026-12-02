import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { isAndroid, isIos, isStandalone, useInstallPrompt } from '@/pwa'

const SEEN_KEY = 'q3.estimates.installHintSeen'

function seenBefore(): boolean {
  try {
    return window.localStorage.getItem(SEEN_KEY) !== null
  } catch {
    return true
  }
}

function markSeen() {
  try {
    window.localStorage.setItem(SEEN_KEY, String(Date.now()))
  } catch {
    // Storage blocked: the hint just shows again next time.
  }
}

/** Whether the install card is due on this Home: once per device, never in the installed app. */
export const installHintDue = () => !isStandalone() && !seenBefore()

/**
 * "Add to Home Screen", shown once: on the first home screen after the first sign-in on this
 * device, until dismissed or the app is reopened. Nothing when already running as the app.
 */
export function InstallHint() {
  const { canPrompt, prompt } = useInstallPrompt()
  const [visible] = useState(installHintDue)
  const [dismissed, setDismissed] = useState(false)
  useEffect(() => {
    if (visible) markSeen()
  }, [visible])
  if (!visible || dismissed) return null

  let text: string
  if (canPrompt) text = 'Put Q3 Estimates on your home screen and open it like any other app.'
  else if (isIos())
    text =
      'In Safari, tap the Share button, then "Add to Home Screen". It then opens like any other app.'
  else if (isAndroid())
    text = 'In Chrome, tap the ⋮ menu, then "Add to Home screen". It then opens like any other app.'
  else text = 'On your phone, add this page to your home screen and open it like any other app.'

  return (
    <section aria-labelledby="install-heading" className="bg-soft rounded-md border p-4">
      <h2 id="install-heading" className="font-medium">
        Add to your home screen
      </h2>
      <p className="text-muted-foreground mt-1 text-sm">{text}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {canPrompt && (
          <Button
            variant="outline"
            className="h-12 px-6"
            onClick={() => void prompt().then(() => setDismissed(true))}
          >
            Add to home screen
          </Button>
        )}
        <Button variant="ghost" className="h-12 px-4" onClick={() => setDismissed(true)}>
          {canPrompt ? 'Not now' : 'Got it'}
        </Button>
      </div>
    </section>
  )
}
