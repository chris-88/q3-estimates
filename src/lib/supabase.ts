import { createClient } from '@supabase/supabase-js'
import { env } from './env'

// Sign-in is by emailed code only, so there are no tokens in the URL to pick up (and with the
// hash router a URL fragment is a route). The session lives in localStorage, so it survives
// closing and reopening the installed app; the client refreshes it as it nears expiry.
export const supabase = createClient(env.supabaseUrl, env.supabaseAnonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
    storageKey: 'q3-estimates-auth',
  },
})
