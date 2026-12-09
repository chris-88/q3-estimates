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
 * Round 11a (Chris, 2026-12-08): with no free estimates left and not enough credit for one,
 * "Add credit" takes the place of "New estimate", on Home and on /#/new.
 */

let world: World
let ew: EstimatesWorld

const BUSINESS = {
  owner_id: '00000000-0000-4000-8000-0000000000e1',
  name: 'Murphy Plastering',
  logo_path: null,
  initials: 'MP',
  phone: '087 123 4567',
  email: 'office@example.com',
  daily_rate_cents: 30000,
  company_cost_pct: 10,
  profit_pct: 20,
  range_pct: 10,
  tax_mode: 'included',
  tax_rate_pct: null,
}

const DRAFT = {
  id: '33333333-3333-4333-8333-333333333333',
  state: 'draft',
  customer_name: null,
  customer_email: null,
  customer_phone: null,
  channel: null,
  draft: { title: 'Kitchen refit' },
  price_mode: 'single',
  detailed_inputs: {},
  single_inputs: { centralCents: 100000 },
  range_pct: 10,
  tax_mode: null,
  tax_rate_pct: null,
  current_version_id: null,
  published_at: null,
  created_at: '2026-12-07T10:00:00Z',
  updated_at: '2026-12-07T10:00:00Z',
}

test.beforeEach(async ({ page }) => {
  world = newWorld()
  world.business = { ...BUSINESS }
  ew = newEstimatesWorld()
  // The free ones are used and there is no credit; top-ups are on.
  ew.credits.freeRemaining = 0
  ew.credits.availableMicros = 0
  ew.credits.salesConfigured = true
  ew.estimates.push({ ...DRAFT })
  await fakeBackend(page, world)
  await fakeEstimates(page, world, ew)
  // Seen before on this phone: the install card would sit under the main action otherwise.
  await page.addInitScript(() => localStorage.setItem('q3.estimates.installHintSeen', '1'))
})

async function signIn(page: Page) {
  await page.goto('/#/sign-in')
  await page.getByLabel('Email').fill('trader@example.com')
  await page.getByRole('button', { name: 'Send code' }).click()
  await page.getByLabel('Six-digit code').fill(GOOD_CODE)
  await expect(page.getByRole('heading', { name: 'Murphy Plastering' })).toBeVisible()
}

const settle = (page: Page) =>
  page.evaluate(() =>
    Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))),
  )

test('no free estimates and no credit: Add credit in place of New estimate', async ({ page }) => {
  await signIn(page)
  const add = page.getByRole('link', { name: 'Add credit' })
  await expect(add).toBeVisible()
  await expect(page.getByRole('link', { name: 'New estimate' })).toHaveCount(0)
  await expect(
    page.getByText('You have used your 3 free estimates. Add credit to write another.'),
  ).toBeVisible()
  await expect(page.getByText(/Tap the microphone/)).toHaveCount(0)
  await expect(add).toHaveAttribute('href', '#/credits')
  // History stays usable: the draft opens.
  await expect(page.getByText('Kitchen refit')).toBeVisible()
  await expectNoSidewaysScroll(page)
  await settle(page)
  await snap(page, 'home-add-credit', false)
  await page.getByText('Kitchen refit').click()
  await expect(page).toHaveURL(/#\/estimates\/.+\/edit$/)

  // /#/new opened directly, and the old addresses: the same prompt, the notes kept.
  await page.evaluate(() =>
    localStorage.setItem('q3.estimates.unsentNotes', 'Notes he wrote before'),
  )
  const notesBefore = await page.evaluate(() => JSON.stringify(localStorage))
  for (const path of ['/#/new', '/#/record', '/#/type']) {
    await page.goto(path)
    await expect(page.getByRole('link', { name: 'Add credit' })).toBeVisible()
    await expect(page.getByLabel('The job')).toHaveCount(0)
  }
  await settle(page)
  await snap(page, 'new-add-credit', false)
  expect(await page.evaluate(() => JSON.stringify(localStorage))).toBe(notesBefore)
  expect(await page.evaluate(() => localStorage.getItem('q3.estimates.unsentNotes'))).toBe(
    'Notes he wrote before',
  )
})

test('credit under the price of one: the out-of-credit line', async ({ page }) => {
  ew.credits.availableMicros = 500_000
  await signIn(page)
  await expect(
    page.getByText(
      'You do not have enough credit for another estimate. Add credit to write another.',
    ),
  ).toBeVisible()
})

for (const [name, setUp] of [
  ['free estimates left', () => void (ew.credits.freeRemaining = 1)],
  ['credit for one more', () => void (ew.credits.availableMicros = 1_000_000)],
  ['top-ups not on (no way to pay)', () => void (ew.credits.salesConfigured = false)],
  ['the summary failed', () => void (ew.credits.summaryFails = true)],
] as const) {
  test(`New estimate stays when ${name}`, async ({ page }) => {
    setUp()
    await signIn(page)
    await expect(page.getByRole('link', { name: 'New estimate' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Add credit' })).toHaveCount(0)
    await page.goto('/#/new')
    await expect(page.getByLabel('The job')).toBeVisible()
  })
}

test('a house member is never stopped', async ({ page }) => {
  ew.house = { name: 'Q3 Interiors', phone: '01 555 0100', email: 'bookings@example.com' }
  await page.goto('/#/sign-in')
  await page.getByLabel('Email').fill('staff@example.com')
  await page.getByRole('button', { name: 'Send code' }).click()
  await page.getByLabel('Six-digit code').fill(GOOD_CODE)
  await expect(page.getByRole('link', { name: 'New estimate' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Add credit' })).toHaveCount(0)
  await page.goto('/#/new')
  await expect(page.getByLabel('The job')).toBeVisible()
})

test('back from a top-up, New estimate returns without a reload', async ({ page }) => {
  await signIn(page)
  await page.getByRole('link', { name: 'Add credit' }).click()
  await expect(page.getByRole('heading', { name: 'Credit' })).toBeVisible()
  await page.getByRole('button', { name: 'Add €10' }).click()
  await expect(page.getByText('Payment received. Your balance updates in a moment.')).toBeVisible()
  // The payment lands a moment later; the page polls.
  ew.credits.availableMicros = 20_000_000
  await expect(page.getByText(/€20\.00: enough for 20 estimates/)).toBeVisible({ timeout: 8000 })
  await page.getByRole('link', { name: 'Back to home' }).click()
  await expect(page.getByRole('link', { name: 'New estimate' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Add credit' })).toHaveCount(0)
  await settle(page)
  await snap(page, 'home-after-top-up', false)
})
