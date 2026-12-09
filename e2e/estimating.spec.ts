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

const BUSINESS = {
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

test.beforeEach(async ({ page, context }) => {
  world = newWorld()
  world.business = { ...BUSINESS }
  ew = newEstimatesWorld()
  await fakeBackend(page, world)
  await fakeEstimates(page, world, ew)
  // The share links open other apps; keep them off the network.
  await context.route('https://wa.me/**', (route) => route.fulfill({ status: 200, body: 'ok' }))
})

async function signIn(page: Page) {
  await page.goto('/#/sign-in')
  await page.getByLabel('Email').fill('trader@example.com')
  await page.getByRole('button', { name: 'Send code' }).click()
  await page.getByLabel('Six-digit code').fill(GOOD_CODE)
  await expect(page.getByRole('heading', { name: 'Murphy Plastering' })).toBeVisible()
}

test('dictated notes with no AI configured, through to a shared link and the customer view', async ({
  page,
}) => {
  await signIn(page)
  let taps = 0
  const tap = async (action: Promise<void>) => {
    taps += 1
    await action
  }

  await tap(page.getByRole('link', { name: 'New estimate' }).click())
  // Keyboard dictation arrives as text typed into the box.
  await page.getByLabel('The job').click()
  await page.keyboard.type(
    'Bathroom in Phibsboro for Aoife. Strip out the old suite. About 5 days, materials 1200.',
  )
  await expectNoSidewaysScroll(page)
  await snap(page, '06-notes', false)
  await tap(page.getByRole('button', { name: 'Read my notes' }).click())

  // Review: the reading was not available, so the notes are kept and the scope is by hand.
  await expect(
    page.getByText(
      'We could not read this automatically. Your notes are saved; fill in the scope below.',
    ),
  ).toBeVisible()
  expect(ew.processCalls[0]).toMatchObject({ input: { kind: 'text' } })
  await page.getByText('Your notes', { exact: true }).click()
  await expect(page.getByText(/Strip out the old suite\. About 5 days/)).toBeVisible()
  // The notes are on the estimate too: another phone (no local copy) still shows them.
  await expect.poll(() => ew.estimates[0]?.notes).toMatch(/^Bathroom in Phibsboro/)
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage))
      if (key.startsWith('q3.estimates.notes.')) localStorage.removeItem(key)
  })
  await page.reload()
  await page.getByText('Your notes', { exact: true }).click()
  await expect(page.getByText(/Strip out the old suite\. About 5 days/)).toBeVisible()

  await page.getByLabel('Job title').fill('Bathroom refit')
  await page.getByLabel('Customer name').fill('Aoife Byrne')
  await page.getByLabel('Add a line, like Strip out the old suite').fill('Strip out the old suite')
  await page.getByLabel('Add a line, like Strip out the old suite').press('Enter')
  await page.getByLabel('Add a line, like Supply of tiles').fill('Supply of tiles')
  await page.getByLabel('Add a line, like Supply of tiles').press('Enter')

  // Detailed costing first, prefilled from the business defaults.
  await expect(page.getByLabel('Daily pay (€)')).toHaveValue('300')
  await expect(page.getByLabel('Profit (%)')).toHaveValue('20')
  await page.getByLabel('Materials (€)').fill('1200')
  await page.getByLabel('Days', { exact: true }).fill('5')
  const result = page.getByRole('region', { name: 'Price result' })
  await expect(result).toContainText('€4,213.69')
  // Round 15: a tradesman's estimate offers three options (the library's prices, never a range).
  await expect(result).toContainText('Standard · your price€4,200')
  await expect(result).toContainText('Upgraded · +4.8%, €200 more€4,400')
  await expect(result).toContainText('Premium · +10.7%, €450 more€4,650')
  await expect(result).toContainText('Is €200 enough for the better fittings?')
  await expect(result).toContainText('VAT included')
  await expectNoSidewaysScroll(page)
  await snap(page, '07-review')
  await page.getByRole('heading', { name: 'The price' }).evaluate((el) => el.scrollIntoView())
  await snap(page, '08-pricing-detailed', false)

  // Single price keeps the detailed figures.
  await page.getByRole('button', { name: 'Single price' }).click()
  await page.getByLabel(/^Your price/).fill('4000')
  await expect(result).toContainText('Standard · your price€4,000')
  await expect(result).toContainText('Premium · +10%, €400 more€4,400')
  await page.getByRole('heading', { name: 'The price' }).evaluate((el) => el.scrollIntoView())
  await snap(page, '09-pricing-single', false)
  await page.getByRole('button', { name: 'Detailed costing' }).click()
  await expect(page.getByLabel('Materials (€)')).toHaveValue('1200')
  await expect(result).toContainText('Premium · +10.7%, €450 more€4,650')

  // Still needed until a way to send is chosen.
  await expect(page.getByRole('region', { name: 'Still needed before you send' })).toContainText(
    'How you will send it',
  )
  await page.getByRole('radio', { name: /WhatsApp/ }).check()
  await page.getByLabel("Customer's mobile").fill('087 123 4567')
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await expectNoSidewaysScroll(page)

  await tap(page.getByRole('button', { name: 'Check and send' }).click())
  await expect(
    page.getByRole('heading', { name: 'Send €4,200 · €4,400 · €4,650, VAT included?' }),
  ).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Bathroom refit' })).toBeVisible()
  await expectNoSidewaysScroll(page)
  await snap(page, '10-confirm')
  await tap(page.getByRole('button', { name: 'Yes, create the link' }).click())

  await expect(page.getByRole('heading', { name: 'Your link is ready' })).toBeVisible()
  expect(ew.publishCalls[0]).toMatchObject({
    confirmedLowerCents: 420000,
    confirmedUpperCents: 465000,
    channel: 'whatsapp',
    presentation: 'options',
    options: { trade: 'plasterer' },
  })
  const whatsApp = page.getByRole('link', { name: 'Send on WhatsApp' })
  await expect(whatsApp).toHaveAttribute('href', /^https:\/\/wa\.me\/353871234567\?text=Hi%20Aoife/)
  const url = await page.getByLabel('The link').inputValue()
  expect(url).toMatch(/\/#\/e\/[A-Za-z0-9_-]{43}$/)
  await expectNoSidewaysScroll(page)
  await snap(page, '11-share')
  const popup = page.waitForEvent('popup')
  await tap(whatsApp.click())
  await (await popup).close()
  await expect.poll(() => ew.sharedCalls).toBe(1)
  expect(taps).toBe(5)

  // The customer's page: the sender first, nothing about the job until the tap.
  await page.goto(url)
  await expect(
    page.getByRole('heading', { name: 'Murphy Plastering has sent you an estimate' }),
  ).toBeVisible()
  await expect(page.getByText('Bathroom refit')).toHaveCount(0)
  await expect(page.locator('meta[name=robots]')).toHaveAttribute('content', 'noindex, nofollow')
  await expectNoSidewaysScroll(page)
  await snap(page, '12-public-before')
  await page.getByRole('button', { name: 'View estimate' }).click()
  await expect(page.getByRole('heading', { name: 'Bathroom refit' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Choose an option' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Choose Premium' })).toBeVisible()
  await expect(page.getByText('Supply of tiles')).toBeVisible()
  await expectNoSidewaysScroll(page)
  await snap(page, '13-public-after')

  // History: viewed. Then withdraw the link from the estimate's page.
  await page.goto('/#/home')
  const item = page.getByRole('link', { name: /Bathroom refit/ })
  await expect(item).toContainText('Viewed by customer')
  await expect(item).toContainText('€4,200 · €4,400 · €4,650')
  await snap(page, '14-history')
  await item.click()
  await expect(page.getByText('Sending a revised version makes a new link')).toBeVisible()
  await page.getByRole('button', { name: 'Withdraw the link' }).click()
  await page.getByRole('button', { name: 'Yes, withdraw it' }).click()
  await expect(page.getByText('The link is withdrawn. It no longer opens.')).toBeVisible()
  await page.goto(url)
  await expect(page.getByRole('heading', { name: 'This estimate is not available' })).toBeVisible()
})

