import { useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { Link, Navigate } from 'react-router'
import { useSignOut } from '@/api/auth'
import { useCreditSummary } from '@/api/credits'
import { balanceLine, freeLeftLine } from '@/lib/credits'
import type { CreditSummary } from '@/lib/estimate'
import type { BusinessRow } from '@/lib/business'
import { formatEuro } from '@/lib/pricing'
import { BusinessForm } from '@/components/business-form'
import { NotificationsSetting } from '@/components/notifications'
import { AppLayout } from '@/components/layout'
import { Button } from '@/components/ui/button'
import { useSender, useUser } from '@/session'

/** Old Settings links: pricing for traders, the account for house members. */
export function SettingsRedirect() {
  const sender = useSender()
  return <Navigate to={sender.kind === 'house' ? '/account' : '/account/pricing'} replace />
}

/** Your usual pricing: the year worked out, then what he can change. Pricing only. */
export function PricingPage() {
  const user = useUser()
  const sender = useSender()
  const [saved, setSaved] = useState(false)
  // Q3 Interiors staff have no pricing defaults of their own to set here.
  if (sender.kind === 'house') return <Navigate to="/account" replace />

  return (
    <AppLayout>
      <div className="flex flex-col gap-1 pt-2">
        <Link to="/account" className="inline-flex min-h-12 items-center underline">
          Back to your account
        </Link>
        {saved && (
          <output className="bg-soft block rounded-md p-3">
            Saved. New estimates start with these figures.
          </output>
        )}
      </div>
      <BusinessForm
        userId={user.id}
        business={sender.business}
        submitLabel="Save"
        sections={{ identity: false, logo: false, pricing: true }}
        onSaved={() => {
          setSaved(true)
          window.scrollTo({ top: 0 })
        }}
      />
    </AppLayout>
  )
}

/** Business details: name, logo or initials, phone and email (what customers see). */
export function BusinessDetailsPage() {
  const user = useUser()
  const sender = useSender()
  const [saved, setSaved] = useState(false)
  if (sender.kind === 'house') return <Navigate to="/account" replace />
  return (
    <AppLayout>
      <div className="flex flex-col gap-1 pt-2">
        <Link to="/account" className="inline-flex min-h-12 items-center underline">
          Back to your account
        </Link>
        <h1 className="text-section font-medium">Business details</h1>
      </div>
      {saved && <output className="bg-soft block rounded-md p-3">Saved.</output>}
      <BusinessForm
        userId={user.id}
        business={sender.business}
        submitLabel="Save"
        sections={{ identity: true, logo: true, pricing: false }}
        signInEmail={user.email ?? null}
        onSaved={() => {
          setSaved(true)
          window.scrollTo({ top: 0 })
        }}
      />
    </AppLayout>
  )
}

/** Free estimates left while there are any, the balance once it is above nothing. */
function creditRowNote(summary: CreditSummary): string {
  const free = summary.freeDraftsRemaining > 0 ? freeLeftLine(summary) : null
  const balance = summary.availableMicros > 0 || !free ? balanceLine(summary) : null
  return [free, balance].filter(Boolean).join(' · ')
}

/** "€600 a day · ± 10%", or "Not set". */
export function pricingNote(business: BusinessRow): string {
  const parts = [
    business.daily_rate_cents !== null
      ? `${formatEuro(business.daily_rate_cents).replace(/\.00$/, '')} a day`
      : null,
    business.range_pct !== null ? `± ${business.range_pct}%` : null,
  ].filter(Boolean)
  return parts.length ? parts.join(' · ') : 'Not set'
}

function AccountLink({ to, children, note }: { to: string; children: ReactNode; note?: string }) {
  return (
    <li>
      <Link
        to={to}
        className="flex min-h-14 items-center justify-between gap-3 px-4 py-2 font-medium"
      >
        <span className="flex flex-col">
          {children}
          {note && <span className="text-muted-foreground text-sm font-normal">{note}</span>}
        </span>
        <ChevronRight aria-hidden="true" className="size-5 shrink-0" />
      </Link>
    </li>
  )
}

/** The account, behind the user icon: who you are and how you appear, and signing out. */
export function AccountPage() {
  const user = useUser()
  const sender = useSender()
  const signOut = useSignOut()
  const summary = useCreditSummary({ enabled: sender.kind === 'business' })
  const creditNote = summary.data ? creditRowNote(summary.data) : undefined
  return (
    <AppLayout>
      <div className="flex flex-col gap-1 pt-2">
        <h1 className="text-section font-medium">Your account</h1>
        <p className="text-muted-foreground break-all">{user.email}</p>
      </div>
      {sender.kind === 'house' ? (
        <section aria-labelledby="house-heading" className="flex flex-col gap-2">
          <h2 id="house-heading" className="text-title font-medium">
            Sending as {sender.house.name}
          </h2>
          <p className="text-sm">
            {[sender.house.phone, sender.house.email].filter(Boolean).join(' · ') ||
              'No contact details set'}
            {' · VAT included'}
          </p>
          <p className="text-muted-foreground text-sm">Managed in the Q3 staff console.</p>
        </section>
      ) : null}
      {(sender.kind === 'business' || sender.admin) && (
        <ul className="divide-rule border-rule divide-y rounded-md border">
          {sender.kind === 'business' && (
            <>
              <AccountLink to="/credits" note={creditNote}>
                Credit
              </AccountLink>
              <AccountLink to="/account/pricing" note={pricingNote(sender.business)}>
                Your usual pricing
              </AccountLink>
              <AccountLink to="/account/business" note={sender.business.name}>
                Business details
              </AccountLink>
              <AccountLink to="/settings/about" note="Optional">
                About your business
              </AccountLink>
            </>
          )}
          {sender.kind === 'house' && sender.admin && (
            <AccountLink to="/admin/traders">Tradesmen list</AccountLink>
          )}
        </ul>
      )}
      <NotificationsSetting />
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
    </AppLayout>
  )
}
