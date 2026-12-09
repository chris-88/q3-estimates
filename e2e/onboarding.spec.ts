import { expect, test, type Page } from '@playwright/test'
import { GOOD_CODE, fakeBackend, newWorld, snap, type World } from './fake-backend'
import { fakeEstimates, newEstimatesWorld, type EstimatesWorld } from './fake-estimates'
import { ANSWERS, next, onboard } from './onboarding-steps'

let world: World
let ew: EstimatesWorld

test.beforeEach(async ({ page }) => {
  world = newWorld()
  ew = newEstimatesWorld()
  ew.profile = null
  await fakeBackend(page, world)
  await fakeEstimates(page, world, ew)
})

async function signIn(page: Page) {
  await page.goto('/#/sign-in')
  await page.getByLabel('Email').fill('pat@example.com')
  await page.getByRole('button', { name: 'Send code' }).click()
  await page.getByLabel('Six-digit code').fill(GOOD_CODE)
}

test('a new trader on day rates: one question a screen, saved at each Next', async ({ page }) => {
  await signIn(page)
  await expect(page).toHaveURL(/#\/setup\/name$/)
  await expect(page.getByText('Your business · 1 of 4')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Back' })).toHaveCount(0)
  // Next says what is missing, beside the field.
  await next(page)
  await expect(page.getByText('Enter your business name.')).toBeVisible()
  // The step slides in, unless reduced motion is asked for (another test).
  await expect(page.getByTestId('step')).toHaveCSS('animation-name', 'onboarding-step-in')

  await onboard(page, ANSWERS, 'day')

  expect(world.business).toMatchObject({
    name: 'Pat Sample Plumbing',
    initials: 'PSP',
    phone: '087 765 4321',
    email: 'pat@example.com',
    tax_mode: 'included',
    tax_rate_pct: null,
    default_price_mode: 'detailed',
    daily_rate_cents: 30000,
    company_cost_pct: 20,
    profit_pct: 15,
    range_pct: 10,
  })
  expect(world.business?.setup_done_at).toEqual(expect.any(String))
  expect(ew.profile).toMatchObject({
    trades: ['plumber', 'heating'],
    counties: ['dublin', 'meath'],
  })

  // Each Change link reads as a sentence; a question opened from it says Save and comes back.
  for (const name of [
    'Change business name',
    'Change your trade',
    'Change where you work',
    'Change how customers reach you',
    'Change VAT',
    'Change how you price a job',
  ])
    await expect(page.getByRole('link', { name, exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Change VAT', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Do you charge VAT?' })).toBeFocused()
  await page.getByRole('radio', { name: /^No\b/ }).check()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('heading', { name: "You're set up" })).toBeVisible()
  await expect(page.getByRole('definition').nth(4)).toHaveText('No VAT')
  await page.getByRole('link', { name: 'Change VAT', exact: true }).click()
  await page.getByRole('radio', { name: /^Yes, included in my prices/ }).check()
  await page.getByRole('button', { name: 'Save', exact: true }).click()

  const answers = page.getByRole('definition')
  await expect(answers.nth(0)).toHaveText('Pat Sample Plumbing')
  // Both ways to reach him, one under the other.
  await expect(answers.nth(3)).toHaveText('087 765 4321\npat@example.com')
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))),
  )
  await snap(page, 'set-up', false)
  await expect(answers.nth(1)).toHaveText('Plumber, Heating / gas engineer')
  await expect(answers.nth(2)).toHaveText('Dublin, Meath')
  await expect(answers.nth(4)).toHaveText('VAT included')
  await expect(answers.nth(5)).toHaveText('€300 a day · 20% running costs · 15% profit')
  await page.getByRole('button', { name: 'Write your first estimate' }).click()
  await expect(page).toHaveURL(/#\/new$/)

  // Nothing he was told could wait is now missing: the job's own details only.
  await page.getByLabel('The job').fill('Replace a radiator valve in the kitchen.')
  await page.getByRole('button', { name: 'Read my notes' }).click()
  await expect(page.getByLabel('Daily pay (€)')).toHaveValue('300')
  const missing = page.getByRole('region', { name: 'Still needed before you send' })
  await expect(missing).toBeVisible()
  await expect(missing).not.toContainText(/Business details|VAT|Running costs|Profit|Daily pay/)
})

