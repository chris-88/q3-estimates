import { useState } from 'react'
import { Navigate, useNavigate } from 'react-router'
import { useSignOut } from '@/api/auth'
import { useBusiness } from '@/api/business'
import { BusinessForm } from '@/components/business-form'
import { AppLayout } from '@/components/layout'
import { ErrorBlock, LoadingBlock } from '@/components/states'
import { Button } from '@/components/ui/button'
import { businessErrorText, useBusinessRow, useUser } from '@/session'

/** First run: no business yet. Once there is one, this screen hands over to home. */
export function SetupPage() {
  const user = useUser()
  const navigate = useNavigate()
  const business = useBusiness(user.id)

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
        onSaved={() => void navigate('/home', { replace: true })}
      />
    )

  return (
    <AppLayout settings={false}>
      <div className="flex flex-col gap-2 pt-2">
        <h1 className="text-section font-medium">Set up your business</h1>
        <p className="text-muted-foreground">
          This is what your customers see on every estimate. Only the name is needed now; you can
          change everything later in Settings.
        </p>
      </div>
      {body}
    </AppLayout>
  )
}

/** Settings: the same business form, and signing out. */
export function SettingsPage() {
  const user = useUser()
  const business = useBusinessRow()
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
      <BusinessForm
        userId={user.id}
        business={business}
        submitLabel="Save"
        onSaved={() => {
          setSaved(true)
          window.scrollTo({ top: 0 })
        }}
      />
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
