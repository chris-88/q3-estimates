import { useId, useState } from 'react'
import { useUser } from '@/session'
import { usePushState, useTurnOffPush, useTurnOnPush, type PushState } from '@/api/push'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { isAndroid } from '@/pwa'
import { env } from '@/lib/env'

/*
 * Notifications on this phone (round 19): the row in Your account, and the one-time Home card
 * after the first send. The phone's permission prompt only ever follows his tap.
 */

const BLOCKED_HOW = () =>
  isAndroid()
    ? "To allow them, open Chrome's menu ⋮, then Settings, Site settings, Notifications, and allow est.q3interiors.ie. Then come back here."
    : "To allow them, open your phone's Settings, then Notifications, find Q3 Estimates and allow notifications. Then come back here."

export const INSTALL_HOW =
  'On an iPhone, notifications work in the installed app. In Safari, tap Share, then Add to Home Screen, then open Q3 Estimates from your home screen and turn them on here.'

function stateLine(state: PushState | undefined): string {
  switch (state) {
    case 'on':
      return 'On for this phone. You are told when a customer opens, answers or chooses.'
    case 'off':
      return 'Off for this phone. Get told when a customer opens, answers or chooses.'
    case 'blocked':
      return `Blocked in your phone's settings. ${BLOCKED_HOW()}`
    case 'install':
      return INSTALL_HOW
    case 'unavailable':
      return 'Notifications are not available in this browser.'
    default:
      return 'Checking notifications…'
  }
}

export function NotificationsSetting() {
  // A build without the push key hides the feature entirely.
  if (!env.vapidPublicKey) return null
  return <NotificationsRow />
}

function NotificationsRow() {
  const id = useId()
  const state = usePushState()
  const on = useTurnOnPush()
  const off = useTurnOffPush()
  const current = on.isPending || off.isPending ? state.data : (state.data ?? undefined)
  const canSwitch = current === 'on' || current === 'off'
  const busy = on.isPending || off.isPending
  const failed = on.isError || off.isError
  return (
    <section aria-labelledby={`${id}-heading`} className="flex flex-col gap-2">
      <div className="flex min-h-12 items-center justify-between gap-3">
        <h2 id={`${id}-heading`} className="text-title font-medium">
          Notifications
        </h2>
        {canSwitch && (
          <button
            type="button"
            role="switch"
            aria-checked={current === 'on'}
            aria-labelledby={`${id}-heading`}
            aria-describedby={`${id}-state`}
            disabled={busy}
            onClick={() => (current === 'on' ? off.mutate() : on.mutate())}
            className={cn(
              'relative inline-flex h-8 w-14 shrink-0 items-center rounded-full border-2 transition-colors motion-reduce:transition-none',
              current === 'on' ? 'bg-panel border-panel' : 'border-edge bg-white',
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                'inline-block size-6 rounded-full transition-transform motion-reduce:transition-none',
                current === 'on' ? 'bg-on-panel translate-x-6' : 'bg-edge translate-x-0.5',
              )}
            />
          </button>
        )}
      </div>
      <p id={`${id}-state`} className="text-sm" aria-live="polite">
        {state.isError ? 'Could not check notifications. Try again later.' : stateLine(current)}
      </p>
      {failed && (
        <p role="alert" className="text-destructive text-sm">
          Could not change notifications. Check your signal and try again.
        </p>
      )}
    </section>
  )
}

const cardKey = (userId: string) => `q3.estimates.pushCardSeen.${userId}`

function cardSeen(userId: string): boolean {
  try {
    return localStorage.getItem(cardKey(userId)) === '1'
  } catch {
    return true
  }
}

function markCardSeen(userId: string) {
  try {
    localStorage.setItem(cardKey(userId), '1')
  } catch {
    // Best effort.
  }
}

/** Whether Home should offer the card: once, after the first send, only when he can turn it on. */
export function usePushCardDue(sentOne: boolean): boolean {
  const user = useUser()
  const [seen] = useState(() => cardSeen(user.id))
  const state = usePushState()
  return sentOne && !seen && state.data === 'off'
}

/** "Get told when a customer answers", with Turn on and Not now; never again after either. */
export function PushCard() {
  const user = useUser()
  const on = useTurnOnPush()
  const [done, setDone] = useState(false)
  if (done && !on.isError) return null
  return (
    <section aria-labelledby="push-card" className="bg-soft flex flex-col gap-2 rounded-md p-4">
      <h2 id="push-card" className="font-medium">
        Get told when a customer answers
      </h2>
      <p className="text-sm">
        A notification on this phone when a customer opens, answers or chooses.
      </p>
      {on.isError && (
        <p role="alert" className="text-destructive text-sm">
          Could not turn notifications on. You can try again in Your account.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          className="h-12 px-4"
          disabled={on.isPending}
          onClick={() => {
            markCardSeen(user.id)
            on.mutate(undefined, { onSettled: () => setDone(true) })
          }}
        >
          {on.isPending ? 'Turning on…' : 'Turn on'}
        </Button>
        <Button
          variant="ghost"
          className="h-12 px-4"
          onClick={() => {
            markCardSeen(user.id)
            setDone(true)
          }}
        >
          Not now
        </Button>
      </div>
    </section>
  )
}
