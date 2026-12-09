import { expect, test, type Page } from '@playwright/test'
import { GOOD_CODE, fakeBackend, newWorld, snap, type World } from './fake-backend'
import {
  fakeEstimates,
  newEstimatesWorld,
  seedRangeSend,
  type EstimatesWorld,
} from './fake-estimates'

/*
 * Round 19: push notifications: the setting, the Home card and the service worker.
 */

let world: World
let ew: EstimatesWorld

const BUSINESS = {
  owner_id: '00000000-0000-4000-8000-0000000000e1',
  name: 'Pat Sample Plumbing',
  logo_path: null,
  initials: 'PS',
  phone: '087 765 4321',
  email: 'pat@example.com',
  daily_rate_cents: 30000,
  company_cost_pct: 10,
  profit_pct: 20,
  range_pct: null,
  tax_mode: 'included',
  tax_rate_pct: null,
}

const draft = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  state: 'draft',
  customer_name: 'Aoife Byrne',
  customer_email: null,
  customer_phone: '087 123 4567',
  channel: 'whatsapp',
  draft: {
    title: 'Bathroom refit',
    jobAddress: null,
    inclusions: [
      { id: 'i1', text: 'Strip out the old suite', confirmed: true, source: 'trader' },
      { id: 'i2', text: 'Fit new suite and shower', confirmed: true, source: 'trader' },
    ],
    exclusions: [{ id: 'x1', text: 'Painting', confirmed: true, source: 'trader' }],
    exclusionsNoneSpecified: false,
    assumptions: [],
    customerSupplied: [],
    reviewFlags: [],
  },
  price_mode: 'single',
  detailed_inputs: {},
  single_inputs: { centralCents: 950000 },
  // No ± range: an options estimate does not need one.
  range_pct: null,
  tax_mode: null,
  tax_rate_pct: null,
  current_version_id: null,
  published_at: null,
  created_at: '2026-12-08T10:00:00Z',
  updated_at: '2026-12-08T10:00:00Z',
  ...over,
})

const A = '88888888-8888-4888-8888-888888888881'

test.beforeEach(async ({ page }) => {
  world = newWorld()
  world.business = { ...BUSINESS }
  ew = newEstimatesWorld()
  ew.profile = { ...ew.profile, trades: ['bathroom_fitter', 'plumber'] }
  await fakeBackend(page, world)
  await fakeEstimates(page, world, ew)
  await page.addInitScript(() => localStorage.setItem('q3.estimates.installHintSeen', '1'))
})

async function signIn(page: Page, email = 'pat@example.com') {
  await page.goto('/#/sign-in')
  await page.getByLabel('Email').fill(email)
  await page.getByRole('button', { name: 'Send code' }).click()
  await page.getByLabel('Six-digit code').fill(GOOD_CODE)
  await expect(page.getByRole('link', { name: 'New estimate' })).toBeVisible()
}

const settle = (page: Page) =>
  page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)))

/** The push APIs, stubbed in the page: Chromium here has no push service to subscribe with. */
async function stubPush(page: Page, permission: NotificationPermission = 'default') {
  await page.addInitScript((start) => {
    const state = { sub: null as unknown, permission: start, subscribed: 0 }
    ;(window as unknown as { __push: typeof state }).__push = state
    Object.defineProperty(Notification, 'permission', {
      get: () => state.permission,
      configurable: true,
    })
    Notification.requestPermission = () =>
      Promise.resolve((state.permission = state.permission === 'denied' ? 'denied' : 'granted'))
    const fakeSub = (endpoint: string) => ({
      endpoint,
      options: { applicationServerKey: null },
      unsubscribe: () => {
        state.sub = null
        return Promise.resolve(true)
      },
      toJSON: () => ({ endpoint, keys: { p256dh: 'p256-e2e', auth: 'auth-e2e' } }),
    })
    const reg = {
      pushManager: {
        getSubscription: () => Promise.resolve(state.sub),
        subscribe: () => {
          state.subscribed += 1
          state.sub = fakeSub(`https://fcm.googleapis.com/fcm/send/e2e-${state.subscribed}`)
          return Promise.resolve(state.sub)
        },
      },
    }
    Object.defineProperty(ServiceWorkerContainer.prototype, 'ready', {
      get: () => Promise.resolve(reg),
      configurable: true,
    })
  }, permission)
}

async function both(page: Page, name: string, full = false) {
  await settle(page)
  await snap(page, name, full)
  const size = page.viewportSize()
  await page.setViewportSize({ width: 360, height: 640 })
  await settle(page)
  await snap(page, `${name}-360`, full)
  if (size) await page.setViewportSize(size)
}

const notifications = (page: Page) => page.getByRole('switch', { name: 'Notifications' })

test('Your account: turn notifications on and off for this phone', async ({ page }) => {
  await stubPush(page)
  await signIn(page)
  await page.getByRole('link', { name: 'Your account', exact: true }).click()
  const toggle = notifications(page)
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await expect(
    page.getByText('Off for this phone. Get told when a customer opens, answers or chooses.'),
  ).toBeVisible()
  await both(page, 'account-off')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByText(/^On for this phone\./)).toBeVisible()
  expect(ew.pushCalls.at(-1)).toMatchObject({
    name: 'save',
    body: {
      p_endpoint: 'https://fcm.googleapis.com/fcm/send/e2e-1',
      p_p256dh: 'p256-e2e',
      p_auth: 'auth-e2e',
    },
  })
  expect(ew.pushRows).toHaveLength(1)
  await both(page, 'account-on')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  expect(ew.pushCalls.at(-1)).toMatchObject({
    name: 'remove',
    body: { p_endpoint: 'https://fcm.googleapis.com/fcm/send/e2e-1' },
  })
  expect(ew.pushRows).toHaveLength(0)
})

