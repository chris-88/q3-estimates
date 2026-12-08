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

const ENQUIRY = '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f'
const HOUSE = { name: 'Q3 Interiors', phone: '01 555 0100', email: 'bookings@example.com' }

let world: World
let ew: EstimatesWorld

test.beforeEach(async ({ page, context }) => {
  world = newWorld()
  ew = newEstimatesWorld()
  await fakeBackend(page, world)
  await fakeEstimates(page, world, ew)
  await context.route('https://staff.q3interiors.ie/**', (r) =>
    r.fulfill({ status: 200, body: 'console' }),
  )
  await context.route('https://book.q3interiors.ie/**', (r) =>
    r.fulfill({ status: 200, body: 'quote' }),
  )
})

async function signIn(page: Page, start = '/#/sign-in') {
  await page.goto(start)
  await page.getByLabel('Email').fill('staff@example.com')
  await page.getByRole('button', { name: 'Send code' }).click()
  await page.getByLabel('Six-digit code').fill(GOOD_CODE)
  await expect(page.getByRole('link', { name: 'New estimate' })).toBeVisible()
}

test('a house member skips setup, sees no credits, and has read-only house details', async ({
  page,
}) => {
  ew.house = HOUSE
  await signIn(page)
  await expect(page.getByRole('heading', { name: 'Q3 Interiors', level: 1 })).toBeVisible()
  await expect(page.getByText('Q3 Interiors', { exact: true }).first()).toBeVisible()
  await expect(page.getByRole('link', { name: /free drafts|Credit/ })).toHaveCount(0)
  expect(world.business).toBeNull()
  await expectNoSidewaysScroll(page)
  await snap(page, '22-house-home')

  await page.goto('/#/setup')
  await expect(page).toHaveURL(/#\/home$/)
  await page.goto('/#/setup/name')
  await expect(page).toHaveURL(/#\/home$/)
  await page.goto('/#/credits')
  await expect(page).toHaveURL(/#\/home$/)
  await expect(page.getByRole('link', { name: 'Settings' })).toHaveCount(0)
  await page.getByRole('link', { name: 'Your account', exact: true }).click()
  await expect(page.getByText('Managed in the Q3 staff console.')).toBeVisible()
  await expect(
    page.getByRole('link', { name: /Business details|About your business/ }),
  ).toHaveCount(0)
  await page.goto('/#/settings')
  await expect(page).toHaveURL(/#\/account$/)
  await expect(page.getByLabel('Business name')).toHaveCount(0)
})

test('from an enquiry: prefill, send as Q3 Interiors, back to the console, Get my quote', async ({
  page,
}) => {
  ew.house = HOUSE
  ew.prefill = {
    customerName: 'Aoife Byrne',
    area: 'Phibsboro, Dublin 7',
    projectType: 'Bathroom',
    description: 'Full bathroom refit, walk-in shower if possible.',
    phone: '087 123 4567',
    email: null,
  }
  await signIn(page)
  await page.goto(`/#/new?enquiry=${ENQUIRY}`)
  const card = page.getByRole('region', { name: 'The enquiry' })
  await expect(card).toContainText('For: Aoife Byrne, Phibsboro, Dublin 7, Bathroom')
  await expect(page.getByText('Full bathroom refit')).toBeHidden()
  await page.getByText('What they wrote').click()
  await expect(page.getByText('Full bathroom refit')).toBeVisible()
  await expectNoSidewaysScroll(page)
  await snap(page, '23-prefill', false)

  await page.getByLabel('The job').fill('Bathroom refit. Strip out, retile, walk-in shower.')
  await page.getByRole('button', { name: 'Read my notes' }).click()
  await expect(page.getByLabel('Customer name')).toHaveValue('Aoife Byrne')
  await expect(page.getByLabel('Where')).toHaveValue('Phibsboro, Dublin 7')
  await expect(page.getByRole('radio', { name: /WhatsApp/ })).toBeChecked()
  await expect(page.getByLabel("Customer's mobile")).toHaveValue('087 123 4567')
  expect(ew.estimates[0]?.enquiry_ref).toBe(ENQUIRY)
  await expect(
    page.getByText('VAT included. Q3 Interiors estimates always include VAT.'),
  ).toBeVisible()

  await page.getByLabel('Job title').fill('Bathroom refit')
  await page.getByLabel('Add a line, like Strip out the old suite').fill('Strip out the old suite')
  await page.getByLabel('Add a line, like Strip out the old suite').press('Enter')
  await page.getByRole('checkbox', { name: 'None specified' }).check()
  await page.getByRole('button', { name: 'Single price' }).click()
  await page.getByLabel(/^Your price/).fill('9500')
  await page.getByRole('button', { name: 'Use ± 10%' }).click()
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Check and send' }).click()

  await expect(page.getByRole('img', { name: 'Q3 Interiors' }).last()).toBeVisible()
  await expect(page.getByText(/This estimate: €|free estimates|Already paid for/)).toHaveCount(0)
  await page.getByRole('button', { name: 'Yes, create the link' }).click()
  await expect(page.getByRole('link', { name: 'Back to the enquiry' })).toHaveAttribute(
    'href',
    `https://staff.q3interiors.ie/#/enquiries/${ENQUIRY}`,
  )
  const url = await page.getByLabel('The link').inputValue()

  await page.goto(url)
  await expect(page.getByRole('img', { name: 'Q3 Interiors' })).toBeVisible()
  await page.getByRole('button', { name: 'View estimate' }).click()
  await expect(page.getByRole('heading', { name: 'Bathroom refit' })).toBeVisible()
  const quote = page.getByRole('link', { name: 'Get my quote' })
  await expect(quote).toHaveAttribute('href', `https://book.q3interiors.ie/#/quote/${ENQUIRY}`)
  await expect(page.getByText('VAT included')).toBeVisible()
  await expectNoSidewaysScroll(page)
  await snap(page, '24-public-get-quote')
})

test('the enquiry prefill being down does not stop the estimate', async ({ page }) => {
  ew.house = HOUSE
  ew.prefill = 'unavailable'
  await signIn(page)
  await page.goto(`/#/new?enquiry=${ENQUIRY}`)
  await expect(page.getByText(/Could not load the enquiry's details/)).toBeVisible()
  await page.getByLabel('The job').fill('Kitchen.')
  await page.getByRole('button', { name: 'Read my notes' }).click()
  await expect(page.getByLabel('Job title')).toBeVisible()
  expect(ew.estimates[0]?.enquiry_ref).toBe(ENQUIRY)
})

test('signed out: the enquiry link survives the sign-in code', async ({ page }) => {
  ew.house = HOUSE
  ew.prefill = {
    customerName: 'Aoife Byrne',
    area: 'Cabra',
    projectType: 'Kitchen',
    description: null,
    phone: null,
    email: 'aoife@example.com',
  }
  await page.goto(`/#/new?enquiry=${ENQUIRY}`)
  await expect(page.getByRole('heading', { name: 'Sign in or register' })).toBeVisible()
  expect(await page.evaluate(() => sessionStorage.getItem('q3.estimates.pendingEnquiry'))).toBe(
    ENQUIRY,
  )
  expect(await page.evaluate(() => localStorage.getItem('q3.estimates.pendingEnquiry'))).toBeNull()
  await page.getByLabel('Email').fill('staff@example.com')
  await page.getByRole('button', { name: 'Send code' }).click()
  await page.getByLabel('Six-digit code').fill(GOOD_CODE)
  await expect(page).toHaveURL(new RegExp(`#/new\\?enquiry=${ENQUIRY}$`))
  await expect(page.getByRole('region', { name: 'The enquiry' })).toContainText(
    'Aoife Byrne, Cabra, Kitchen',
  )
  expect(
    await page.evaluate(() => sessionStorage.getItem('q3.estimates.pendingEnquiry')),
  ).toBeNull()
})

test('a trader who is not staff: the enquiry link is ignored and removed', async ({ page }) => {
  world.business = {
    owner_id: '00000000-0000-4000-8000-0000000000e1',
    name: 'Murphy Plastering',
    logo_path: null,
    initials: 'MP',
    phone: null,
    email: 'office@example.com',
    daily_rate_cents: null,
    company_cost_pct: null,
    profit_pct: null,
    range_pct: null,
    tax_mode: 'none',
    tax_rate_pct: null,
  }
  await signIn(page)
  await expect(page.getByRole('heading', { name: 'Murphy Plastering' })).toBeVisible()
  await page.goto(`/#/new?enquiry=${ENQUIRY}`)
  await expect(page).toHaveURL(/#\/new$/)
  await expect(page.getByRole('region', { name: 'The enquiry' })).toHaveCount(0)
  expect(ew.prefillCalls).toHaveLength(0)
  await page.getByLabel('The job').fill('Kitchen.')
  await page.getByRole('button', { name: 'Read my notes' }).click()
  await expect(page.getByLabel('Job title')).toBeVisible()
  expect(ew.estimates[0]?.enquiry_ref).toBeUndefined()
})

test('the customer page without a next step has no Get my quote', async ({ page }) => {
  world.business = {
    owner_id: '00000000-0000-4000-8000-0000000000e1',
    name: 'Murphy Plastering',
    logo_path: null,
    initials: 'MP',
    phone: null,
    email: 'office@example.com',
    daily_rate_cents: null,
    company_cost_pct: null,
    profit_pct: null,
    range_pct: null,
    tax_mode: 'none',
    tax_rate_pct: null,
  }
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
  // A tradesman's estimate needs no range (round 15: three options).
  await page.getByRole('radio', { name: /Another way/ }).check()
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Check and send' }).click()
  await page.getByRole('button', { name: 'Yes, create the link' }).click()
  const url = await page.getByLabel('The link').inputValue()
  await page.goto(url)
  await page.getByRole('button', { name: 'View estimate' }).click()
  await expect(page.getByRole('heading', { name: 'Kitchen' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Get my quote' })).toHaveCount(0)
  await expect(page.getByText('MP', { exact: true })).toBeVisible()
})
