import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { env } from '@/lib/env'
import { isIos, isStandalone } from '@/pwa'
import { supabase } from '@/lib/supabase'
import { toApiError } from './errors'

/*
 * Web push on this phone (round 19; vault `q3-estimates-push-brief` v1.1.0; docs/backend.md "Push
 * notifications"). "On" means this browser has a subscription and it is among his saved rows.
 * The permission prompt only ever follows his tap. On load a disagreement is fixed quietly: a
 * subscription the server lost is saved again, one made with another key is replaced, and one the
 * browser dropped (expired) is made again when he had turned it on here.
 */

export type PushState =
  | 'unavailable' // no push in this browser, or no key in this build
  | 'install' // an iPhone in a browser tab: install the app first
  | 'blocked' // denied in the phone's settings
  | 'off'
  | 'on'

const ON_HERE = 'q3.estimates.pushOn'

function onHere(): boolean {
  try {
    return localStorage.getItem(ON_HERE) === '1'
  } catch {
    return false
  }
}

function setOnHere(on: boolean) {
  try {
    if (on) localStorage.setItem(ON_HERE, '1')
    else localStorage.removeItem(ON_HERE)
  } catch {
    // Best effort.
  }
}

/** base64url (the VAPID key) to bytes. */
export function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const padded = base64url.replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4))
  const bytes = new Uint8Array(new ArrayBuffer(raw.length))
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i)
  return bytes
}

function sameKey(subscription: PushSubscription, key: Uint8Array): boolean {
  const own = subscription.options?.applicationServerKey
  if (!own) return true // a browser that does not say: trust it
  const a = new Uint8Array(own)
  return a.length === key.length && a.every((b, i) => b === key[i])
}

/** What this browser can do, before asking anything. */
export function pushSupport(): 'ok' | 'unavailable' | 'install' {
  const supported =
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  if (isIos() && !isStandalone()) return 'install'
  if (!env.vapidPublicKey || !env.production || !supported) return 'unavailable'
  return 'ok'
}

async function registration(): Promise<ServiceWorkerRegistration | null> {
  const ready = navigator.serviceWorker.ready
  const late = new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 8000))
  return Promise.race([ready, late])
}

async function savedEndpoints(): Promise<string[]> {
  const { data, error } = await supabase.from('push_subscriptions').select('endpoint')
  if (error) throw toApiError(error)
  return (data ?? []).flatMap((r: unknown) => {
    const e = (r as { endpoint?: unknown }).endpoint
    return typeof e === 'string' ? [e] : []
  })
}

async function save(subscription: PushSubscription) {
  const json = subscription.toJSON()
  const { error } = await supabase.rpc('save_push_subscription', {
    p_endpoint: json.endpoint,
    p_p256dh: json.keys?.p256dh,
    p_auth: json.keys?.auth,
    p_user_agent: navigator.userAgent.slice(0, 300),
  })
  if (error) throw toApiError(error)
}

async function remove(endpoint: string) {
  const { error } = await supabase.rpc('remove_push_subscription', { p_endpoint: endpoint })
  if (error) throw toApiError(error)
}

async function subscribe(reg: ServiceWorkerRegistration, key: Uint8Array<ArrayBuffer>) {
  return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
}

/** The state on this phone, fixing any disagreement with the server quietly. */
export async function readPushState(): Promise<PushState> {
  const support = pushSupport()
  if (support !== 'ok') return support
  if (Notification.permission === 'denied') return 'blocked'
  const reg = await registration()
  if (!reg) return 'unavailable'
  const key = keyBytes(env.vapidPublicKey ?? '')
  let sub = await reg.pushManager.getSubscription()
  const granted = Notification.permission === 'granted'
  // Made with another key (the server's key changed): replace it.
  if (sub && !sameKey(sub, key)) {
    await remove(sub.endpoint).catch(() => undefined)
    await sub.unsubscribe().catch(() => undefined)
    sub = granted && onHere() ? await subscribe(reg, key) : null
    if (sub) await save(sub)
  }
  // Dropped by the browser (expired) while he had it on here: make it again.
  if (!sub && granted && onHere()) {
    sub = await subscribe(reg, key)
    await save(sub)
  }
  if (!sub) return 'off'
  const saved = await savedEndpoints()
  if (!saved.includes(sub.endpoint)) {
    // The server lost it (removed as gone, or never saved): save it again when allowed.
    if (!granted) return 'off'
    await save(sub)
  }
  setOnHere(true)
  return 'on'
}

export const pushKey = ['push-state'] as const

export function usePushState() {
  return useQuery({
    queryKey: pushKey,
    queryFn: readPushState,
    staleTime: 60_000,
    retry: false,
  })
}

/** Turning on: the permission prompt (after his tap), then subscribe and save. */
export function useTurnOnPush() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (): Promise<PushState> => {
      const permission = await Notification.requestPermission()
      if (permission === 'denied') return 'blocked'
      if (permission !== 'granted') return 'off'
      const reg = await registration()
      if (!reg) throw new Error('no service worker')
      const sub = await subscribe(reg, keyBytes(env.vapidPublicKey ?? ''))
      await save(sub)
      setOnHere(true)
      return 'on'
    },
    onSuccess: (state) => queryClient.setQueryData(pushKey, state),
  })
}

/** Turning off: removed on the server, then unsubscribed here. */
export function useTurnOffPush() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (): Promise<PushState> => {
      const reg = await registration()
      const sub = reg ? await reg.pushManager.getSubscription() : null
      if (sub) {
        await remove(sub.endpoint)
        await sub.unsubscribe().catch(() => undefined)
      }
      setOnHere(false)
      return 'off'
    },
    onSuccess: (state) => queryClient.setQueryData(pushKey, state),
  })
}
