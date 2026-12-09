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

let world: World
let ew: EstimatesWorld

test.beforeEach(async ({ page }) => {
  world = newWorld()
  world.business = {
    owner_id: '00000000-0000-4000-8000-0000000000e1',
    name: 'Murphy Plastering',
    logo_path: null,
    initials: 'MP',
    phone: null,
    email: 'office@example.com',
    daily_rate_cents: 30000,
    company_cost_pct: 10,
    profit_pct: 20,
    range_pct: 10,
    tax_mode: 'included',
    tax_rate_pct: null,
  }
  ew = newEstimatesWorld()
  await fakeBackend(page, world)
  await fakeEstimates(page, world, ew)
})

async function signIn(page: Page) {
  await page.goto('/#/sign-in')
  await page.getByLabel('Email').fill('trader@example.com')
  await page.getByRole('button', { name: 'Send code' }).click()
  await page.getByLabel('Six-digit code').fill(GOOD_CODE)
  await expect(page.getByRole('heading', { name: 'Murphy Plastering' })).toBeVisible()
}

test('credits with payments off: top-ups open soon, nothing dead left on screen', async ({
  page,
}) => {
  ew.credits.availableMicros = 2_500_000
  ew.credits.salesConfigured = true
  ew.credits.ledger.push({
    id: 1,
    event_type: 'adjustment',
    amount_micros: 2_500_000,
    version_id: null,
    created_at: '2026-11-30T10:00:00Z',
  })
  await signIn(page)
  // Round 19: the ring beside the account button: 3 free plus 2 the credit covers.
  const balance = page.getByRole('link', { name: '5 estimates left. Credit' })
  await expect(balance).toHaveText('5')
  await balance.click()

  await expect(page.getByRole('heading', { name: 'Credit' })).toBeVisible()
  // It leads with what he can do: the free estimates, then the balance.
  await expect(page.getByText('3 free estimates left', { exact: true })).toBeVisible()
  await expect(page.getByText('Balance €2.50: enough for 2 estimates')).toBeVisible()
  await expect(
    page.getByText(
      'Your first 3 estimates are free. After that, €1 per estimate, charged only when your customer opens it. Put €10 in and we add €10: that is 20 estimates. No subscription.',
    ),
  ).toBeVisible()
  await expect(page.getByText('Adjustment')).toBeVisible()
  await expect(page.getByText(/10 an hour and 30 a day/)).toBeVisible()
  await expect(page.getByText(/usage|token/i)).toHaveCount(0)
  // Sales on per the server: the button shows; a checkout that says otherwise still hides it.
  ew.credits.salesConfigured = false
  await page.getByRole('button', { name: 'Add €10' }).click()
  await expect(page.getByText('Top-ups open soon. Nothing has been charged.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Add €10' })).toHaveCount(0)
  await expectNoSidewaysScroll(page)
  await snap(page, '20-credits')

  // Back from Stripe: a message, then the summary is polled; the page itself adds nothing.
  await page.goto('/#/credits?checkout=success')
  await expect(page.getByText('Payment received. Your balance updates in a moment.')).toBeVisible()
  await expect(page.getByText('Balance €2.50: enough for 2 estimates')).toBeVisible()
  ew.credits.availableMicros = 22_500_000
  await expect(page.getByText('Balance €22.50: enough for 22 estimates')).toBeVisible({
    timeout: 8000,
  })
  await page.goto('/#/credits?checkout=cancelled')
  await expect(page.getByText('Payment cancelled. Nothing was charged.')).toBeVisible()
})