test('blocked in the phone settings: says how to unblock, no switch', async ({ page }) => {
  await stubPush(page, 'denied')
  await signIn(page)
  await page.getByRole('link', { name: 'Your account', exact: true }).click()
  await expect(page.getByText(/^Blocked in your phone's settings\. To allow them/)).toBeVisible()
  await expect(notifications(page)).toHaveCount(0)
  await both(page, 'account-blocked')
})

test('on load, a subscription the server lost is saved again quietly', async ({ page }) => {
  await stubPush(page, 'granted')
  await page.addInitScript(() => {
    const state = (window as unknown as { __push: { sub: unknown } }).__push
    state.sub = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/kept',
      options: { applicationServerKey: null },
      unsubscribe: () => Promise.resolve(true),
      toJSON: () => ({
        endpoint: 'https://fcm.googleapis.com/fcm/send/kept',
        keys: { p256dh: 'k', auth: 'a' },
      }),
    }
  })
  await signIn(page)
  await page.getByRole('link', { name: 'Your account', exact: true }).click()
  await expect(notifications(page)).toHaveAttribute('aria-checked', 'true')
  expect(ew.pushRows.map((r) => r.endpoint)).toEqual(['https://fcm.googleapis.com/fcm/send/kept'])
})

test.describe('an iPhone in a browser tab', () => {
  test.use({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
  })
  test('says how to add the app to the home screen instead of a switch', async ({ page }) => {
    await signIn(page)
    await page.getByRole('link', { name: 'Your account', exact: true }).click()
    await expect(
      page.getByText(/^On an iPhone, notifications work in the installed app\./),
    ).toBeVisible()
    await expect(notifications(page)).toHaveCount(0)
    await both(page, 'account-iphone-tab')
  })
})

test('Home, after the first send: the card once, then never again', async ({ page }) => {
  await stubPush(page)
  ew.estimates.push(draft(A, { range_pct: 10 }))
  seedRangeSend(ew, world, A)
  // Gone out to the customer (shared from the share step), not merely "Link created".
  Object.assign(ew.estimates[0]!, { state: 'shared' })
  await signIn(page)
  const card = page.getByRole('region', { name: 'Get told when a customer answers' })
  await expect(card).toBeVisible()
  await both(page, 'home-card')
  await card.getByRole('button', { name: 'Not now' }).click()
  await expect(card).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('link', { name: 'New estimate' })).toBeVisible()
  await expect(card).toHaveCount(0)
})

test('Home: no card while the only estimate is at Link created', async ({ page }) => {
  await stubPush(page)
  ew.estimates.push(draft(A, { range_pct: 10 }))
  seedRangeSend(ew, world, A)
  await signIn(page)
  await expect(page.getByText('Link created')).toBeVisible()
  await expect(page.getByRole('region', { name: 'Get told when a customer answers' })).toHaveCount(
    0,
  )
})

test('Home card: Turn on asks only after the tap, and saves', async ({ page }) => {
  await stubPush(page)
  ew.estimates.push(draft(A, { range_pct: 10 }))
  seedRangeSend(ew, world, A)
  // Gone out to the customer (shared from the share step), not merely "Link created".
  Object.assign(ew.estimates[0]!, { state: 'shared' })
  await signIn(page)
  expect(await page.evaluate(() => Notification.permission)).toBe('default')
  const card = page.getByRole('region', { name: 'Get told when a customer answers' })
  await card.getByRole('button', { name: 'Turn on' }).click()
  await expect(card).toHaveCount(0)
  expect(ew.pushRows).toHaveLength(1)
  // Never shown while it is already on.
  await page.reload()
  await expect(page.getByRole('link', { name: 'New estimate' })).toBeVisible()
  await expect(card).toHaveCount(0)
})

test.describe('the real service worker', () => {
  test.use({ serviceWorkers: 'allow' })
  test('shows a push and tells the open window', async ({ page, context }) => {
    await signIn(page)
    // The real worker from the build (no stubs here).
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
    await page.reload()
    await expect(page.getByRole('link', { name: 'New estimate' })).toBeVisible()
    await context.grantPermissions(['notifications'])
    await page.evaluate(() => {
      ;(window as unknown as { got: unknown[] }).got = []
      navigator.serviceWorker.addEventListener('message', (e) =>
        (window as unknown as { got: unknown[] }).got.push(e.data),
      )
    })
    const cdp = await context.newCDPSession(page)
    const registrations: { registrationId: string; scopeURL: string }[] = []
    cdp.on('ServiceWorker.workerRegistrationUpdated', (e) =>
      registrations.push(...(e.registrations as typeof registrations)),
    )
    await cdp.send('ServiceWorker.enable')
    await expect.poll(() => registrations.length).toBeGreaterThan(0)
    const origin = new URL(page.url()).origin
    await cdp.send('ServiceWorker.deliverPushMessage', {
      origin,
      registrationId: registrations[0]!.registrationId,
      data: JSON.stringify({
        title: 'Aoife chose Upgraded: €10,000',
        body: 'Bathroom refit',
        estimateId: A,
        url: `/#/estimates/${A}`,
        newer: 'field',
      }),
    })
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { got: unknown[] }).got))
      .toEqual([
        { type: 'q3-push', title: 'Aoife chose Upgraded: €10,000', url: `/#/estimates/${A}` },
      ])
    // Headless Chromium keeps no notification list to read back (getNotifications is empty);
    // the notification itself is proven on a phone, not here.
  })
})
