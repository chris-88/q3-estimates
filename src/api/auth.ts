import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { Session } from '@supabase/supabase-js'
import { z } from 'zod'
import { supabase } from '@/lib/supabase'

export type SessionState = { status: 'loading' } | { status: 'ready'; session: Session | null }

/** The current session, kept in step with sign-in, sign-out and token refresh. */
export function useSession(): SessionState {
  const [state, setState] = useState<SessionState>({ status: 'loading' })
  useEffect(() => {
    let active = true
    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (active) setState({ status: 'ready', session: data.session })
      })
      .catch(() => {
        if (active) setState({ status: 'ready', session: null })
      })
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      if (active) setState({ status: 'ready', session })
    })
    return () => {
      active = false
      data.subscription.unsubscribe()
    }
  }, [])
  return state
}

export const emailSchema = z.object({
  email: z.string().trim().pipe(z.email('Enter your email address, like you@example.com.')),
})

export const CODE_LENGTH = 6
export const codeSchema = z.object({
  code: z
    .string()
    .transform((v) => v.replace(/\s/g, ''))
    .pipe(z.string().regex(/^\d{6}$/, 'Enter the six-digit code from the email.')),
})

/** Emails a six-digit code. Anyone can register: a new address gets an account. */
export function useSendCode() {
  return useMutation({
    mutationFn: async (email: string) => {
      const { error } = await supabase.auth.signInWithOtp({
        email,
        options: { shouldCreateUser: true },
      })
      if (error) throw error
    },
  })
}

export function useVerifyCode() {
  return useMutation({
    mutationFn: async ({ email, code }: { email: string; code: string }) => {
      signOutIntent.onPurpose = false
      const { error } = await supabase.auth.verifyOtp({ email, token: code, type: 'email' })
      if (error) throw error
    },
  })
}

/**
 * Set while the trader signs out on purpose, so the signed-in screens hand over to the landing
 * page rather than to sign-in (which is where a lost or expired session goes).
 */
const signOutIntent = { onPurpose: false }

/** Whether the last session ended by the trader signing out. Cleared by the next sign-in. */
export function signedOutOnPurpose(): boolean {
  return signOutIntent.onPurpose
}

export function useSignOut() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      signOutIntent.onPurpose = true
      // Local scope: signing out here never signs the trader out on their other phone.
      const { error } = await supabase.auth.signOut({ scope: 'local' })
      if (error) {
        signOutIntent.onPurpose = false
        throw error
      }
    },
    onSettled: () => queryClient.clear(),
  })
}
