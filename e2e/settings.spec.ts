import { expect, test, type Page } from '@playwright/test'
import {
  GOOD_CODE,
  expectNoSidewaysScroll,
  fakeBackend,
  newWorld,
  snap,
  type World,
} from './fake-backend'
import { fakeEstimates, newEstimatesWorld } from './fake-estimates'

let world: World

const BUSINESS = {
  owner_id: '00000000-0000-4000-8000-0000000000e1',
  name: 'Murphy Plastering',
  logo_path: null,
  initials: 'MP',
  phone: null,
  email: 'office@example.com',
  daily_rate_cents: null,
  company_cost_pct: null,
  profit_pct: null,
  range_pct: 10,
  tax_mode: 'unset',
  tax_rate_pct: null,
}

test.beforeEach(async ({ page }) => {
  world = newWorld()
  await fakeBackend(page, world)
  await fakeEstimates(page, world, newEstimatesWorld())
})

async function signIn(page: Page) {
  await page.goto('/#/sign-in')
  await page.getByLabel('Email').fill('trader@example.com')
  await page.getByRole('button', { name: 'Send code' }).click()
  await page.getByLabel('Six-digit code').fill(GOOD_CODE)
}

test('the header has only the account button, which holds everything', async ({ page }) => {
  world.business = { ...BUSINESS, daily_rate_cents: 60000 }
  await signIn(page)
  await expect(page.getByRole('link', { name: 'New estimate' })).toBeVisible()
  await expect(page.getByRole('banner').getByRole('link', { name: 'Settings' })).toHaveCount(0)
  await page.getByRole('link', { name: 'Your account', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
  const rows = page.getByRole('main').getByRole('listitem')
  await expect(rows).toHaveCount(4)
  await expect(rows.nth(0)).toContainText('Credit')
  await expect(rows.nth(0)).toContainText(/free estimates? left|enough for/)
  await expect(rows.nth(1)).toContainText('Your usual pricing')
  await expect(rows.nth(1)).toContainText('€600 a day · ± 10%')
  await expect(rows.nth(2)).toContainText('Business details')
  await expect(rows.nth(3)).toContainText('About your business')
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible()
  await expectNoSidewaysScroll(page)
  await snap(page, 'account')

  // An old Settings address lands on the pricing.
  await page.goto('/#/settings')
  await expect(page).toHaveURL(/#\/account\/pricing$/)
  await expect(page.getByRole('region', { name: 'Your year' })).toBeVisible()
})

test('pricing shows the year first, from the pricing library', async ({ page }) => {
  world.business = { ...BUSINESS }
  await signIn(page)
  await expect(page.getByRole('link', { name: 'New estimate' })).toBeVisible()
  await page.getByRole('link', { name: 'Your account', exact: true }).click()
  await page.getByRole('link', { name: /Your usual pricing/ }).click()
  const year = page.getByRole('region', { name: 'Your year' })
  await expect(year).toContainText('Put in your daily pay')
  await page.getByLabel('Your daily pay (€)').fill('600')
  await expect(page.getByText('€144,000 a year')).toBeVisible()
  await page.getByLabel('Running costs (%)').fill('30')
  await expect(page.getByText('€43,200 a year')).toBeVisible()
  await page.getByLabel('Profit (%)').fill('20')
  await expect(page.getByText('€46,800 a year')).toBeVisible()
  await expect(year).toContainText('At €600 a day, 20 days a month:')
  await expect(year).toContainText('You pay yourself€144,000')
  await expect(year).toContainText('Set aside to run the business€43,200')
  await expect(year).toContainText('The business keeps as profit€46,800')
  await expect(year).toContainText('Your work brings in€234,000')
  await expect(year).toContainText('before tax')
  await expect(year).not.toContainText(/margin|overhead/i)
  await expect(page.getByRole('button', { name: /Time off: none/ })).toHaveAttribute(
    'aria-expanded',
    'false',
  )
  await expect(page.getByRole('spinbutton', { name: 'Weeks off a year' })).toHaveCount(0)
  // The steppers' buttons are full-size targets.
  const minus = await page.getByRole('button', { name: 'Fewer days a month' }).boundingBox()
  expect(minus?.height ?? 0).toBeGreaterThanOrEqual(44)
  expect(minus?.width ?? 0).toBeGreaterThanOrEqual(44)
  await expectNoSidewaysScroll(page)
  await snap(page, 'pricing-defaults')

  // Days a month and time off: steps and typing, with the year following.
  await page.getByRole('button', { name: 'Fewer days a month' }).click()
  await page.getByRole('button', { name: 'Fewer days a month' }).click()
  await expect(page.getByRole('spinbutton', { name: 'Days a month' })).toHaveValue('18')
  await expect(year).toContainText('At €600 a day, 18 days a month:')
  await expect(year).toContainText('You pay yourself€129,600')
  await page.getByRole('button', { name: /Time off: none/ }).click()
  await page.getByRole('spinbutton', { name: 'Weeks off a year' }).fill('4')
  await expect(page.getByRole('button', { name: /Time off: 4 weeks/ })).toBeVisible()
  await expect(year).toContainText('At €600 a day, 18 days a month, 4 weeks off:')
  await expect(year).toContainText('You pay yourself€119,631')
  await expect(year).toContainText('Your work brings in€194,400')
  await page.getByRole('spinbutton', { name: 'Days a month' }).fill('40')
  await expect(year).toContainText('18 days a month')
  await page.getByRole('spinbutton', { name: 'Days a month' }).blur()
  await expect(page.getByRole('spinbutton', { name: 'Days a month' })).toHaveValue('18')
  await page.evaluate(() => window.scrollTo({ top: 0 }))
  await snap(page, 'pricing-plan')

  // The slider: a keyboard moves it a step at a time, with the example range.
  const slider = page.getByRole('slider', { name: 'Price range' })
  await slider.focus()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByText('± 11%')).toBeVisible()
  await expect(slider).toHaveAttribute(
    'aria-valuetext',
    '11 percent: a €4,000.00 job reads €3,560.00 – €4,440.00',
  )
  await page.keyboard.press('ArrowLeft')
  await expect(page.getByText('± 10%')).toBeVisible()
  await slider.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await snap(page, 'slider', false)

  // VAT: three plain choices, each with how the customer reads it.
  for (const [choice, shown, name] of [
    ['None', '€3,600.00 – €4,400.00, No VAT', 'vat-none'],
    ['Included', '€3,600.00 – €4,400.00, VAT included', 'vat-included'],
  ] as const) {
    await page.getByRole('radio', { name: choice }).check()
    await expect(page.getByText(shown)).toBeVisible()
    await page.getByText(shown).evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await snap(page, name, false)
  }
  await page.getByRole('radio', { name: 'Plus VAT' }).check()
  await expect(page.getByLabel('VAT rate (%)')).toHaveValue('')
  await page.getByLabel('VAT rate (%)').fill('13.5')
  await expect(page.getByText('€3,600.00 – €4,400.00, plus VAT at 13.5%')).toBeVisible()
  await page.getByText('plus VAT at 13.5%').evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await snap(page, 'vat-plus', false)

  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Saved. New estimates start with these figures.')).toBeVisible()
  expect(world.business).toMatchObject({
    daily_rate_cents: 60000,
    company_cost_pct: 30,
    profit_pct: 20,
    range_pct: 10,
    tax_mode: 'plus',
    tax_rate_pct: 13.5,
    name: 'Murphy Plastering',
    email: 'office@example.com',
    plan_days_per_month: 18,
    plan_weeks_off: 4,
  })

  // Saved: the plan comes back on reload, time off open since it is set.
  await page.reload()
  await expect(page.getByRole('spinbutton', { name: 'Days a month' })).toHaveValue('18')
  await expect(page.getByRole('spinbutton', { name: 'Weeks off a year' })).toHaveValue('4')
})

test('a saved range above 25% is kept until he moves the slider', async ({ page }) => {
  world.business = { ...BUSINESS, range_pct: 30, tax_mode: 'none' }
  await signIn(page)
  await expect(page.getByRole('link', { name: 'New estimate' })).toBeVisible()
  await page.goto('/#/account/pricing')
  await expect(page.getByText('± 30%')).toBeVisible()
  await expect(page.getByText(/Your saved range is 30%/)).toBeVisible()
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Saved. New estimates start with these figures.')).toBeVisible()
  expect(world.business).toMatchObject({ range_pct: 30 })
})

test('setup for a new account is short, with the same parts', async ({ page }) => {
  await signIn(page)
  await expect(page.getByRole('heading', { name: 'Set up your business' })).toBeVisible()
  await expect(page.getByText('± 10%')).toBeVisible()
  await expect(page.locator('input[type=file]')).toHaveCount(0)
  await expect(page.getByRole('spinbutton', { name: 'Days a month' })).toHaveValue('20')
  await expect(page.getByRole('button', { name: /Time off: none/ })).toBeVisible()
  await expect(page.getByRole('spinbutton', { name: 'Weeks off a year' })).toHaveCount(0)
  await expectNoSidewaysScroll(page)
  await snap(page, 'setup')
})
