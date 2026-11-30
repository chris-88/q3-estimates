import { createContext, useContext, type ReactNode } from 'react'
import { Navigate, Outlet, useOutletContext } from 'react-router'
import type { User } from '@supabase/supabase-js'
import { signedOutOnPurpose, useSession, type SessionState } from '@/api/auth'
import { useBusiness } from '@/api/business'
import { AppLayout } from '@/components/layout'
import { ErrorBlock, LoadingBlock } from '@/components/states'
import type { BusinessRow } from '@/lib/business'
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
  if (!state.session) {
    return <Navigate to={signedOutOnPurpose() ? '/' : '/sign-in'} replace />
  }
  return <Outlet />
}

/** Signed-out screens (landing, sign-in). Signed in, the trader goes straight home. */
export function SignedOutOnly({ children }: { children: ReactNode }) {
  const state = useSessionState()
  // The stored session is read in a moment; waiting avoids flashing the landing page at a
  // signed-in trader opening the installed app.
  if (state.status === 'loading') return null
  if (state.session) return <Navigate to="/home" replace />
  return <>{children}</>
}

export function businessErrorText(error: unknown): string {
  return error instanceof DataShapeError
    ? 'Your business details were saved by a newer version of Q3 Estimates. Reload the app to see them.'
    : 'Could not load your business details. Check your signal and try again.'
}

/**
 * Screens that need the business set up. Before first setup the trader goes to /setup; the
 * business row is handed down as outlet context.
 */
export function RequireBusiness() {
  const user = useUser()
  const business = useBusiness(user.id)
  if (business.isPending) {
    return (
      <AppLayout settings={false}>
        <LoadingBlock label="Loading your business" />
      </AppLayout>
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
  if (business.data === null) return <Navigate to="/setup" replace />
  return <Outlet context={business.data satisfies BusinessRow} />
}

export function useBusinessRow(): BusinessRow {
  return useOutletContext<BusinessRow>()
}
