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
 * Round 19: the payment plan on an options estimate and its chosen quote.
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

async function both(page: Page, name: string, full = false) {
  await settle(page)
  await snap(page, name, full)
  const size = page.viewportSize()
  await page.setViewportSize({ width: 360, height: 640 })
  await settle(page)
  await snap(page, `${name}-360`, full)
  if (size) await page.setViewportSize(size)
}

const weeks = (page: Page) => page.getByLabel('How long will the job take? (optional)')
const pay = (page: Page) => page.getByRole('region', { name: "How you'd pay" })

test('€10,000 at 10% over 6 weeks: 1,000 / 4,250 / 4,750, from the editor to the quote', async ({
  page,
}) => {
  ew.estimates.push(draft(A, { single_inputs: { centralCents: 1000000 } }))
  await signIn(page)
  await page.goto(`/#/estimates/${A}/edit`)
  await expect(weeks(page)).toHaveValue('')
  await expect(
    page.getByText('4 weeks or less: the deposit, then the balance when the job is finished.'),
  ).toBeVisible()
  await weeks(page).fill('6')
  const plan = page.getByText('Payment plan', { exact: true })
  await expect(plan).toBeVisible()
  const result = page.getByRole('region', { name: 'Price result' })
  await expect(result).toContainText(
    'StandardDeposit to get a start date€1,000Halfway through the job€4,250When the job is finished€4,750',
  )
  await plan.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await expectNoSidewaysScroll(page)
  await both(page, 'editor-6-weeks')

  await page.goto(`/#/estimates/${A}/send`)
  await expect(
    page.getByText(
      'Job length: 6 weeks. Payment plan: the deposit, a halfway payment, and the rest when the job is finished, with 5% held to the end.',
    ),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Yes, create the link' }).click()
  await expect(page.getByRole('heading', { name: 'Your link is ready' })).toBeVisible()
  expect(ew.publishCalls[0]).toMatchObject({ jobWeeks: 6 })
  const token = (await page.getByLabel('The link').inputValue()).split('/').pop() ?? ''

  await view(page, token)
  await expect(page.getByText(/weeks?/)).toHaveCount(0)
  await page.getByRole('button', { name: 'Choose Standard' }).click()
  await expect(pay(page)).toContainText(
    'Deposit to get a start date€1,000Halfway through the job€4,250When the job is finished€4,750',
  )
  // One clear statement of the deposit: the plan's line, not a sentence beside it as well.
  await expect(page.getByText(/^A 10% deposit/)).toHaveCount(0)
  await both(page, 'confirm-6-weeks')
  await page.getByRole('button', { name: 'Send: I choose Standard' }).click()
  await expect(page.getByRole('heading', { name: 'Here is your quote' })).toBeFocused()
  await expect(
    page.getByText("Pay Pat Sample Plumbing as set out under How you'd pay. They'll tell you how."),
  ).toBeVisible()
  await expect(pay(page)).toContainText('Halfway through the job€4,250')
  await both(page, 'chosen-6-weeks', true)
  await page.emulateMedia({ media: 'print' })
  await expect(pay(page)).toBeVisible()
  await settle(page)
  await snap(page, 'print-6-weeks', true)
  await page.emulateMedia({ media: 'screen' })

  await view(page, token)
  await expect(pay(page)).toContainText('When the job is finished€4,750')

  await page.goto(`/#/estimates/${A}`)
  await expect(
    page.getByText('Payment plan: €1,000 deposit · €4,250 halfway · €4,750 at the end'),
  ).toBeVisible()
  await both(page, 'trader-job-6-weeks')
})

test('the same at 3 weeks: the deposit, then the balance', async ({ page }) => {
  ew.estimates.push(draft(A, { single_inputs: { centralCents: 1000000 } }))
  await signIn(page)
  await page.goto(`/#/estimates/${A}/edit`)
  await weeks(page).fill('3')
  await expect(
    page.getByText('4 weeks or less: the deposit, then the balance when the job is finished.'),
  ).toBeVisible()
  await both(page, 'editor-3-weeks')
  const token = await sendFromCheck(page, A)
  expect(ew.publishCalls[0]).toMatchObject({ jobWeeks: 3 })
  await view(page, token)
  await page.getByRole('button', { name: 'Choose Standard' }).click()
  await expect(pay(page)).toHaveText(
    "How you'd payDeposit to get a start date€1,000When the job is finished€9,000",
  )
  await both(page, 'confirm-3-weeks')
})

test('materials on a detailed job, prefilled from the labour days', async ({ page }) => {
  ew.estimates.push(draft(A, detailed))
  await signIn(page)
  await page.goto(`/#/estimates/${A}/edit`)
  // 5 days of labour: 1 week, prefilled, and said where it came from.
  await expect(weeks(page)).toHaveValue('1')
  await expect(page.getByText(/From your 5 days of labour\./)).toBeVisible()
  await page.getByRole('radio', { name: 'The cost of materials' }).check()
  await weeks(page).fill('6')
  await expect(page.getByRole('region', { name: 'Price result' })).toContainText(
    'PremiumDeposit to get a start date€1,200Halfway through the job€1,608.75When the job is finished€1,841.25',
  )
  await both(page, 'editor-materials')
  const token = await sendFromCheck(page, A)
  await view(page, token)
  await page.getByRole('button', { name: 'Choose Premium' }).click()
  await expect(pay(page)).toContainText(
    'Deposit to get a start date€1,200Halfway through the job€1,608.75When the job is finished€1,841.25',
  )
  await expect(page.locator('main')).not.toContainText(/material/i)
  await both(page, 'confirm-materials')
})

test('0% over 6 weeks: no deposit line', async ({ page }) => {
  ew.estimates.push(draft(A, { single_inputs: { centralCents: 1000000 } }))
  await signIn(page)
  await page.goto(`/#/estimates/${A}/edit`)
  await page.getByRole('slider', { name: /percentage of the option chosen/i }).fill('0')
  await weeks(page).fill('6')
  const token = await sendFromCheck(page, A)
  await view(page, token)
  await page.getByRole('button', { name: 'Choose Standard' }).click()
  await expect(pay(page)).toHaveText(
    "How you'd payHalfway through the job€4,750When the job is finished€5,250",
  )
  await expect(
    page.getByText('Pat Sample Plumbing will be in touch to agree a start date.'),
  ).toBeVisible()
  await both(page, 'confirm-zero')
  await page.getByRole('button', { name: 'Send: I choose Standard' }).click()
  await expect(pay(page)).not.toContainText('Deposit')
  await both(page, 'chosen-zero', true)
})

test('a read with no plan behaves as before', async ({ page }) => {
  ew.estimates.push(draft(A, { single_inputs: { centralCents: 1000000 } }))
  await signIn(page)
  const token = await sendFromCheck(page, A)
  for (const item of ew.versionOptions[0]?.options.items as Record<string, unknown>[])
    delete item.plan
  await view(page, token)
  await page.getByRole('button', { name: 'Choose Standard' }).click()
  await expect(pay(page)).toHaveCount(0)
  await expect(
    page.locator('strong', { hasText: 'A 10% deposit of €1,000 is required to get a start date.' }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Send: I choose Standard' }).click()
  await expect(pay(page)).toHaveCount(0)
  await expect(page.getByText(/^Pay the 10% deposit of €1,000 to/)).toBeVisible()
})