test('the yearly lines come from the pricing library', async ({ page }) => {
  await signIn(page)
  await page.getByLabel("What's your business called?").fill('Pat Sample Plumbing')
  await next(page)
  await page.getByRole('button', { name: 'Plumber', exact: true }).click()
  await next(page)
  await page.getByLabel('Find a county').fill('dub')
  await page.getByRole('button', { name: 'Dublin', exact: true }).click()
  await next(page)
  await page.getByLabel('What number can customers ring?').fill('087 765 4321')
  await next(page)
  await page.getByRole('radio', { name: /^No\b/ }).check()
  await expect(page.getByText('Your customer sees: €3,600 – €4,400').first()).toBeVisible()
  await page.getByRole('radio', { name: /^Yes, I add VAT on top/ }).check()
  await next(page)
  await expect(page.getByText('Enter the VAT rate you charge, like 13.5.')).toBeVisible()
  await page.getByLabel('VAT rate (%)').fill('13.5')
  await expect(page.getByText(/€3,600 – €4,400, Plus VAT at 13.5%/i)).toBeVisible()
  await next(page)
  await page.getByRole('radio', { name: /^Days, materials/ }).check()
  await next(page)
  await page.getByLabel("What do you pay yourself for a day's work?").fill('600')
  await expect(page.getByText('At 20 days a month, that is €144,000 a year.')).toBeVisible()
  await next(page)
  await page
    .locator('label')
    .filter({ hasText: /^Other$/ })
    .click()
  await page.getByLabel('Running costs (%)').fill('30')
  await expect(
    page.getByText('At €600 a day, 20 days a month: €43,200 a year to run the business.'),
  ).toBeVisible()
  await next(page)
  await page.locator('label').filter({ hasText: /^20%$/ }).click()
  await expect(
    page.getByText('At €600 a day, 20 days a month: €46,800 a year profit.'),
  ).toBeVisible()
  expect(world.business).toMatchObject({ tax_mode: 'plus', tax_rate_pct: 13.5 })
})

