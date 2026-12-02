import { expect, test } from '@playwright/test'
import {
  GOOD_CODE,
  expectNoSidewaysScroll,
  fakeBackend,
  newWorld,
  snap,
  type World,
} from './fake-backend'
import { fakeEstimates, newEstimatesWorld } from './fake-estimates'

// A 2x2 black PNG, standing in for a trader's logo.
const LOGO_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR4nGNgYGD4z8DAwMDAAAAJ/wH/kVXbMQAAAABJRU5ErkJggg==',
  'base64',
)

let world: World

test.beforeEach(async ({ page }) => {
  world = newWorld()
  await fakeBackend(page, world)
  await fakeEstimates(page, world, newEstimatesWorld())
})

test('landing, sign-in by code, first setup, home, and the session surviving a relaunch', async ({
  page,
}) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Do the work. Not the paperwork.' })).toBeVisible()
  await expect(page.getByText('€1 per estimate', { exact: false })).toBeVisible()
  await expect(page.getByText(/opening soon/i)).toHaveCount(0)
  await expectNoSidewaysScroll(page)
  await snap(page, '1-landing')

  await page.getByRole('link', { name: 'Sign in or register' }).click()
  await expect(page.getByRole('heading', { name: 'Sign in or register' })).toBeVisible()
  await page.getByLabel('Email').fill('trader@example.com')
  await expectNoSidewaysScroll(page)
  await snap(page, '2-sign-in')
  await page.getByRole('button', { name: 'Send code' }).click()

  await expect(page.getByRole('heading', { name: 'Enter your code' })).toBeVisible()
  expect(world.codesSent).toEqual(['trader@example.com'])
  await expect(page.getByRole('button', { name: /Send a new code in \d+s/ })).toBeDisabled()
  await expectNoSidewaysScroll(page)
  await snap(page, '3-code')

  // A wrong code, then the right one (it submits itself at six digits).
  await page.getByLabel('Six-digit code').fill('111111')
  await expect(page.getByText(/That code did not work/)).toBeVisible()
  await page.getByLabel('Six-digit code').fill(GOOD_CODE)

  // First run: no business yet.
  await expect(page.getByRole('heading', { name: 'Set up your business' })).toBeVisible()
  await expect(page).toHaveURL(/#\/setup$/)
  await page.getByLabel('Business name').fill('Murphy Plastering')
  await page.getByRole('button', { name: 'Plasterer' }).click()
  await page.getByRole('button', { name: 'Dublin' }).click()
  await expect(page.locator('input[type=file]')).toHaveCount(0)
  await page.getByLabel('Your daily pay (€)').fill('300')
  await page.getByLabel('Profit (%)').fill('20')
  await expect(page.getByText('± 10%')).toBeVisible()
  await page.getByRole('slider', { name: 'Price range' }).fill('15')
  await page.getByRole('radio', { name: /Plus VAT/ }).check()
  await expect(page.getByLabel('VAT rate (%)')).toHaveValue('')
  await page.getByLabel('VAT rate (%)').fill('13.5')
  await expectNoSidewaysScroll(page)
  await snap(page, '4-setup')
  await page.getByRole('button', { name: 'Save' }).click()

  await expect(page.getByRole('heading', { name: 'Murphy Plastering' })).toBeVisible()
  await expect(page).toHaveURL(/#\/home$/)
  // The install hint shows on the first Home only.
  await expect(page.getByRole('heading', { name: 'Add to your home screen' })).toBeVisible()
  await expectNoSidewaysScroll(page)
  await snap(page, '5-home')
  expect(world.business).toMatchObject({
    name: 'Murphy Plastering',
    daily_rate_cents: 30000,
    profit_pct: 20,
    range_pct: 15,
    tax_mode: 'plus',
    tax_rate_pct: 13.5,
  })

  // The logo lives with the business details, behind the account icon.
  await page.getByRole('link', { name: 'Your account', exact: true }).click()
  await page.getByRole('link', { name: /Business details/ }).click()
  await page.locator('input[type=file]').setInputFiles({
    name: 'logo.png',
    mimeType: 'image/png',
    buffer: LOGO_PNG,
  })
  await expect(page.getByRole('img', { name: 'Your logo' })).toBeVisible()
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible()
  expect(String(world.business?.logo_path)).toMatch(/^[0-9a-f-]{36}\/logo-\d+\.png$/)
  expect(world.logos.size).toBe(1)
  expect(world.business).toMatchObject({ range_pct: 15, tax_rate_pct: 13.5 })
  await page.goto('/#/home')

  // Home: one filled action, the alternative and an empty history.
  await expect(page.getByRole('link', { name: 'New estimate' })).toBeVisible()
  await expect(page.getByText('No estimates yet')).toBeVisible()

  await page.getByRole('link', { name: 'New estimate' }).click()
  await expect(page.getByRole('heading', { name: 'New estimate' })).toBeVisible()
  await page.goBack()

  // Relaunch: the session is still there, and the install hint does not come back.
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Murphy Plastering' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Add to your home screen' })).toHaveCount(0)
})

