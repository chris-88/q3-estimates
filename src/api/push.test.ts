import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { stubFetch } from '@/test/fake-backend'

vi.mock('@/lib/env', () => ({
  env: {
    supabaseUrl: 'http://127.0.0.1:54321',
    supabaseAnonKey: 'test',
    vapidPublicKey: 'BAECAw', // 4 bytes: 4, 1, 2, 3
    production: true,
  },
}))

const KEY = new Uint8Array([4, 1, 2, 3]).buffer

type Sub = {
  endpoint: string
  options: { applicationServerKey: ArrayBuffer }
  unsubscribe: () => Promise<boolean>
  toJSON: () => unknown
}

function fakeSub(endpoint: string, key: ArrayBuffer = KEY): Sub {
  return {
    endpoint,
    options: { applicationServerKey: key },
    unsubscribe: vi.fn(() => Promise.resolve(true)),
    toJSON: () => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } }),
  }
}

let current: Sub | null
let permission: NotificationPermission
const subscribe = vi.fn(() =>
  Promise.resolve((current = fakeSub('https://fcm.googleapis.com/new'))),
)

beforeEach(() => {
  current = null
  permission = 'default'
  localStorage.clear()
  subscribe.mockClear()
  Object.defineProperty(window, 'PushManager', {
    value: function PushManager() {},
    configurable: true,
  })
  vi.stubGlobal('Notification', {
    get permission() {
      return permission
    },
    requestPermission: vi.fn(() => Promise.resolve((permission = 'granted'))),
  })
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      ready: Promise.resolve({
        pushManager: { getSubscription: () => Promise.resolve(current), subscribe },
      }),
    },
  })
})

afterEach(() => vi.unstubAllGlobals())

async function load() {
  vi.resetModules()
  return await import('@/api/push')
}

describe('push on this phone (round 19)', () => {
  it('is off with no subscription, and blocked when denied', async () => {
    stubFetch(() => ({ json: [] }))
    const { readPushState } = await load()
    expect(await readPushState()).toBe('off')
    permission = 'denied'
    expect(await readPushState()).toBe('blocked')
  })

  it('is on when this browser has a subscription the server holds', async () => {
    current = fakeSub('https://fcm.googleapis.com/a')
    permission = 'granted'
    stubFetch(({ path }) =>
      path.includes('push_subscriptions') ? { json: [{ endpoint: current?.endpoint }] } : undefined,
    )
    const { readPushState } = await load()
    expect(await readPushState()).toBe('on')
  })

  it('saves again quietly a subscription the server lost', async () => {
    current = fakeSub('https://fcm.googleapis.com/a')
    permission = 'granted'
    const calls = stubFetch(({ path }) => {
      if (path.includes('push_subscriptions')) return { json: [] }
      if (path.includes('save_push_subscription')) return { json: 'id' }
    })
    const { readPushState } = await load()
    expect(await readPushState()).toBe('on')
    expect(calls.find((c) => c.path.includes('save_push_subscription'))?.body).toMatchObject({
      p_endpoint: 'https://fcm.googleapis.com/a',
      p_p256dh: 'p',
      p_auth: 'a',
    })
  })

  it('replaces a subscription made with another key, and remakes one the browser dropped', async () => {
    current = fakeSub('https://fcm.googleapis.com/old', new Uint8Array([9, 9]).buffer)
    permission = 'granted'
    localStorage.setItem('q3.estimates.pushOn', '1')
    const calls = stubFetch(({ path }) => {
      if (path.includes('push_subscriptions'))
        return { json: [{ endpoint: 'https://fcm.googleapis.com/new' }] }
      return { json: 1 }
    })
    const { readPushState } = await load()
    expect(await readPushState()).toBe('on')
    expect(calls.some((c) => c.path.includes('remove_push_subscription'))).toBe(true)
    expect(subscribe).toHaveBeenCalledTimes(1)

    // Expired: no subscription in the browser, but he had it on here.
    current = null
    subscribe.mockClear()
    expect(await readPushState()).toBe('on')
    expect(subscribe).toHaveBeenCalledTimes(1)
  })

  it('on an iPhone in a browser tab, says to install the app instead', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15',
    )
    const { readPushState } = await load()
    expect(await readPushState()).toBe('install')
  })
})