test('one price per job: the day-rate questions are skipped and estimates open on Single price', async ({
  page,
}) => {
  await signIn(page)
  await onboard(page, { ...ANSWERS, email: true, vat: 'none', pricing: 'single' }, 'single')
  expect(world.business).toMatchObject({
    email: 'pat@example.com',
    phone: null,
    tax_mode: 'none',
    default_price_mode: 'single',
    daily_rate_cents: null,
  })
  await expect(page.getByRole('definition').nth(5)).toHaveText('One price for each job')
  // Done is an end: each answer has its own Change link instead of Back.
  await expect(page.getByRole('link', { name: 'Back' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Write your first estimate' }).click()
  await page.getByLabel('The job').fill('Replace a radiator valve in the kitchen.')
  await page.getByRole('button', { name: 'Read my notes' }).click()
  await expect(page).toHaveURL(/#\/estimates\/.+\/edit$/)
  expect(ew.estimates[0]?.price_mode).toBe('single')
})

test('Back and the browser Back both return to the last question, answers kept', async ({
  page,
}) => {
  await signIn(page)
  await page.getByLabel("What's your business called?").fill('Pat Sample Plumbing')
  await next(page)
  await expect(page).toHaveURL(/#\/setup\/trade$/)
  await page.getByRole('button', { name: 'Plumber', exact: true }).click()
  await page.getByRole('link', { name: 'Back' }).click()
  await expect(page).toHaveURL(/#\/setup\/name$/)
  await expect(page.getByLabel("What's your business called?")).toHaveValue('Pat Sample Plumbing')
  await next(page)
  await expect(page.getByRole('button', { name: 'Plumber', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await page.goBack()
  await expect(page).toHaveURL(/#\/setup\/name$/)
  // No question past the first unanswered one can be opened by its address.
  await page.goto('/#/setup/profit')
  await expect(page).toHaveURL(/#\/setup\/(trade|area)$/)
})

test('leaving halfway and coming back resumes at the first unanswered question', async ({
  page,
}) => {
  await signIn(page)
  await page.getByLabel("What's your business called?").fill('Pat Sample Plumbing')
  await next(page)
  await page.getByRole('button', { name: 'Plumber', exact: true }).click()
  await next(page)
  await page.getByLabel('Find a county').fill('dub')
  await page.getByRole('button', { name: 'Dublin', exact: true }).click()
  await next(page)
  await page.getByLabel('What number can customers ring?').fill('087 765 4321')
  await next(page)
  await expect(page.getByRole('heading', { name: 'Do you charge VAT?' })).toBeVisible()

  // He closes the app; next time it opens at home, which sends him back to setup.
  await page.goto('/#/home')
  await page.reload()
  await expect(page).toHaveURL(/#\/setup\/vat$/)
  await expect(page.getByText('Welcome back. 4 of 6 done.')).toBeVisible()
  await expect(page.getByText('Your prices · 1 of 2')).toBeVisible()
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))),
  )
  await snap(page, 'resume', false)
  // Nothing is kept on the phone: the answers came from what was saved.
  expect(
    await page.evaluate(() => Object.keys(localStorage).filter((k) => /setup/i.test(k))),
  ).toEqual([])
})

test('leaving after the trade resumes at the area, with the trade counted', async ({ page }) => {
  await signIn(page)
  await expect(page.getByText(/Your first 3 estimates are free\./)).toBeVisible()
  await page.getByLabel("What's your business called?").fill('Pat Sample Plumbing')
  await next(page)
  await page.getByRole('button', { name: 'Plumber', exact: true }).click()
  await next(page)
  await expect(page.getByRole('heading', { name: 'Where do you take work?' })).toBeVisible()
  // Saved with no area yet: the table takes no counties (null), never an empty list.
  expect(ew.profile).toMatchObject({ trades: ['plumber'] })
  expect(ew.profile?.counties ?? null).toBeNull()

  await page.goto('/#/home')
  await page.reload()
  await expect(page).toHaveURL(/#\/setup\/area$/)
  await expect(page.getByText('Welcome back. 2 of 6 done.')).toBeVisible()
  // The sign-in email went in with the name.
  expect(world.business).toMatchObject({ email: 'pat@example.com', phone: null })
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))),
  )
  await snap(page, 'fixes/resume-after-trade', false)
})

test('no slide under reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await signIn(page)
  await expect(page.getByLabel("What's your business called?")).toBeFocused()
  await expect(page.getByTestId('step')).toHaveCSS('animation-name', 'none')
  await expect(page.getByTestId('step')).toHaveCSS('transform', 'none')
})

test('an existing account never sees onboarding', async ({ page }) => {
  world.business = {
    owner_id: '00000000-0000-4000-8000-0000000000e1',
    name: 'Murphy Plastering',
    tax_mode: 'unset',
  }
  ew.profile = { trades: ['plasterer'], counties: ['dublin'], profile_complete: true }
  await signIn(page)
  await expect(page.getByRole('heading', { name: 'Murphy Plastering' })).toBeVisible()
  await expect(page).toHaveURL(/#\/home$/)
  await page.goto('/#/setup')
  await expect(page).toHaveURL(/#\/home$/)
})

test('the sign-in email is the business email from the first answer (round 10)', async ({
  page,
}) => {
  await signIn(page)
  await page.getByLabel("What's your business called?").fill('Pat Sample Plumbing')
  await next(page)
  expect(world.business).toMatchObject({ name: 'Pat Sample Plumbing', email: 'pat@example.com' })
  await page.getByRole('button', { name: 'Plumber', exact: true }).click()
  await next(page)
  await page.getByLabel('Find a county').fill('dub')
  await page.getByRole('button', { name: 'Dublin', exact: true }).click()
  await next(page)

  // The phone question, with the email he already gave; no "use email instead".
  await expect(page.getByLabel('What number can customers ring?')).toBeFocused()
  await expect(page.getByText('Your estimates also show pat@example.com')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Skip, email only' })).toBeVisible()
  await expect(page.getByRole('button', { name: /instead/ })).toHaveCount(0)
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))),
  )
  await snap(page, 'contact-question', false)
  await next(page)
  await expect(page.getByText('Enter a phone number, or tap Skip, email only.')).toBeVisible()
  // He can put another email on his estimates here.
  await page.getByRole('button', { name: 'Change the email on your estimates' }).click()
  await page.getByLabel('Email on your estimates').fill('office@example.com')
  await page.getByLabel('What number can customers ring?').fill('087 765 4321')
  await page.getByLabel('What number can customers ring?').press('Enter')
  await expect(page.getByRole('heading', { name: 'Do you charge VAT?' })).toBeVisible()
  expect(world.business).toMatchObject({ phone: '087 765 4321', email: 'office@example.com' })

  await page.getByRole('radio', { name: /^No\b/ }).check()
  await next(page)
  await page.getByRole('radio', { name: /^I put in one price/ }).check()
  await next(page)
  await page.getByRole('button', { name: 'Write your first estimate' }).click()
  await expect(page).toHaveURL(/#\/new$/)

  // Business details straight after: the email is there, saved.
  await page.goto('/#/account/business')
  await expect(page.getByLabel('Email')).toHaveValue('office@example.com')
  await expect(page.getByText(/The email you sign in with/)).toHaveCount(0)
  await page.getByLabel('Email').scrollIntoViewIfNeeded()
  await snap(page, 'business-details-new', false)
})

test('an existing account with no business email: shown, not saved until Save', async ({
  page,
}) => {
  world.business = {
    owner_id: '00000000-0000-4000-8000-0000000000e1',
    name: 'Murphy Plastering',
    phone: '087 123 4567',
    email: null,
    tax_mode: 'none',
  }
  ew.profile = {
    trades: ['plasterer'],
    trade_other: null,
    counties: ['dublin'],
    q3_work_interest: false,
    product_emails: false,
    profile_complete: true,
  }
  await signIn(page)
  await expect(page.getByRole('heading', { name: 'Murphy Plastering' })).toBeVisible()
  await page.goto('/#/account/business')
  await expect(page.getByLabel('Email')).toHaveValue('pat@example.com')
  await expect(
    page.getByText('The email you sign in with. It will show on your estimates once you tap Save.'),
  ).toBeVisible()
  expect(world.business?.email).toBeNull()
  await page.getByLabel('Email').scrollIntoViewIfNeeded()
  await snap(page, 'business-details-existing', false)
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible()
  expect(world.business?.email).toBe('pat@example.com')
})
