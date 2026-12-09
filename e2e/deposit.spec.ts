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
 * Round 16: the deposit on a three-options estimate is the tradesman's choice: a percentage by
 * slider (10 to start) or the cost of materials; none at 0%.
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
  // These cover the deposit sentences of rounds 15 to 18, as read without a payment plan
  // (older versions); plan.spec.ts covers the plan.
  ew.planless = true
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

async function sendFromCheck(page: Page, id: string): Promise<string> {
  await page.goto(`/#/estimates/${id}/send`)
  await page.getByRole('button', { name: 'Yes, create the link' }).click()
  await expect(page.getByRole('heading', { name: 'Your link is ready' })).toBeVisible()
  return (await page.getByLabel('The link').inputValue()).split('/').pop() ?? ''
}

async function view(page: Page, token: string) {
  await page.goto(`/#/e/${token}`)
  await page.reload()
  await page.getByRole('button', { name: 'View estimate' }).click()
}

const detailed = {
  price_mode: 'detailed',
  detailed_inputs: {
    materialsCents: 120000,
    labour: { kind: 'days', days: 5, dailyRateCents: 30000 },
    otherCostsCents: [],
    companyCostPct: 10,
    profitPct: 20,
  },
}

async function setDeposit(page: Page, pct: number) {
  const slider = page.getByRole('slider', { name: /percentage of the option chosen/i })
  await slider.fill(String(pct))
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

test('25% on a €9,500 job: the slider, the confirm, the customer, his next step', async ({
  page,
}) => {
  ew.estimates.push(draft(A))
  await signIn(page)
  await page.goto(`/#/estimates/${A}/edit`)
  const slider = page.getByRole('slider', { name: 'A percentage of the option chosen' })
  await expect(slider).toHaveValue('10')
  await expect(
    page.getByText('Deposit: Standard €950 · Upgraded €1,000 · Premium €1,045'),
  ).toBeVisible()
  // Single price: no materials choice.
  await expect(page.getByRole('radio', { name: 'The cost of materials' })).toHaveCount(0)
  await slider.fill('25')
  await expect(slider).toHaveAttribute(
    'aria-valuetext',
    '25 percent: Standard €2,375 · Upgraded €2,500 · Premium €2,612.50',
  )
  await expect(
    page.getByText('Deposit: Standard €2,375 · Upgraded €2,500 · Premium €2,612.50'),
  ).toBeVisible()
  await slider.scrollIntoViewIfNeeded()
  await expectNoSidewaysScroll(page)
  await both(page, 'editor-deposit-25')

  await page.goto(`/#/estimates/${A}/send`)
  await expect(page.getByText('Deposit: 25% of the option chosen.')).toBeVisible()
  await expect(
    page.getByText(/straight away, with a 25% deposit to get a start date\./),
  ).toBeVisible()
  await both(page, 'send-deposit-25', true)
  await page.getByRole('button', { name: 'Yes, create the link' }).click()
  await expect(page.getByRole('heading', { name: 'Your link is ready' })).toBeVisible()
  expect(ew.publishCalls[0]).toMatchObject({ deposit: { mode: 'percent', pct: 25 } })
  const token = (await page.getByLabel('The link').inputValue()).split('/').pop() ?? ''

  await view(page, token)
  await page.getByRole('button', { name: 'Choose Upgraded' }).click()
  await expect(
    page.locator('strong', { hasText: 'A 25% deposit of €2,500 is required to get a start date.' }),
  ).toBeVisible()
  await both(page, 'customer-confirm-25')
  await page.getByRole('button', { name: 'Send: I choose Upgraded' }).click()
  await expect(
    page.getByText(/^Pay the 25% deposit of €2,500 to Pat Sample Plumbing\./),
  ).toBeVisible()
  await view(page, token)
  await expect(page.getByRole('region', { name: 'Quote: Upgraded' })).toBeVisible()
  await expect(page.getByText(/^Pay the 25% deposit of €2,500 to/)).toBeVisible()
  await both(page, 'customer-reopened-25', true)

  await page.goto('/#/home')
  const card = page.getByRole('region', { name: /chose Upgraded for Bathroom refit/ })
  await expect(card).toContainText(
    'Next: ring to take the 25% deposit (€2,500) and agree a start date.',
  )
  await card.getByRole('link').click()
  await expect(
    page.getByText('Next: ring to take the 25% deposit (€2,500) and agree a start date.'),
  ).toBeVisible()
  await both(page, 'job-deposit-25')

  // A revised version starts from the rule the last one went out with.
  await page.goto(`/#/estimates/${A}/edit`)
  await expect(page.getByRole('slider', { name: 'A percentage of the option chosen' })).toHaveValue(
    '25',
  )
})

test('the cost of materials on a detailed job: one amount, never the word to the customer', async ({
  page,
}) => {
  ew.estimates.push(draft(A, detailed))
  await signIn(page)
  await page.goto(`/#/estimates/${A}/edit`)
  await page.getByRole('radio', { name: 'The cost of materials' }).check()
  await expect(page.getByText(/^Deposit: €1,200 on whichever option is chosen\./)).toBeVisible()
  await expect(page.getByRole('slider', { name: /percentage/i })).toHaveCount(0)
  await page.getByText(/^Deposit: €1,200/).scrollIntoViewIfNeeded()
  await both(page, 'editor-deposit-materials')
  await page.goto(`/#/estimates/${A}/send`)
  await expect(page.getByText(/^Deposit: the cost of materials, €1,200/)).toBeVisible()
  await page.getByRole('button', { name: 'Yes, create the link' }).click()
  await expect(page.getByRole('heading', { name: 'Your link is ready' })).toBeVisible()
  expect(ew.publishCalls[0]).toMatchObject({ deposit: { mode: 'materials' } })
  const token = (await page.getByLabel('The link').inputValue()).split('/').pop() ?? ''

  await view(page, token)
  await page.getByRole('button', { name: 'Choose Premium' }).click()
  await expect(
    page.locator('strong', { hasText: 'A deposit of €1,200 is required to get a start date.' }),
  ).toBeVisible()
  await expect(page.locator('main')).not.toContainText(/material/i)
  await both(page, 'customer-confirm-materials')
  await page.getByRole('button', { name: 'Send: I choose Premium' }).click()
  await expect(page.getByText(/^Pay the deposit of €1,200 to Pat Sample Plumbing\./)).toBeVisible()
  await expect(page.locator('main')).not.toContainText(/material/i)
  await page.goto('/#/home')
  await expect(page.getByRole('region', { name: /chose Premium for/ })).toContainText(
    'Next: ring to take the deposit (€1,200) and agree a start date.',
  )
})

test('no deposit at 0%: the sentence goes everywhere', async ({ page }) => {
  ew.estimates.push(draft(A))
  await signIn(page)
  await page.goto(`/#/estimates/${A}/edit`)
  await setDeposit(page, 0)
  await expect(page.locator('output', { hasText: 'No deposit' }).first()).toBeVisible()
  await expect(
    page.getByText('No deposit. Your customer is asked only to agree a start date.'),
  ).toBeVisible()
  await both(page, 'editor-deposit-0')
  await page.goto(`/#/estimates/${A}/send`)
  await expect(
    page.getByText(
      'Aoife can pick any of these and gets a quote at that price straight away. Only send options for a job you have seen or checked.',
    ),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Yes, create the link' }).click()
  const token = (await page.getByLabel('The link').inputValue()).split('/').pop() ?? ''
  await view(page, token)
  await page.getByRole('button', { name: 'Choose Standard' }).click()
  await expect(page.getByText(/deposit/i)).toHaveCount(0)
  await both(page, 'customer-confirm-0')
  await page.getByRole('button', { name: 'Send: I choose Standard' }).click()
  await expect(page.getByRole('region', { name: 'Quote: Standard' })).toBeVisible()
  await expect(page.getByText(/deposit/i)).toHaveCount(0)
  await page.goto('/#/home')
  const card = page.getByRole('region', { name: /chose Standard for/ })
  await expect(card).toContainText('Next: ring to agree a start date.')
  await expect(card).not.toContainText(/deposit/i)
})

test('a server without the rule: the page reads as today (10%)', async ({ page }) => {
  ew.olderServer = true
  ew.estimates.push(draft(A))
  await signIn(page)
  const token = await sendFromCheck(page, A)
  await view(page, token)
  await page.getByRole('button', { name: 'Choose Upgraded' }).click()
  await expect(
    page.locator('strong', { hasText: 'A 10% deposit of €1,000 is required to get a start date.' }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Send: I choose Upgraded' }).click()
  await page.goto('/#/home')
  await expect(page.getByRole('region', { name: /chose Upgraded for/ })).toContainText(
    'Next: ring to take the 10% deposit (€1,000) and agree a start date.',
  )
})
