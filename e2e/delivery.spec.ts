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
 * Round 18: delivering the quote after a choice (UX review 10, slice 1): the page is the quote,
 * worth keeping, with what happens next; the tradesman reads that they have it on their link.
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

async function sendWith(page: Page, id: string, set?: (page: Page) => Promise<void>) {
  await page.goto(`/#/estimates/${id}/edit`)
  if (set) await set(page)
  return sendFromCheck(page, id)
}

async function chooseOption(page: Page, token: string, name: string) {
  await view(page, token)
  await page.getByRole('button', { name: `Choose ${name}` }).click()
}

const steps = (page: Page) =>
  page.getByRole('region', { name: 'What happens next' }).getByRole('listitem')

test('after choosing: Here is your quote, keep a copy, what happens next, and print', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  ew.estimates.push(draft(A))
  await signIn(page)
  const token = await sendWith(page, A, (p) =>
    p.getByRole('slider', { name: /percentage of the option chosen/i }).fill('25'),
  )
  await chooseOption(page, token, 'Upgraded')
  await expect(
    page.getByText(
      'Your quote at this price shows on this page as soon as you send. You can keep a copy.',
    ),
  ).toBeVisible()
  await expect(page.getByText(/You'll get a quote from/)).toHaveCount(0)
  await both(page, 'confirm')
  await page.getByRole('button', { name: 'Send: I choose Upgraded' }).click()

  await expect(page.getByRole('heading', { level: 1, name: 'Here is your quote' })).toBeFocused()
  await expect(page.getByText(/^Quote Q-0001 · .+ · Bathroom refit$/)).toBeVisible()
  await expect(steps(page)).toHaveText([
    'Pat Sample Plumbing has been told you chose Upgraded, and will be in touch.',
    "Pay the 25% deposit of €2,500 to Pat Sample Plumbing. They'll tell you how.",
    'Agree a start date with them.',
  ])
  // Round 20: Email me a copy sits beside Share (e2e/email-copy.spec.ts).
  await expect(page.getByRole('button', { name: 'Email me a copy' })).toBeVisible()
  await expectNoSidewaysScroll(page)
  await both(page, 'chosen', true)

  // Share: no share sheet here, so the link is copied and the page says so.
  await page.getByRole('button', { name: 'Share' }).click()
  await expect(
    page.getByText('Link copied. Paste it into a message or a note to keep it.'),
  ).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(page.url())

  // Save as PDF or print: the phone's print sheet on the print layout.
  await page.evaluate(() => {
    ;(window as unknown as { printed: number }).printed = 0
    window.print = () => {
      ;(window as unknown as { printed: number }).printed += 1
    }
  })
  await page.getByRole('button', { name: 'Save as PDF or print' }).click()
  expect(await page.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(1)
  await page.emulateMedia({ media: 'print' })
  await expect(page.getByRole('button')).toHaveCount(0)
  for (const text of [
    'Pat Sample Plumbing',
    'Quote',
    'Quote: Upgraded',
    '€10,000',
    'VAT included',
    "Pay the 25% deposit of €2,500 to Pat Sample Plumbing. They'll tell you how.",
    "What's included",
    'Not included',
    'Upgraded means',
  ])
    await expect(page.getByText(text, { exact: true }).first()).toBeVisible()
  await expect(page.getByText(/^Good until /)).toBeVisible()
  await expect(page.getByRole('link', { name: '087 765 4321' })).toBeVisible()
  await settle(page)
  await snap(page, 'print-layout', true)
  const dir = process.env.SCREENSHOT_DIR
  const pdf = await page.pdf({ format: 'A4', ...(dir ? { path: `${dir}/print-layout.pdf` } : {}) })
  const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length
  expect(pages).toBeGreaterThanOrEqual(1)
  expect(pages).toBeLessThanOrEqual(2)
  await page.emulateMedia({ media: 'screen' })

  // Reopening shows the same page.
  await view(page, token)
  await expect(page.getByRole('heading', { level: 1, name: 'Here is your quote' })).toBeVisible()
  await expect(steps(page)).toHaveCount(3)
  await both(page, 'reopened', true)

  // The tradesman: "They have quote … on their link", and ring.
  await page.goto('/#/home')
  const card = page.getByRole('region', { name: /chose Upgraded for Bathroom refit/ })
  await expect(card).toContainText(
    'They have quote Q-0001 on their link. Next: ring to take the 25% deposit (€2,500) and agree a start date.',
  )
  await expect(card).not.toContainText('has been sent')
  await both(page, 'trader-home')
  await card.getByRole('link').click()
  const box = page.getByRole('region', {
    name: 'Aoife chose Upgraded: €10,000. They have quote Q-0001 on their link.',
  })
  await expect(box).toContainText(
    'Next: ring to take the 25% deposit (€2,500) and agree a start date.',
  )
  await expect(box.getByRole('link', { name: 'Ring Aoife' })).toHaveCSS(
    'background-color',
    'rgb(0, 0, 0)',
  )
  await both(page, 'trader-job')
})

test('the share sheet where the phone has one; materials and zero in what happens next', async ({
  page,
}) => {
  await page.addInitScript(() => {
    ;(window as unknown as { shared: unknown[] }).shared = []
    Object.defineProperty(navigator, 'share', {
      value: (data: unknown) => {
        ;(window as unknown as { shared: unknown[] }).shared.push(data)
        return Promise.resolve()
      },
    })
  })
  ew.estimates.push(draft(A, detailed), draft(B, { customer_name: 'Liam Sample' }))
  await signIn(page)
  const a = await sendWith(page, A, (p) =>
    p.getByRole('radio', { name: 'The cost of materials' }).check(),
  )
  const b = await sendWith(page, B, (p) =>
    p.getByRole('slider', { name: /percentage of the option chosen/i }).fill('0'),
  )

  await chooseOption(page, a, 'Premium')
  await page.getByRole('button', { name: 'Send: I choose Premium' }).click()
  await expect(steps(page).nth(1)).toHaveText(
    "Pay the deposit of €1,200 to Pat Sample Plumbing. They'll tell you how.",
  )
  await expect(page.locator('main')).not.toContainText(/material/i)
  await page.getByRole('button', { name: 'Share' }).click()
  const shared = await page.evaluate(() => (window as unknown as { shared: unknown[] }).shared)
  expect(shared).toEqual([{ title: 'Your quote from Pat Sample Plumbing', url: page.url() }])
  await both(page, 'chosen-materials', true)

  await chooseOption(page, b, 'Standard')
  await expect(
    page.getByText('Pat Sample Plumbing will be in touch to agree a start date.'),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Send: I choose Standard' }).click()
  await expect(steps(page)).toHaveText([
    'Pat Sample Plumbing has been told you chose Standard, and will be in touch.',
    'Agree a start date with them.',
  ])
  await expect(page.getByText(/deposit/i)).toHaveCount(0)
  await both(page, 'chosen-zero', true)
  await page.goto('/#/home')
  // Two answers make one card; each choice keeps its own next line.
  await expect(page.getByText(/on their link\. Next: ring to agree a start date\.$/)).toBeVisible()
  await expect(
    page.getByText(
      /on their link\. Next: ring to take the deposit \(€1,200\) and agree a start date\.$/,
    ),
  ).toBeVisible()
})

test('a chosen quote past its good-until date still shows, and says so', async ({ page }) => {
  ew.estimates.push(draft(A))
  await signIn(page)
  const token = await sendFromCheck(page, A)
  await chooseOption(page, token, 'Standard')
  await page.getByRole('button', { name: 'Send: I choose Standard' }).click()
  await expect(page.getByRole('heading', { name: 'Here is your quote' })).toBeVisible()
  // Twenty days past good-until: inside the 30-day window (round 17).
  const past = new Date(Date.now() - 20 * 86_400_000).toISOString().slice(0, 10)
  const q = ew.quotes[0] as Record<string, unknown>
  q.valid_until = past
  ;(q.snapshot as Record<string, unknown>).validUntil = past
  await view(page, token)
  await expect(page.getByRole('region', { name: 'Quote: Standard' })).toBeVisible()
  await expect(
    page.getByText(
      'That date has passed. Ring Pat Sample Plumbing to check the price still stands.',
    ),
  ).toBeVisible()
  await both(page, 'chosen-lapsed', true)
})

test('a quote sent by hand: Here is your quote and Keep a copy; accept and no unchanged', async ({
  page,
}) => {
  ew.estimates.push(draft(A))
  await signIn(page)
  await sendFromCheck(page, A)
  await page.goto(`/#/estimates/${A}/quote`)
  await page.getByLabel(/^Your price/).fill('9800')
  await page.getByRole('button', { name: 'Check and send' }).click()
  await page.getByRole('button', { name: 'Yes, create the quote link' }).click()
  await expect(page.getByRole('heading', { name: 'Your quote link is ready' })).toBeVisible()
  const quoteToken = (await page.getByLabel('The link').inputValue()).split('/').pop() ?? ''
  await page.goto(`/#/q/${quoteToken}`)
  await page.reload()
  await expect(page.getByRole('heading', { level: 1, name: 'Here is your quote' })).toBeVisible()
  await expect(page.getByText(/^Quote Q-0001 · .+ · Bathroom refit$/)).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Keep a copy' })).toBeVisible()
  await both(page, 'hand-quote', true)
  await page.emulateMedia({ media: 'print' })
  await expect(page.getByRole('button')).toHaveCount(0)
  await settle(page)
  await snap(page, 'hand-quote-print', true)
  await page.emulateMedia({ media: 'screen' })
  await page.getByRole('button', { name: 'Accept the quote' }).click()
  await page.getByRole('button', { name: 'Send: I accept the quote' }).click()
  await expect(page.getByText(/^You accepted this quote on/)).toBeVisible()
})