test('a link that is not available', async ({ page }) => {
  await page.goto(`/#/e/${'b'.repeat(43)}`)
  await expect(page.getByRole('heading', { name: 'This estimate is not available' })).toBeVisible()
  await expectNoSidewaysScroll(page)
})

test('notes read by the AI: suggested lines must be checked before sending', async ({ page }) => {
  ew.aiConfigured = true
  await signIn(page)
  await page.getByRole('link', { name: 'New estimate' }).click()
  await page
    .getByLabel('The job')
    .fill('Bathroom refit for Aoife in Phibsboro, materials 1200, 5 days.')
  await page.getByRole('button', { name: 'Read my notes' }).click()

  await expect(
    page.getByText('Here is what we read from your notes.', { exact: false }),
  ).toBeVisible()
  expect(ew.processCalls[0]).toMatchObject({ input: { kind: 'text' } })
  await expect(page.getByLabel('Job title')).toHaveValue('Bathroom refit')
  await expect(page.getByText('Nothing said about the extractor fan')).toBeVisible()
  await expect(page.getByText('Suggested lines still to check', { exact: false })).toBeVisible()

  // Figures from the notes are offered, never written without a tap.
  await expect(page.getByLabel('Materials (€)')).toHaveValue('')
  await page.getByRole('button', { name: 'Use Materials €1,200.00' }).click()
  await expect(page.getByLabel('Materials (€)')).toHaveValue('1200')

  for (const box of await page.getByRole('checkbox', { name: /^Keep line/ }).all())
    await box.check()
  await expect(page.getByText('Suggested lines still to check', { exact: false })).toHaveCount(0)
})

test('notes survive the app closing mid-dictation', async ({ page }) => {
  await signIn(page)
  await page.getByRole('link', { name: 'New estimate' }).click()
  await page.getByLabel('The job').click()
  await page.keyboard.type('Kitchen in Cabra, new worktops')
  await page.waitForTimeout(700)
  await page.reload()
  await expect(page.getByLabel('The job')).toHaveValue('Kitchen in Cabra, new worktops')
})

