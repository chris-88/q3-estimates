import { expect, test, type Page } from '@playwright/test'
import { GOOD_CODE, fakeBackend, newWorld, snap, type World } from './fake-backend'
import { fakeEstimates, newEstimatesWorld, type EstimatesWorld } from './fake-estimates'

/*
 * Round 20: Email me a copy (UX review 10, mock 3).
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

async function both(page: Page, name: string, full = false) {
  await settle(page)
  await snap(page, name, full)
  const size = page.viewportSize()
  await page.setViewportSize({ width: 360, height: 640 })
  await settle(page)
  await snap(page, `${name}-360`, full)
  if (size) await page.setViewportSize(size)
}

async function chooseOption(page: Page, token: string, name: string) {
  await view(page, token)
  await page.getByRole('button', { name: `Choose ${name}` }).click()
}

/*
 * Round 20: "Email me a copy" beside Share (UX review 10, mock 3), against the fake's
 * public-quote-email as docs/backend.md sets it out.
 */

const form = (page: Page) => page.getByRole('form', { name: 'Email me a copy' })
const field = (page: Page) => page.getByLabel('Your email address')
const emailButton = (page: Page) => page.getByRole('button', { name: 'Email me a copy' })

async function stored(page: Page) {
  return page.evaluate(
    () => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }),
  )
}

test('the chosen quote: email a copy, cancel, a slip, sent, then the limit', async ({ page }) => {
  ew.estimates.push(draft(A))
  await signIn(page)
  const token = await sendFromCheck(page, A)
  await chooseOption(page, token, 'Upgraded')
  await page.getByRole('button', { name: 'Send: I choose Upgraded' }).click()
  await expect(page.getByRole('heading', { name: 'Here is your quote' })).toBeFocused()

  // Side by side, Save as PDF beneath.
  const share = page.getByRole('button', { name: 'Share' })
  const [e, s] = [await emailButton(page).boundingBox(), await share.boundingBox()]
  expect(e && s && Math.abs(e.y - s.y) < 1 && e.x < s.x).toBe(true)
  const save = await page.getByRole('button', { name: 'Save as PDF or print' }).boundingBox()
  expect(save && e && save.y > e.y + e.height).toBe(true)
  await emailButton(page).scrollIntoViewIfNeeded()
  await both(page, 'keep-a-copy')

  // Opens in place, focus in the field; Cancel puts it back on the button.
  await emailButton(page).click()
  await expect(field(page)).toBeFocused()
  await expect(field(page)).toHaveAttribute('type', 'email')
  await expect(field(page)).toHaveAttribute('autocomplete', 'email')
  await expect(field(page)).toHaveAttribute('inputmode', 'email')
  await expect(form(page)).toContainText(
    "We'll email this quote to you once. Your address is used only to send it. It is not kept or passed on.",
  )
  await form(page).evaluate((el) => el.scrollIntoView({ block: 'end' }))
  await both(page, 'email-form', true)
  await field(page).fill('aoife@example.com')
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(form(page)).toHaveCount(0)
  await expect(emailButton(page)).toBeFocused()

  // A slip: said beside the field, no request spent.
  await emailButton(page).click()
  await expect(field(page)).toHaveValue('')
  await field(page).fill('aoife@example')
  await page.getByRole('button', { name: 'Send me the quote' }).click()
  await expect(page.getByRole('alert')).toHaveText(
    'That email address does not look right. Check it and try again.',
  )
  await expect(field(page)).toHaveAttribute('aria-invalid', 'true')
  expect(ew.emailCalls).toHaveLength(0)
  await form(page).evaluate((el) => el.scrollIntoView({ block: 'end' }))
  await both(page, 'email-bad-address', true)

  // Sent: the masked address, announced; the field gone and the address kept nowhere.
  await field(page).fill('aoife@example.com')
  await page.getByRole('button', { name: 'Send me the quote' }).click()
  const said = page.locator('output').filter({ hasText: 'Sent to' })
  await expect(said).toHaveText(
    'Sent to a••••@example.com.Not there in a few minutes? Check your spam folder, or use Share.',
  )
  await expect(said).toHaveAttribute('aria-live', 'polite')
  await expect(form(page)).toHaveCount(0)
  expect(ew.emailCalls[0]).toEqual({ estimateToken: token, email: 'aoife@example.com' })
  expect(await stored(page)).not.toContain('aoife@example.com')
  await both(page, 'email-sent')

  // Hidden in print.
  await page.emulateMedia({ media: 'print' })
  await expect(emailButton(page)).toBeHidden()
  await expect(said).toBeHidden()
  await page.emulateMedia({ media: 'screen' })

  // Three a link: the fourth is refused, plainly.
  for (const n of [2, 3]) {
    await emailButton(page).click()
    await expect(field(page)).toHaveValue('')
    await field(page).fill(`aoife${n}@example.com`)
    await page.getByRole('button', { name: 'Send me the quote' }).click()
    await expect(said).toBeVisible()
  }
  await emailButton(page).click()
  await field(page).fill('aoife@example.com')
  await page.getByRole('button', { name: 'Send me the quote' }).click()
  await expect(page.getByRole('alert')).toHaveText(
    'This quote has been emailed as many times as it can be. Use Share or Save as PDF.',
  )
  await both(page, 'email-limit', true)

  // Reopened later: the same, read by the estimate's token.
  await view(page, token)
  await expect(page.getByRole('heading', { level: 1, name: 'Here is your quote' })).toBeVisible()
  await expect(emailButton(page)).toBeVisible()
  await expect(said).toHaveCount(0)
})

