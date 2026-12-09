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
 * Round 21: deposit taken and start date (brief v1.7.0, slice 3).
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
const B = '88888888-8888-4888-8888-888888888882'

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

async function sendWith(page: Page, id: string, set?: (page: Page) => Promise<void>) {
  await page.goto(`/#/estimates/${id}/edit`)
  if (set) await set(page)
  return sendFromCheck(page, id)
}

async function chooseOption(page: Page, token: string, name: string) {
  await view(page, token)
  await page.getByRole('button', { name: `Choose ${name}` }).click()
}

/*
 * Round 21 (slice 3): the tradesman marks the deposit taken and sets a start date; his Next line,
 * the filled button and the Home chip follow; the customer's "What happens next" shows them done.
 */

const box = (page: Page) => page.getByRole('region', { name: /chose|accepted/ })
const steps = (page: Page) =>
  page.getByRole('region', { name: 'What happens next' }).getByRole('listitem')

/** A day ahead, as the date input takes it, and as the screens word it. */
function ahead(days: number) {
  const d = new Date()
  d.setUTCDate(d.getUTCDate() + days)
  const iso = d.toISOString().slice(0, 10)
  const at = new Date(`${iso}T12:00:00Z`)
  const f = (o: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat('en-IE', { timeZone: 'UTC', ...o }).format(at)
  const wd = f({ weekday: 'short' })
  const day = f({ day: 'numeric' })
  const mon = f({ month: 'short' })
  const yr = f({ year: 'numeric' })
  return {
    iso,
    short: `${wd} ${day} ${mon}`,
    chip: `${day} ${mon}`,
    full: `${wd} ${day} ${mon} ${yr}`,
  }
}

async function chooseAndOpenJob(page: Page, option = 'Standard') {
  await signIn(page)
  const token = await sendWith(page, A, async (p) => {
    await p.getByLabel('How long will the job take? (optional)').fill('6')
  })
  await chooseOption(page, token, option)
  await page.getByRole('button', { name: `Send: I choose ${option}` }).click()
  await expect(page.getByRole('heading', { name: 'Here is your quote' })).toBeFocused()
  await page.goto(`/#/estimates/${A}`)
  return token
}

test('deposit taken and a start date: his box, the chip and the customer page', async ({
  page,
}) => {
  ew.planless = false
  ew.estimates.push(draft(A, { single_inputs: { centralCents: 1000000 } }))
  const token = await chooseAndOpenJob(page)
  const start = ahead(34)
  const next = box(page).getByText(/^(Next:|Starts)/)
  const ring = box(page).getByRole('link', { name: 'Ring Aoife' })
  const whatsapp = box(page).getByRole('link', { name: 'Message on WhatsApp' })
  const filled = async () =>
    (await ring.getAttribute('class')) !== (await whatsapp.getAttribute('class'))

  await expect(next).toHaveText(
    'Next: ring to take the 10% deposit (€1,000) and agree a start date.',
  )
  expect(await filled()).toBe(true)
  await expect(box(page)).toContainText('Your customer sees this on their quote link.')
  await both(page, 'job-before')

  // Deposit: asked first, Go back returns, then taken.
  await box(page).getByRole('button', { name: 'Mark deposit taken' }).click()
  const confirm = page.getByRole('alertdialog')
  await expect(
    confirm.getByText('Mark the €1,000 deposit as taken? Your customer will see this.'),
  ).toBeFocused()
  await both(page, 'job-deposit-confirm')
  await confirm.getByRole('button', { name: 'Go back' }).click()
  await box(page).getByRole('button', { name: 'Mark deposit taken' }).click()
  await page.getByRole('button', { name: 'Yes, mark it taken' }).click()
  await expect(box(page).getByText(/^€1,000 deposit taken \d+ \w+\.$/)).toBeVisible()
  await expect(box(page).getByRole('button', { name: 'Mark deposit taken' })).toHaveCount(0)
  await expect(next).toHaveText('Next: ring to agree a start date.')
  expect(await filled()).toBe(true)

  // A past date is refused on the phone.
  await box(page).getByRole('button', { name: 'Set a start date' }).click()
  const field = page.getByLabel('Start date', { exact: true })
  await expect(field).toBeFocused()
  await expect(field).toHaveAttribute('type', 'date')
  await field.fill(ahead(-2).iso)
  await page.getByRole('button', { name: 'Save the start date' }).click()
  await expect(page.getByRole('alert')).toHaveText('Pick today or a later date.')
  await field.fill(start.iso)
  await both(page, 'job-date-form')
  await page.getByRole('button', { name: 'Save the start date' }).click()
  await expect(box(page).getByText(`Start date: ${start.full}.`)).toBeVisible()
  await expect(next).toHaveText(`Starts ${start.short}.`)
  // Nothing outstanding: Ring stays, no longer filled.
  await expect(ring).toBeVisible()
  expect(await filled()).toBe(false)
  await expectNoSidewaysScroll(page)
  await both(page, 'job-done', true)

  // Home: the chip reads the date.
  await page.goto('/#/home')
  await expect(page.getByRole('link', { name: /Bathroom refit/ })).toContainText(
    `Starts ${start.chip}`,
  )
  await both(page, 'home-chip')

  // The customer: both steps done, visibly and to screen readers; the rest as they are.
  await view(page, token)
  await expect(page.getByRole('heading', { level: 1, name: 'Here is your quote' })).toBeVisible()
  await expect(steps(page)).toHaveText([
    'Pat Sample Plumbing has been told you chose Standard, and will be in touch.',
    /^Done Pat Sample Plumbing has marked your deposit of €1,000 as received on \d+ \w+\.$/,
    `Done Start date: ${start.full}.`,
    "Pay the rest as set out under How you'd pay.",
  ])
  await both(page, 'customer-done', true)
  await page.emulateMedia({ media: 'print' })
  await expect(steps(page).nth(2)).toContainText(`Done Start date: ${start.full}.`)
  await settle(page)
  await snap(page, 'customer-done-print', true)
  await page.emulateMedia({ media: 'screen' })

  // Undo and clear: back to the buttons, the chip back to the choice.
  await page.goto(`/#/estimates/${A}`)
  // Where an updated quote is sent, he is told the marks start again.
  await box(page).getByRole('button', { name: 'Send an updated quote' }).click()
  await expect(page.getByRole('alertdialog')).toContainText(
    'An updated quote starts with no deposit taken and no start date. Mark them again once it is accepted.',
  )
  await page.getByRole('button', { name: 'Go back' }).click()
  await box(page).getByRole('button', { name: 'Not taken after all' }).click()
  await expect(box(page).getByRole('button', { name: 'Mark deposit taken' })).toBeVisible()
  await expect(next).toHaveText(`Starts ${start.short}. Next: ring to take the deposit (€1,000).`)
  expect(await filled()).toBe(true)
  await page.goto('/#/home')
  await expect(page.getByRole('link', { name: /Bathroom refit/ })).toContainText(
    `Starts ${start.chip}`,
  )
  await page.goto(`/#/estimates/${A}`)
  await box(page).getByRole('button', { name: 'Clear' }).click()
  await expect(box(page).getByRole('button', { name: 'Set a start date' })).toBeVisible()
  await page.goto('/#/home')
  await expect(page.getByRole('link', { name: /Bathroom refit/ })).toContainText('Chose Standard')
  await view(page, token)
  await expect(page.getByText('Done', { exact: true })).toHaveCount(0)
})

test('deposit taken alone reads "Deposit taken"; no deposit has no deposit control', async ({
  page,
}) => {
  ew.estimates.push(draft(A))
  await chooseAndOpenJob(page)
  await box(page).getByRole('button', { name: 'Mark deposit taken' }).click()
  await page.getByRole('button', { name: 'Yes, mark it taken' }).click()
  await expect(box(page).getByRole('button', { name: 'Not taken after all' })).toBeVisible()
  await page.goto('/#/home')
  await expect(page.getByRole('link', { name: /Bathroom refit/ })).toContainText('Deposit taken')

  ew.estimates.push(draft(B, { customer_name: 'Liam Sample' }))
  const token = await sendWith(page, B, async (p) => {
    await p.getByRole('slider', { name: /percentage of the option chosen/i }).fill('0')
  })
  await chooseOption(page, token, 'Standard')
  await page.getByRole('button', { name: 'Send: I choose Standard' }).click()
  await page.goto(`/#/estimates/${B}`)
  await expect(box(page).getByText('Next: ring to agree a start date.')).toBeVisible()
  await expect(box(page).getByRole('button', { name: 'Mark deposit taken' })).toHaveCount(0)
  await box(page).getByRole('button', { name: 'Set a start date' }).click()
  await page.getByLabel('Start date', { exact: true }).fill(ahead(3).iso)
  await page.getByRole('button', { name: 'Save the start date' }).click()
  await expect(box(page).getByText(`Starts ${ahead(3).short}.`)).toBeVisible()
  await both(page, 'job-zero-deposit')
})

test('an accepted hand-sent quote: a start date only, shown done on the quote', async ({
  page,
}) => {
  ew.estimates.push(draft(A))
  await signIn(page)
  await sendFromCheck(page, A)
  await page.goto(`/#/estimates/${A}/quote`)
  await page.getByLabel(/^Your price/).fill('9800')
  await page.getByRole('button', { name: 'Check and send' }).click()
  await page.getByRole('button', { name: 'Yes, create the quote link' }).click()
  const quoteToken = (await page.getByLabel('The link').inputValue()).split('/').pop() ?? ''
  await page.goto(`/#/q/${quoteToken}`)
  await page.reload()
  await page.getByRole('button', { name: 'Accept the quote' }).click()
  await page.getByRole('button', { name: 'Send: I accept the quote' }).click()
  await page.goto(`/#/estimates/${A}`)
  const quoteBox = page.getByRole('region', { name: /^Quote Q-0001/ })
  await expect(quoteBox.getByText('Your next step: agree a start date.')).toBeVisible()
  await expect(quoteBox.getByRole('button', { name: 'Mark deposit taken' })).toHaveCount(0)
  await quoteBox.getByRole('button', { name: 'Set a start date' }).click()
  await page.getByLabel('Start date', { exact: true }).fill(ahead(10).iso)
  await page.getByRole('button', { name: 'Save the start date' }).click()
  await expect(quoteBox.getByText(`Starts ${ahead(10).short}.`)).toBeVisible()
  await both(page, 'hand-job-date', true)
  await page.goto(`/#/q/${quoteToken}`)
  await page.reload()
  await expect(page.getByText(`Done Start date: ${ahead(10).full}.`)).toBeVisible()
  await expect(page.getByText(/will be in touch to agree a start date/)).toHaveCount(0)
  await both(page, 'hand-customer-date', true)
})

test('an older server (no new fields): as before, no controls', async ({ page }) => {
  ew.olderServer = true
  ew.estimates.push(draft(A))
  await signIn(page)
  const token = await sendFromCheck(page, A)
  await chooseOption(page, token, 'Standard')
  await page.getByRole('button', { name: 'Send: I choose Standard' }).click()
  await expect(page.getByRole('heading', { name: 'Here is your quote' })).toBeFocused()
  await expect(page.getByText('Done', { exact: true })).toHaveCount(0)
  await page.goto(`/#/estimates/${A}`)
  await expect(
    box(page).getByText('Next: ring to take the 10% deposit (€950) and agree a start date.'),
  ).toBeVisible()
  await expect(box(page).getByRole('button', { name: 'Mark deposit taken' })).toHaveCount(0)
  await expect(box(page).getByRole('button', { name: 'Set a start date' })).toHaveCount(0)
})