test('nothing in the app asks for the microphone', async ({ page }) => {
  await page.addInitScript(() => {
    ;(window as unknown as { micAsked: number }).micAsked = 0
    const devices = navigator.mediaDevices
    if (devices)
      devices.getUserMedia = async () => {
        ;(window as unknown as { micAsked: number }).micAsked += 1
        throw new DOMException('no', 'NotAllowedError')
      }
  })
  await signIn(page)
  await page.goto('/#/record')
  await expect(page.getByRole('heading', { name: 'New estimate' })).toBeVisible()
  expect(await page.evaluate(() => (window as unknown as { micAsked: number }).micAsked)).toBe(0)
})

test('saving never takes the editor off the screen: the field keeps the focus', async ({
  page,
}) => {
  await signIn(page)
  await page.getByRole('link', { name: 'New estimate' }).click()
  await page.getByLabel('The job').fill('Replace the bathroom suite in Phibsboro.')
  await page.getByRole('button', { name: 'Read my notes' }).click()
  const materials = page.getByLabel('Materials (€)')
  await expect(materials).toBeVisible()

  // A real connection takes a moment to write; the editor stays put while it does.
  ew.slowWritesMs = 600
  await materials.click()
  await materials.pressSequentially('12')
  await expect(page.getByText('Saving…')).toBeVisible()
  await expect(page.getByText('Saving your last changes')).toHaveCount(0)
  await expect(materials).toBeFocused()
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await expect(materials).toBeFocused()
  // Typing carries on in the same field after the save.
  await materials.pressSequentially('00')
  await expect(materials).toHaveValue('1200')
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await expect(materials).toBeFocused()
  ew.slowWritesMs = 0
})

test('edits made just before leaving the estimate are kept (UX review 6, finding 2)', async ({
  page,
}) => {
  // As a new trader who skipped the contact: "Still needed" offers Business details.
  world.business = { ...BUSINESS, phone: null, email: null }
  await signIn(page)
  await page.getByRole('link', { name: 'New estimate' }).click()
  await page.getByLabel('The job').fill('Replace the bathroom suite in Phibsboro.')
  await page.getByRole('button', { name: 'Read my notes' }).click()
  await expect(page.getByLabel('Materials (€)')).toBeVisible()
  const id = () => ew.estimates[0]?.id as string

  // The optional parts are folded to one line each (finding 3) and open with a tap.
  await expect(page.getByText('Based on (optional)')).toBeVisible()
  await expect(page.getByText('Other costs (optional)')).toBeVisible()
  await expect(page.getByLabel('Add a line, like Walls are sound')).toBeHidden()
  await page.getByText('The customer supplies (optional)').click()

  // VAT set from the saved defaults: one line, opened in place by Change. With three options
  // (round 15) there is no range slider on a tradesman's estimate.
  const terms = page.getByText('VAT included', { exact: true }).first()
  await expect(page.getByRole('button', { name: 'Change the VAT line' })).toBeVisible()
  await expect(page.getByRole('slider', { name: 'Price range' })).toHaveCount(0)
  await terms.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await snap(page, 'fixes/review-folded-line', false)
  await page.getByRole('button', { name: 'Change the VAT line' }).click()
  await expect(page.getByRole('slider', { name: 'Price range' })).toHaveCount(0)
  await expect(page.getByRole('radio', { name: /VAT included/ })).toBeChecked()
  await expect(page.getByLabel('Add a line, like Tiles and grout')).toBeVisible()
  await page.getByText('The customer supplies (optional)').click()

  // 1. Leaving by "Open Business details" while it still says "Saving soon…": written first.
  await page.getByLabel('Materials (€)').fill('1200')
  await expect(page.getByText('Saving soon…')).toBeVisible()
  await page.getByRole('link', { name: 'Open Business details' }).click()
  await expect(page.getByLabel('Business name')).toBeVisible()
  expect((ew.estimates[0]?.detailed_inputs as { materialsCents: number }).materialsCents).toBe(
    120000,
  )
  await page.goBack()
  await expect(page.getByLabel('Materials (€)')).toHaveValue('1200')

  // 2. Leaving by any other link on a slow connection: written in the background, and the
  // estimate opened again waits for it rather than starting from the row before it.
  ew.slowWritesMs = 1500
  await page.getByLabel('Days', { exact: true }).fill('5')
  await page.getByRole('link', { name: 'Your account', exact: true }).click()
  await page.goto(`/#/estimates/${id()}/edit`)
  await expect(page.getByLabel('Days', { exact: true })).toHaveValue('5')
  await expect(page.getByLabel('Materials (€)')).toHaveValue('1200')
  ew.slowWritesMs = 0

  // 3. The next edit keeps both.
  await page.getByLabel('Job title').fill('Bathroom refit')
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  expect(ew.estimates[0]?.detailed_inputs).toMatchObject({
    materialsCents: 120000,
    labour: { kind: 'days', days: 5 },
  })
})
