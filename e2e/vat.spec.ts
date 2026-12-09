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
 * Round 11b (Chris, 2026-12-08): "VAT included" adds VAT to a worked-out (detailed) price, at the
 * trader's rate or 13.5%; a single price is taken as already including it; "plus VAT" and "No VAT"
 * are unchanged. Every figure below comes from the pricing library through the screens.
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

const ID = '44444444-4444-4444-8444-444444444444'

/** A draft ready to send: €1,200 materials and 5 days at €300, 10% running costs, 20% profit. */
const draft = (over: Record<string, unknown> = {}) => ({
  id: ID,
  state: 'draft',
  customer_name: 'Aoife Byrne',
  customer_email: null,
  customer_phone: '087 123 4567',
  channel: 'whatsapp',
  draft: {
    title: 'Bathroom refit',
    jobAddress: null,
    inclusions: [{ id: 'i1', text: 'Strip out the old suite', confirmed: true, source: 'trader' }],
    exclusions: [],
    exclusionsNoneSpecified: true,
    assumptions: [],
    customerSupplied: [],
    reviewFlags: [],
  },
  price_mode: 'detailed',
  detailed_inputs: {
    materialsCents: 120000,
    labour: { kind: 'days', days: 5, dailyRateCents: 30000 },
    otherCostsCents: [],
    companyCostPct: 10,
    profitPct: 20,
  },
  single_inputs: { centralCents: 400000 },
  range_pct: 10,
  tax_mode: null,
  tax_rate_pct: null,
  current_version_id: null,
  published_at: null,
  created_at: '2026-12-08T10:00:00Z',
  updated_at: '2026-12-08T10:00:00Z',
  ...over,
})

test.beforeEach(async ({ page }) => {
  world = newWorld()
  world.business = { ...BUSINESS }
  ew = newEstimatesWorld()
  await fakeBackend(page, world)
  await fakeEstimates(page, world, ew)
  await page.addInitScript(() => localStorage.setItem('q3.estimates.installHintSeen', '1'))
})

