import { createContext, useContext, useEffect, type ReactNode } from 'react'
import { recordAttribution } from '@/api/profile'
import { forgetAttribution, readAttribution } from '@/lib/attribution'
import { Navigate, Outlet, useLocation, useOutletContext } from 'react-router'
import type { User } from '@supabase/supabase-js'
import { signedOutOnPurpose, useSession, type SessionState } from '@/api/auth'
import { useBusiness } from '@/api/business'
import { useHouseStatus } from '@/api/house'
import { HouseContext } from '@/house-context'
import type { Sender } from '@/lib/sender'
import { afterSignInPath, readEnquiryId, rememberPendingEnquiry } from '@/lib/sender'
import { AppLayout } from '@/components/layout'
import { ErrorBlock, LoadingBlock } from '@/components/states'
import { DataShapeError } from '@/lib/tolerant'

const SessionContext = createContext<SessionState>({ status: 'loading' })

export function SessionProvider({ children }: { children: ReactNode }) {
  const state = useSession()
  return <SessionContext.Provider value={state}>{children}</SessionContext.Provider>
}

export function useSessionState(): SessionState {
  return useContext(SessionContext)
}

/** The signed-in user. Only for screens under `RequireSignedIn`. */
export function useUser(): User {
  const state = useSessionState()
  if (state.status !== 'ready' || !state.session)
    throw new Error('useUser outside a signed-in route')
  return state.session.user
}

/** Signed out on a signed-in screen: keep an enquiry link for after sign-in, then go. */
function SignedOutRedirect() {
  const location = useLocation()
  const enquiry =
    location.pathname === '/new'
      ? readEnquiryId(new URLSearchParams(location.search).get('enquiry'))
      : null
  if (enquiry) {
    rememberPendingEnquiry(enquiry)
    return <Navigate to="/sign-in" replace />
  }
  return <Navigate to={signedOutOnPurpose() ? '/' : '/sign-in'} replace />
}

/** After the first sign-in in this tab, write where the sign-up came from (once; kept on failure). */
function SendAttribution() {
  useEffect(() => {
    const attribution = readAttribution()
    if (!attribution) return
    recordAttribution(attribution).then(forgetAttribution, () => undefined)
  }, [])
  return null
}

/** Signed-in screens. Signed out, the trader goes to the sign-in screen. */
export function RequireSignedIn() {
  const state = useSessionState()
  if (state.status === 'loading') {
    return (
      <AppLayout settings={false}>
        <LoadingBlock label="Opening Q3 Estimates" />
      </AppLayout>
    )
  }
  if (!state.session) return <SignedOutRedirect />
  return (
    <>
      <SendAttribution />
      <Outlet />
    </>
  )
}

/** Signed-out screens (landing, sign-in). Signed in, the trader goes straight home. */
export function SignedOutOnly({ children }: { children: ReactNode }) {
  const state = useSessionState()
  // The stored session is read in a moment; waiting avoids flashing the landing page at a
  // signed-in trader opening the installed app.
  if (state.status === 'loading') return null
  if (state.session) return <Navigate to={afterSignInPath()} replace />
  return <>{children}</>
}

export function businessErrorText(error: unknown): string {
  return error instanceof DataShapeError
    ? 'Your business details were saved by a newer version of Q3 Estimates. Reload the app to see them.'
    : 'Could not load your business details. Check your signal and try again.'
}

function Waiting({ label }: { label: string }) {
  return (
    <AppLayout settings={false}>
      <LoadingBlock label={label} />
    </AppLayout>
  )
}

/**
 * Screens that need a sender. House members (Q3 Interiors staff, per `house-status`) need no
 * business setup; everyone else goes to /setup until they have a business row that finished
 * onboarding. The sender is
 * handed down as outlet context. If `house-status` cannot be reached, a trader with a business
 * carries on as that business (the server decides house branding on publish anyway); without
 * one, the screen says so with Try again rather than sending staff to setup.
 */
export function RequireSender() {
  const user = useUser()
  const house = useHouseStatus(user.id)
  const business = useBusiness(user.id)
  if (house.isPending || business.isPending) return <Waiting label="Loading your account" />
  if (house.data?.status === 'house') {
    const sender: Sender = {
      kind: 'house',
      house: house.data.house,
      business: business.data ?? null,
      admin: house.data.admin === true,
    }
    return (
      <HouseContext.Provider value={true}>
        <Outlet context={sender} />
      </HouseContext.Provider>
    )
  }
  if (business.isError) {
    return (
      <AppLayout settings={false}>
        <ErrorBlock
          message={businessErrorText(business.error)}
          onRetry={() => void business.refetch()}
        />
      </AppLayout>
    )
  }
  if (business.data === null) {
    if (house.isError) {
      return (
        <AppLayout settings={false}>
          <ErrorBlock
            message="Could not check your account. Check your signal and try again."
            onRetry={() => void house.refetch()}
          />
        </AppLayout>
      )
    }
    return <Navigate to="/setup" replace />
  }
  // Onboarding not finished (null): back to the first unanswered question. A server without the
  // column (undefined) and every account from before onboarding (backfilled) count as done.
  if (business.data.setup_done_at === null) return <Navigate to="/setup" replace />
  const sender: Sender = { kind: 'business', business: business.data }
  return <Outlet context={sender} />
}

export function useSender(): Sender {
  return useOutletContext<Sender>()
}