test('the relay refuses it; a server without the function; rate limited', async ({ page }) => {
  ew.estimates.push(draft(A))
  ew.emailRelayRefuses = true
  await signIn(page)
  const token = await sendFromCheck(page, A)
  await chooseOption(page, token, 'Standard')
  await page.getByRole('button', { name: 'Send: I choose Standard' }).click()
  await emailButton(page).click()
  await field(page).fill('aoife@example.com')
  await page.getByRole('button', { name: 'Send me the quote' }).click()
  await expect(page.getByRole('alert')).toHaveText(
    'The email could not be sent to that address. Check it, or use Share.',
  )
  await expect(page.getByText(/^Sent to/)).toHaveCount(0)
  await expect(field(page)).toHaveValue('aoife@example.com')
  await both(page, 'email-not-sent', true)

  ew.noEmailFunction = true
  await page.getByRole('button', { name: 'Send me the quote' }).click()
  await expect(page.getByRole('alert')).toHaveText(
    'This quote cannot be emailed. Use Share or Save as PDF.',
  )

  ew.noEmailFunction = false
  await page.route('**/functions/v1/public-quote-email', (route) =>
    route.fulfill({ status: 429, json: { error: 'rate_limited' } }),
  )
  await page.getByRole('button', { name: 'Send me the quote' }).click()
  await expect(page.getByRole('alert')).toHaveText(
    'Too many tries from this connection. Wait a few minutes, then try again.',
  )
})

test('a quote sent by hand: Email me a copy by the quote token', async ({ page }) => {
  ew.estimates.push(draft(A))
  await signIn(page)
  await sendFromCheck(page, A)
  await page.goto(`/#/estimates/${A}/quote`)
  await page.getByLabel(/^Your price/).fill('9800')
  await page.getByRole('button', { name: 'Check and send' }).click()
  await page.getByRole('button', { name: 'Yes, create the quote link' }).click()
  await expect(page.getByRole('heading', { name: 'Your quote link is ready' })).toBeVisible()
  // The trader's preview has no Keep a copy.
  const quoteToken = (await page.getByLabel('The link').inputValue()).split('/').pop() ?? ''
  await page.goto(`/#/q/${quoteToken}`)
  await page.reload()
  await emailButton(page).click()
  await field(page).fill('aoife@example.com')
  await field(page).press('Enter')
  await expect(page.getByText('Sent to a••••@example.com.')).toBeVisible()
  expect(ew.emailCalls[0]).toEqual({ token: quoteToken, email: 'aoife@example.com' })
  await both(page, 'hand-quote-sent', true)
})
