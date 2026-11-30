// The installed app: register the service worker (dist/sw.js, written by scripts/pwa-files.cjs
// after the build) and pick up new deploys.
//
// Updates: a new worker installs and takes over at once (skipWaiting + clients.claim); the open
// page then reloads so it never runs old code against new files. If a deploy removed a chunk the
// old page still needs, the page reloads instead of going blank (vite:preloadError).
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

  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
  const hadController = Boolean(navigator.serviceWorker.controller)
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // The first install claiming the page is not an update.
    if (hadController) window.location.reload()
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