test('settings edits the business, and sign out returns to the landing page', async ({ page }) => {
  world.business = {
    owner_id: '00000000-0000-4000-8000-0000000000e1',
    name: 'Murphy Plastering',
    logo_path: null,
    initials: 'MP',
    phone: null,
    email: null,
    daily_rate_cents: 30000,
    company_cost_pct: 10,
    profit_pct: 20,
    range_pct: 10,
    tax_mode: 'none',
    tax_rate_pct: null,
  }
  await page.goto('/#/sign-in')
  await page.getByLabel('Email').fill('trader@example.com')
  await page.getByRole('button', { name: 'Send code' }).click()
  await page.getByLabel('Six-digit code').fill(GOOD_CODE)
  await expect(page.getByRole('heading', { name: 'Murphy Plastering' })).toBeVisible()

  await page.getByRole('link', { name: 'Your account', exact: true }).click()
  await page.getByRole('link', { name: /Your usual pricing/ }).click()
  await expect(page.getByLabel('Your daily pay (€)')).toHaveValue('300')
  await expect(page.getByLabel('Phone')).toHaveCount(0)
  await page.getByLabel('Running costs (%)').fill('abc')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Enter a percentage from 0 to 100.')).toBeVisible()
  await expect(page.getByLabel('Running costs (%)')).toBeFocused()
  await page.getByLabel('Running costs (%)').fill('12.5')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Saved. New estimates start with these figures.')).toBeVisible()
  expect(world.business).toMatchObject({ company_cost_pct: 12.5 })
  await expectNoSidewaysScroll(page)

  // Contact details are with the business details now.
  await page.getByRole('link', { name: 'Your account', exact: true }).click()
  await page.getByRole('link', { name: /Business details/ }).click()
  await page.getByLabel('Phone').fill('087 123 4567')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible()
  expect(world.business).toMatchObject({ phone: '087 123 4567', company_cost_pct: 12.5 })

  await page.getByRole('link', { name: 'Your account', exact: true }).click()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByRole('heading', { name: 'Do the work. Not the paperwork.' })).toBeVisible()
  // Opening the app again later: signed-in screens ask to sign in.
  await page.reload()
  await page.goto('/#/home')
  await expect(page.getByRole('heading', { name: 'Sign in or register' })).toBeVisible()
})

test('a rate-limited code request says how long to wait', async ({ page }) => {
  world.rateLimitSeconds = 41
  await page.goto('/#/sign-in')
  await page.getByLabel('Email').fill('trader@example.com')
  await page.getByRole('button', { name: 'Send code' }).click()
  await expect(
    page.getByText('Too many codes asked for. Wait 41 seconds, then try again.'),
  ).toBeVisible()
})

test('the legal pages are labelled drafts and fit a phone', async ({ page }) => {
  for (const path of ['/#/privacy', '/#/terms']) {
    await page.goto(path)
    await expect(page.getByText(/Draft, not yet in force/)).toBeVisible()
    await expectNoSidewaysScroll(page)
  }
})