async function signIn(page: Page, email = 'trader@example.com') {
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

const result = (page: Page) => page.getByRole('region', { name: 'Price result' })

test('detailed, VAT included: Before VAT, VAT at 13.5%, Total, and it sends at that range', async ({
  page,
}) => {
  ew.estimates.push(draft())
  await signIn(page)
  await page.goto(`/#/estimates/${ID}/edit`)
  const r = result(page)
  // €2,700 direct + 10% = €2,970; at 20% profit €3,712.50; VAT 13.5% €501.19; total €4,213.69.
  await expect(r).toContainText('Your price, including VAT€4,213.69')
  await expect(r).toContainText('Before VAT€3,712.50')
  await expect(r).toContainText('VAT at 13.5%€501.19')
  await expect(r).toContainText('Total€4,213.69')
  await expect(r).toContainText('Premium · +10.7%, €450 more€4,650')
  await r.scrollIntoViewIfNeeded()
  await settle(page)
  await snap(page, 'review-included', false)

  // The rate can be changed on this estimate: 23% here.
  await page.getByRole('button', { name: 'Change the VAT line' }).click()
  const rate = page.getByLabel('VAT rate (%)')
  await expect(rate).toHaveValue('13.5')
  await expect(page.getByText(/Check the rate for your work with your accountant/)).toBeVisible()
  // No range example on a tradesman's estimate (three options, round 15).
  await expect(page.getByText(/A job that works out at €4,000 before VAT reads/)).toHaveCount(0)
  await rate.fill('23')
  await expect(r).toContainText('VAT at 23%€853.88')
  await expect(r).toContainText('Total€4,566.38')
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  expect(ew.estimates[0]).toMatchObject({ tax_mode: 'included', tax_rate_pct: 23 })
  await rate.scrollIntoViewIfNeeded()
  await settle(page)
  await snap(page, 'review-included-rate', false)

  // Send: the three prices the screen showed, accepted first time.
  await expect(r).toContainText('Standard · your price€4,550')
  await page.getByRole('button', { name: 'Check and send' }).click()
  await expect(
    page.getByRole('heading', { name: 'Send €4,550 · €4,800 · €5,000, VAT included?' }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Yes, create the link' }).click()
  await expect(page.getByRole('heading', { name: 'Your link is ready' })).toBeVisible()
  expect(ew.publishCalls).toHaveLength(1)
})

test('single price, VAT included: nothing is added, and the field says so', async ({ page }) => {
  ew.estimates.push(draft({ price_mode: 'single' }))
  await signIn(page)
  await page.goto(`/#/estimates/${ID}/edit`)
  await expect(page.getByLabel('Your price, including VAT (€)')).toHaveValue('4000')
  const r = result(page)
  await expect(r).toContainText('Standard · your price€4,000')
  await expect(r).not.toContainText('Before VAT')
  await page.getByLabel('Your price, including VAT (€)').scrollIntoViewIfNeeded()
  await settle(page)
  await snap(page, 'review-single-included', false)
})

for (const [mode, rate, label] of [
  ['none', null, 'No VAT'],
  ['plus', 23, 'plus VAT at 23%'],
] as const) {
  test(`detailed, ${label}: unchanged, no VAT lines`, async ({ page }) => {
    ew.estimates.push(draft({ tax_mode: mode, tax_rate_pct: rate }))
    await signIn(page)
    await page.goto(`/#/estimates/${ID}/edit`)
    const r = result(page)
    await expect(r).toContainText('Your price€3,712.50')
    await expect(r).toContainText(label)
    await expect(r).not.toContainText(/Before VAT|Total/)
    await expect(page.getByLabel('Materials (€)')).toBeVisible()
  })
}

test('a house member: VAT lines whatever the draft says, and no price_changed on Send', async ({
  page,
}) => {
  ew.house = { name: 'Q3 Interiors', phone: '01 555 0100', email: 'bookings@example.com' }
  // A stale mode on a house draft: publish prices it "VAT included" anyway.
  ew.estimates.push(draft({ tax_mode: 'none' }))
  await signIn(page, 'staff@example.com')
  await page.goto(`/#/estimates/${ID}/edit`)
  const r = result(page)
  await expect(r).toContainText('VAT at 13.5%€501.19')
  await expect(r).toContainText('Total€4,213.69')
  await page.getByRole('button', { name: 'Check and send' }).click()
  await expect(
    page.getByRole('heading', { name: 'Send €3,800 – €4,650, VAT included?' }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Yes, create the link' }).click()
  await expect(page.getByRole('heading', { name: 'Your link is ready' })).toBeVisible()
  await expect(page.getByText(/worked out on our side/)).toHaveCount(0)
})

test('a version sent before VAT was added reads as before', async ({ page }) => {
  // Published before round 11: the version and its quote have no VAT fields.
  ew.estimates.push(
    draft({ state: 'shared', current_version_id: 'v-old', published_at: '2026-12-01T10:00:00Z' }),
  )
  ew.versions.push({
    id: 'v-old',
    estimate_id: ID,
    version_number: 1,
    lower_cents: 335000,
    upper_cents: 410000,
    created_at: '2026-12-01T10:00:00Z',
    quote: { centralCents: 371250, lowerCents: 335000, upperCents: 410000, breakdown: null },
  })
  await signIn(page)
  await expect(page.getByText('€3,350 – €4,100')).toBeVisible()
  await page.goto(`/#/estimates/${ID}`)
  await expect(page.getByText(/€3,350 – €4,100/)).toBeVisible()
  await expect(page.getByText(/Before VAT|VAT at/)).toHaveCount(0)
})

test('the pricing screen: the rate under Included, and an honest example', async ({ page }) => {
  await signIn(page)
  await page.goto('/#/account/pricing')
  await expect(page.getByRole('radio', { name: 'Included' })).toBeChecked()
  const rate = page.getByLabel('VAT rate (%)')
  await expect(rate).toHaveValue('13.5')
  await expect(
    page.getByText(
      /A job that works out at €4,000 before VAT: your customer sees €\S+ – €\S+, VAT included/,
    ),
  ).toBeVisible()
  await expect(page.getByText(/A job that works out at €4,000 before VAT reads/)).toBeVisible()
  await expectNoSidewaysScroll(page)
  await rate.scrollIntoViewIfNeeded()
  await settle(page)
  await snap(page, 'pricing-included', false)
  // Unchanged default: saved as null, so it follows the library.
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Saved. New estimates start with these figures.')).toBeVisible()
  expect(world.business).toMatchObject({ tax_mode: 'included', tax_rate_pct: null })
  await rate.fill('23')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Saved. New estimates start with these figures.')).toBeVisible()
  expect(world.business).toMatchObject({ tax_mode: 'included', tax_rate_pct: 23 })
  // Plus VAT is never prefilled from it.
  await page.getByRole('radio', { name: 'Plus VAT' }).check()
  await expect(page.getByLabel('VAT rate (%)')).toHaveValue('')
})
