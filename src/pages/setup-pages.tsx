import { useState } from 'react'
import { Link, Navigate, useNavigate } from 'react-router'
import { useSignOut } from '@/api/auth'
import { useBusiness } from '@/api/business'
import { BusinessForm } from '@/components/business-form'
import { AppLayout } from '@/components/layout'
import { ErrorBlock, LoadingBlock } from '@/components/states'
import { Button } from '@/components/ui/button'
import { useHouseStatus } from '@/api/house'
import { savePicks } from '@/api/profile'
import {
  ProfilePicks,
  checkPicks,
  emptyPicks,
  picksToWrite,
  type PicksErrors,
} from '@/components/profile-picks'
import { businessErrorText, useSender, useUser } from '@/session'

/** First run: no business yet. Once there is one, this screen hands over to home. */
export function SetupPage() {
  const user = useUser()
  const navigate = useNavigate()
  const business = useBusiness(user.id)
  const house = useHouseStatus(user.id)
  const [picks, setPicks] = useState(emptyPicks)
  const [pickErrors, setPickErrors] = useState<PicksErrors>({})
  const [picksFailed, setPicksFailed] = useState(false)

  // The two quick picks are saved first; the business only once they are in.
  async function savePicksFirst(): Promise<boolean> {
    const found = checkPicks(picks)
    setPickErrors(found)
    if (found.trades || found.counties) return false
    setPicksFailed(false)
    try {
      await savePicks(user.id, picksToWrite(picks))
      return true
    } catch {
      setPicksFailed(true)
      return false
    }
  }

  // Q3 Interiors staff send as the house: no setup.
  if (house.data?.status === 'house') return <Navigate to="/home" replace />

  let body
  if (business.isPending) body = <LoadingBlock label="Loading your business" />
  else if (business.isError)
    body = (
      <ErrorBlock
        message={businessErrorText(business.error)}
        onRetry={() => void business.refetch()}
      />
    )
  else if (business.data !== null) return <Navigate to="/home" replace />
  else
    body = (
      <BusinessForm
        userId={user.id}
        business={null}
        submitLabel="Save"
        beforeSave={savePicksFirst}
        onInvalid={() => setPickErrors(checkPicks(picks))}
        afterName={
          <>
            <ProfilePicks
              value={picks}
              onChange={(next) => {
                setPicks(next)
                // Once errors are showing, they follow the answers.
                if (pickErrors.trades || pickErrors.counties) setPickErrors(checkPicks(next))
              }}
              errors={pickErrors}
            />
            {picksFailed && (
              <p role="alert" className="text-destructive">
                Could not save your trade and area. Check your signal and try again.
              </p>
            )}
          </>
        }
        onSaved={() => void navigate('/home', { replace: true })}
      />
    )

  return (
    <AppLayout settings={false}>
      <div className="flex flex-col gap-2 pt-2">
        <h1 className="text-section font-medium">Set up your business</h1>
        <p className="text-muted-foreground">
          This is what your customers see on every estimate. The name, your trade and where you work
          are needed now; you can change everything later in Settings.
        </p>
      </div>
      {body}
    </AppLayout>
  )
}

/** Settings: the same business form, and signing out. */
export function SettingsPage() {
  const user = useUser()
  const sender = useSender()
  const signOut = useSignOut()
  const [saved, setSaved] = useState(false)

  return (
    <AppLayout settings={false}>
      <div className="flex flex-col gap-2 pt-2">
        <h1 className="text-section font-medium">Settings</h1>
        <p className="text-muted-foreground">
          Signed in as <strong className="text-foreground">{user.email}</strong>
        </p>
      </div>
      {saved && (
        <output className="bg-soft block rounded-md p-3">
          Saved. New estimates use these details.
        </output>
      )}
      {sender.kind === 'house' ? (
        <section aria-labelledby="house-heading" className="flex flex-col gap-3">
          <h2 id="house-heading" className="text-title font-medium">
            Sending as {sender.house.name}
          </h2>
          <dl className="bg-soft grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-md p-4">
            <dt className="text-muted-foreground">Name</dt>
            <dd>{sender.house.name}</dd>
            <dt className="text-muted-foreground">Phone</dt>
            <dd>{sender.house.phone ?? 'Not set'}</dd>
            <dt className="text-muted-foreground">Email</dt>
            <dd className="break-all">{sender.house.email ?? 'Not set'}</dd>
            <dt className="text-muted-foreground">VAT</dt>
            <dd>VAT included</dd>
          </dl>
          <p className="text-muted-foreground text-sm">Managed in the Q3 staff console.</p>
        </section>
      ) : (
        <BusinessForm
          userId={user.id}
          business={sender.business}
          submitLabel="Save"
          onSaved={() => {
            setSaved(true)
            window.scrollTo({ top: 0 })
          }}
        />
      )}
      {sender.kind === 'business' && (
        <Link
          to="/settings/about"
          className="border-rule flex min-h-14 items-center justify-between rounded-md border px-4 font-medium"
        >
          About your business
          <span className="text-muted-foreground text-sm font-normal">Optional</span>
        </Link>
      )}
      {sender.kind === 'house' && sender.admin && (
        <Link
          to="/admin/traders"
          className="border-rule flex min-h-14 items-center rounded-md border px-4 font-medium"
        >
          Tradesmen list
        </Link>
      )}
      <section
        aria-labelledby="account-heading"
        className="border-rule flex flex-col gap-3 border-t pt-6"
      >
        <h2 id="account-heading" className="text-title font-medium">
          Account
        </h2>
        {signOut.isError && (
          <p role="alert" className="text-destructive">
            Could not sign out. Try again.
          </p>
        )}
        <Button
          variant="outline"
          className="h-12 w-full text-base"
          disabled={signOut.isPending}
          onClick={() => signOut.mutate()}
        >
          {signOut.isPending ? 'Signing out…' : 'Sign out'}
        </Button>
      </section>
    </AppLayout>
  )
}
