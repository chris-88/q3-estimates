// The installed app: register the service worker (dist/sw.js, written by scripts/pwa-files.cjs
// after the build), pick up new deploys, and offer installing.
//
// Updates: a new worker installs and takes over at once (skipWaiting + clients.claim); the open
// page then reloads so it never runs old code against new files. While a form has unsaved changes
// the reload waits: `useUnsavedChanges` marks the form, the page shows a note, and the reload
// happens as soon as nothing is unsaved. If a deploy removed a chunk the old page still needs, the
// page reloads instead of going blank (vite:preloadError).
import { useEffect, useSyncExternalStore } from 'react'

type InstallPrompt = Event & {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: string }>
}

let installPrompt: InstallPrompt | null = null
let updateWaiting = false
const unsaved = new Set<symbol>()
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((l) => l())
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

let reload = () => window.location.reload()

/** Test seam: what "reload the page" does. */
export function setReloadForTests(fn: () => void) {
  reload = fn
}

/** A new version has taken over: reload now, or once nothing is left unsaved. */
export function updateArrived() {
  if (unsaved.size === 0) {
    reload()
    return
  }
  updateWaiting = true
  notify()
}

function markUnsaved(id: symbol, dirty: boolean) {
  if (dirty) unsaved.add(id)
  else unsaved.delete(id)
  if (updateWaiting && unsaved.size === 0) {
    updateWaiting = false
    notify()
    reload()
  }
}

/** Holds back an update reload while `dirty` is true. */
export function useUnsavedChanges(dirty: boolean) {
  useEffect(() => {
    const id = Symbol('form')
    markUnsaved(id, dirty)
    return () => markUnsaved(id, false)
  }, [dirty])
}

/** True while a new version waits for unsaved changes to be saved. */
export function useUpdateWaiting(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => updateWaiting,
    () => false,
  )
}

let started = false

export function startPwa() {
  if (started || typeof window === 'undefined') return
  started = true

  window.addEventListener('vite:preloadError', (event) => {
    // Avoid a loop: at most one reload a minute for a missing chunk.
    const key = 'q3.estimates.reloadedForChunk'
    try {
      const last = Number(window.sessionStorage.getItem(key) ?? 0)
      if (Date.now() - last < 60_000) return
      window.sessionStorage.setItem(key, String(Date.now()))
    } catch {
      // Storage blocked: still reload once.
    }
    event.preventDefault()
    window.location.reload()
  })

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault()
    installPrompt = event as InstallPrompt
    notify()
  })
  window.addEventListener('appinstalled', () => {
    installPrompt = null
    notify()
  })

  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
  const hadController = Boolean(navigator.serviceWorker.controller)
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // The first install claiming the page is not an update.
    if (hadController) updateArrived()
  })
  void navigator.serviceWorker
    .register('/sw.js')
    .then((registration) => {
      const check = () => void registration.update().catch(() => undefined)
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') check()
      })
      window.setInterval(check, 30 * 60_000)
    })
    .catch(() => undefined)
}

/** Running as the installed app (Android, desktop, or an iPhone home-screen app). */
export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false
  const ios = (window.navigator as Navigator & { standalone?: boolean }).standalone === true
  return ios || window.matchMedia?.('(display-mode: standalone)').matches === true
}

export function isIos(): boolean {
  if (typeof navigator === 'undefined') return false
  return (
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  )
}

export function isAndroid(): boolean {
  return typeof navigator !== 'undefined' && /Android/.test(navigator.userAgent)
}

/** The browser's own install prompt, where it offers one (Chrome on Android). */
export function useInstallPrompt(): { canPrompt: boolean; prompt: () => Promise<void> } {
  const available = useSyncExternalStore(
    subscribe,
    () => installPrompt !== null,
    () => false,
  )
  return {
    canPrompt: available,
    prompt: async () => {
      const p = installPrompt
      if (!p) return
      await p.prompt()
      await p.userChoice.catch(() => undefined)
      installPrompt = null
      notify()
    },
  }
}