test('not enough credit: to Credits and back without losing the estimate', async ({ page }) => {
  ew.aiConfigured = true
  ew.credits.freeRemaining = 0
  ew.credits.availableMicros = 500_000
  await signIn(page)
  await page.getByRole('link', { name: 'New estimate' }).click()
  await page.getByLabel('The job').fill('Bathroom refit for Aoife in Phibsboro.')
  await page.getByRole('button', { name: 'Read my notes' }).click()

  await expect(page.getByRole('checkbox', { name: /^Keep line/ }).first()).toBeVisible()
  await expect(page.getByText(/usage/i)).toHaveCount(0)
  for (const box of await page.getByRole('checkbox', { name: /^Keep line/ }).all())
    await box.check()
  await page.getByRole('button', { name: 'Use Materials €1,200.00' }).click()
  await page.getByRole('button', { name: 'Use 5 days' }).click()
  await page.getByRole('radio', { name: /Another way/ }).check()
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Check and send' }).click()

  await expect(
    page.getByText('This estimate: €1.00, charged when your customer opens it. Available: €0.50.'),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'Yes, create the link' })).toHaveCount(0)
  await page.getByRole('link', { name: 'Add credit' }).click()
  await expect(page.getByRole('heading', { name: 'Credit' })).toBeVisible()

  ew.credits.availableMicros = 20_000_000
  await page.getByRole('link', { name: 'Back to your estimate' }).click()
  await expect(page.getByRole('heading', { name: 'Bathroom refit' })).toBeVisible()
  await expect(
    page.getByText('This estimate: €1.00, charged when your customer opens it. Available: €20.00.'),
  ).toBeVisible()
  await expectNoSidewaysScroll(page)
  await page.getByRole('heading', { name: /^Send / }).evaluate((el) => el.scrollIntoView())
  await snap(page, '31-send-charge', false)
  await page.getByRole('button', { name: 'Yes, create the link' }).click()
  await expect(page.getByRole('heading', { name: 'Your link is ready' })).toBeVisible()
  expect(ew.credits.reservedMicros).toBe(1_000_000)

  // The customer opens it: charged. A revision is then free.
  const url = await page.getByLabel('The link').inputValue()
  await page.goto(url)
  await page.getByRole('button', { name: 'View estimate' }).click()
  await expect(page.getByRole('heading', { name: 'Bathroom refit' })).toBeVisible()
  await page.goto('/#/home')
  await page.getByRole('link', { name: /Bathroom refit/ }).click()
  await page.getByRole('link', { name: 'Edit and send a revised version' }).click()
  await page.getByRole('button', { name: 'Check and send' }).click()
  await expect(page.getByText('Already paid for: sending this revision is free.')).toBeVisible()
  await page.getByRole('heading', { name: /^Send / }).evaluate((el) => el.scrollIntoView())
  await snap(page, '32-send-revision', false)
})

test('Credits catches up by itself while something is held, then stops asking', async ({
  page,
}) => {
  test.setTimeout(120_000)
  ew.credits.availableMicros = 29_990_000
  ew.credits.reservedMicros = 1_000_000
  await signIn(page)
  await page.getByRole('link', { name: /estimates left\. Credit$/ }).click()
  const held = page.getByText('€1.00 held for estimates sent but not opened yet.')
  await expect(held).toBeVisible()
  // The customer opens the estimate and the server settles; nothing is tapped here.
  ew.credits.reservedMicros = 0
  // One 20-second tick, with room for a busy test machine.
  await expect(held).toHaveCount(0, { timeout: 45_000 })
  const calls: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('credit_summary')) calls.push(request.url())
  })
  await page.waitForTimeout(22_000)
  expect(calls).toHaveLength(0)
})

test('a 402 from the server leads to Credits too', async ({ page }) => {
  ew.aiConfigured = true
  ew.credits.freeRemaining = 0
  ew.credits.availableMicros = 20_000_000
  await signIn(page)
  await page.getByRole('link', { name: 'New estimate' }).click()
  await page.getByLabel('The job').fill('Kitchen.')
  await page.getByRole('button', { name: 'Read my notes' }).click()
  await expect(page.getByRole('checkbox', { name: /^Keep line/ }).first()).toBeVisible()
  for (const box of await page.getByRole('checkbox', { name: /^Keep line/ }).all())
    await box.check()
  await page.getByRole('button', { name: 'Single price' }).click()
  await page.getByLabel(/^Your price/).fill('4000')
  await page.getByRole('radio', { name: /Another way/ }).check()
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Check and send' }).click()
  await expect(page.getByRole('button', { name: 'Yes, create the link' })).toBeVisible()
  ew.credits.refusePublish = true // spent elsewhere meanwhile
  await page.getByRole('button', { name: 'Yes, create the link' }).click()
  await expect(page.getByText(/does not cover this estimate/)).toBeVisible()
  await expect(page.getByRole('link', { name: 'Add credit' })).toBeVisible()
})

test('the first three estimates are free to send', async ({ page }) => {
  await signIn(page)
  await page.getByRole('link', { name: 'New estimate' }).click()
  await page.getByLabel('The job').fill('Kitchen.')
  await page.getByRole('button', { name: 'Read my notes' }).click()
  await page.getByLabel('Job title').fill('Kitchen')
  await page.getByLabel('Add a line, like Strip out the old suite').fill('Fit units')
  await page.getByLabel('Add a line, like Strip out the old suite').press('Enter')
  await page.getByRole('checkbox', { name: 'None specified' }).check()
  await page.getByRole('button', { name: 'Single price' }).click()
  await page.getByLabel(/^Your price/).fill('5000')
  await page.getByRole('radio', { name: /Another way/ }).check()
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Check and send' }).click()
  await expect(page.getByText('This is one of your 3 free estimates.')).toBeVisible()
  await page.getByRole('heading', { name: /^Send / }).evaluate((el) => el.scrollIntoView())
  await snap(page, '30-send-free', false)
  await page.getByRole('button', { name: 'Yes, create the link' }).click()
  await expect(page.getByRole('heading', { name: 'Your link is ready' })).toBeVisible()
  expect(ew.credits.freeRemaining).toBe(2)
})
