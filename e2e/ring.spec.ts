import { expect, test, type Page } from '@playwright/test'
import {
  GOOD_CODE,
  expectNoSidewaysScroll,
  fakeBackend,
  newWorld,
  snap,
  type World,
} from './fake-backend'
import { fakeEstimates, newEstimatesWorld, type EstimatesWorld } from './fake-estimates'

/*
 * Round 19: the credit ring beside the account button (Chris, 2026-12-09).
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
  page.evaluate(() =>
    Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))),
  )

const SHOTS = 'ring'

async function both(page: Page, name: string) {
  const header = page.getByRole('banner')
  await settle(page)
  await snap(page, `${SHOTS}-${name}`, false)
  const size = page.viewportSize()
  await page.setViewportSize({ width: 360, height: 640 })
  await settle(page)
  await snap(page, `${SHOTS}-${name}-360`, false)
  if (size) await page.setViewportSize(size)
  return header
}

const ring = (page: Page) => page.getByRole('link', { name: /estimates? left\. Credit$/ })

for (const [name, setup, label, number, tone] of [
  [
    'full-green',
    () => {
      ew.credits.freeRemaining = 3
      ew.credits.availableMicros = 0
      ew.credits.lastTopUp = null
    },
    '3 estimates left. Credit',
    '3',
    'green',
  ],
  [
    'amber-half',
    () => {
      ew.credits.freeRemaining = 0
      ew.credits.availableMicros = 10_000_000
      ew.credits.lastTopUp = { at: '2026-12-01T10:00:00Z', estimatesCoveredAfter: 20 }
    },
    '10 estimates left. Credit',
    '10',
    'amber',
  ],
  [
    'red-2',
    () => {
      ew.credits.freeRemaining = 0
      ew.credits.availableMicros = 2_000_000
      ew.credits.lastTopUp = { at: '2026-12-01T10:00:00Z', estimatesCoveredAfter: 20 }
    },
    '2 estimates left. Credit',
    '2',
    'red',
  ],
  [
    'zero',
    () => {
      ew.credits.freeRemaining = 0
      ew.credits.availableMicros = 0
      ew.credits.lastTopUp = { at: '2026-12-01T10:00:00Z', estimatesCoveredAfter: 20 }
    },
    '0 estimates left. Credit',
    '0',
    'red',
  ],
  [
    'three-digits',
    () => {
      ew.credits.freeRemaining = 0
      ew.credits.availableMicros = 120_000_000
      ew.credits.lastTopUp = { at: '2026-12-01T10:00:00Z', estimatesCoveredAfter: 150 }
    },
    '120 estimates left. Credit',
    '120',
    'green',
  ],
] as const) {
  test(`the credit ring: ${name}`, async ({ page }) => {
    setup()
    await signIn(page)
    const r = ring(page)
    await expect(r).toHaveAccessibleName(label)
    await expect(r).toHaveText(number)
    await expect(r).toHaveAttribute('data-tone', tone)
    // Beside the account button, the same size.
    const box = await r.boundingBox()
    const account = await page
      .getByRole('link', { name: 'Your account', exact: true })
      .boundingBox()
    expect(box?.width).toBe(account?.width)
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(account?.x ?? 0)
    // The Home box is gone.
    await expect(page.getByText(/enough for \d+$/)).toHaveCount(0)
    await expectNoSidewaysScroll(page)
    await both(page, name)
    if (name === 'zero') {
      // The arc drawn is nothing, and the existing Add credit behaviour stays where it applies.
      const arc = page.locator('[data-tone] circle').nth(1)
      expect(await arc.getAttribute('stroke-dasharray')).toMatch(/^0 /)
    }
  })
}

test('the ring opens Credit, follows the count, and never shows for Q3 staff', async ({ page }) => {
  ew.credits.freeRemaining = 3
  await signIn(page)
  await ring(page).click()
  await expect(page.getByRole('heading', { name: 'Credit' })).toBeVisible()
  // Above the last top-up level (a bonus): simply full.
  ew.credits.freeRemaining = 0
  ew.credits.availableMicros = 30_000_000
  ew.credits.lastTopUp = { at: '2026-12-01T10:00:00Z', estimatesCoveredAfter: 20 }
  await page.goto('/#/home')
  await page.reload()
  await expect(ring(page)).toHaveText('30')
  await expect(ring(page)).toHaveAttribute('data-tone', 'green')
  const arc = page.locator('[data-tone] circle').nth(1)
  const [drawn, total] = ((await arc.getAttribute('stroke-dasharray')) ?? '').split(' ').map(Number)
  expect(drawn).toBeCloseTo(total ?? 0, 3)
})

test('house members have no ring', async ({ page }) => {
  ew.house = { name: 'Q3 Interiors', phone: '01 555 0100', email: 'hello@example.com' }
  world.business = null
  await signIn(page)
  await expect(page.getByRole('banner').getByText('Q3 Interiors', { exact: true })).toBeVisible()
  await expect(ring(page)).toHaveCount(0)
})
