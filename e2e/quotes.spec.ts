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
 * Round 14: the tradesman sends a quote (one exact price); the customer accepts it or says no.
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
  range_pct: 10,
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
  range_pct: 10,
  tax_mode: null,
  tax_rate_pct: null,
  current_version_id: null,
  published_at: null,
  created_at: '2026-12-08T10:00:00Z',
  updated_at: '2026-12-08T10:00:00Z',
  ...over,
})

const A = '77777777-7777-4777-8777-777777777771'
const B = '77777777-7777-4777-8777-777777777772'

test.beforeEach(async ({ page }) => {
  world = newWorld()
  world.business = { ...BUSINESS }
  ew = newEstimatesWorld()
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

async function sendEstimate(page: Page, id: string): Promise<string> {
  await page.goto(`/#/estimates/${id}/send`)
  await page.getByRole('button', { name: 'Yes, create the link' }).click()
  await expect(page.getByRole('heading', { name: 'Your link is ready' })).toBeVisible()
  return (await page.getByLabel('The link').inputValue()).split('/').pop() ?? ''
}

async function askForQuote(page: Page, token: string) {
  await page.goto(`/#/e/${token}`)
  await page.reload()
  await page.getByRole('button', { name: 'View estimate' }).click()
  await page.getByRole('button', { name: "Yes, I'd like a quote" }).click()
  await page.getByRole('button', { name: "Send: yes, I'd like a quote" }).click()
  await expect(page.getByText(/^You asked for a quote on/)).toBeVisible()
}

/** From the job screen: type the price and send; returns the quote's token. */
async function sendQuote(page: Page, id: string, euros: string): Promise<string> {
  await page.goto(`/#/estimates/${id}/quote`)
  await page.getByLabel(/^Your price/).fill(euros)
  await page.getByRole('button', { name: 'Check and send' }).click()
  await page.getByRole('button', { name: 'Yes, create the quote link' }).click()
  await expect(page.getByRole('heading', { name: 'Your quote link is ready' })).toBeVisible()
  return (await page.getByLabel('The link').inputValue()).split('/').pop() ?? ''
}

const settle = (page: Page) =>
  page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)))

test('a quote end to end: send, the customer accepts, he sees it', async ({ page }) => {
  ew.estimates.push(draft(A))
  await signIn(page)
  const estimateToken = await sendEstimate(page, A)
  await askForQuote(page, estimateToken)

  // The job: inside the Wants a quote box, Send a quote is the one filled button.
  await page.goto(`/#/estimates/${A}`)
  const box = page.getByRole('region', { name: /^Aoife asked for a quote on/ })
  const send = box.getByRole('link', { name: 'Send a quote' })
  await expect(send).toHaveCSS('background-color', 'rgb(0, 0, 0)')
  await expect(box.getByRole('link', { name: 'Ring Aoife' })).not.toHaveCSS(
    'background-color',
    'rgb(0, 0, 0)',
  )
  await settle(page)
  await snap(page, 'job-wants-quote', false)
  await send.click()

  // The quote screen: one typed price, never prefilled, labelled by the tax mode.
  await expect(page.getByRole('heading', { name: 'Quote for Bathroom refit' })).toBeVisible()
  const price = page.getByLabel('Your price, VAT included (€)')
  await expect(price).toHaveValue('')
  await expect(page.getByText(/^Your estimate was €\S+ – €\S+\.$/)).toBeVisible()
  await price.fill('20000')
  await expect(
    page.getByText(/^€20,000 is €\S+ above your estimate\. That's fine if the job changed/),
  ).toBeVisible()
  await price.fill('9800')
  await expect(page.getByText(/above your estimate|below your estimate/)).toHaveCount(0)
  await expect(page.getByText('€9,800, VAT included')).toBeVisible()
  await expect(page.getByText(/· 2 from your estimate/)).toBeVisible()
  await page
    .getByLabel('Note for your customer (optional)')
    .fill('The floor needs levelling.\n<i>Thanks</i>')
  await expectNoSidewaysScroll(page)
  await settle(page)
  await snap(page, 'quote-screen', false)
  await page.getByRole('button', { name: 'Check and send' }).click()
  await expect(page.getByRole('heading', { name: 'Send this quote to Aoife?' })).toBeFocused()
  await expect(
    page.getByText(
      "If Aoife accepts, you've agreed to do this work for this price. Check it's right.",
    ),
  ).toBeVisible()
  await settle(page)
  await snap(page, 'quote-confirm', false)
  await page.getByRole('button', { name: 'Yes, create the quote link' }).click()
  await expect(page.getByRole('heading', { name: 'Your quote link is ready' })).toBeVisible()
  await expect(page.getByText(/^Quote Q-0001, good until/)).toBeVisible()
  // The share message carries no price.
  const wa = await page.getByRole('link', { name: 'Send on WhatsApp' }).getAttribute('href')
  expect(decodeURIComponent(wa ?? '')).toMatch(
    /your quote for Bathroom refit from Pat Sample Plumbing/,
  )
  expect(decodeURIComponent(wa ?? '')).not.toMatch(/€|9,800|9800/)
  expect(ew.quoteCalls[0]).toMatchObject({ priceCents: 980000, estimateId: A })
  await settle(page)
  await snap(page, 'quote-share', false)
  const quoteToken = (await page.getByLabel('The link').inputValue()).split('/').pop() ?? ''

  // The customer: the price first, one exact price, the note as plain text.
  await page.goto(`/#/q/${quoteToken}`)
  await page.reload()
  await expect(page.getByText(/^Quote Q-0001 · /)).toBeVisible()
  const priceBox = page.getByRole('region', { name: 'Quote: the price for this work' })
  await expect(priceBox).toContainText('€9,800')
  await expect(priceBox).toContainText('VAT included')
  await expect(priceBox).toContainText(/Good until \w{3} \d+ \w{3} \d{4}/)
  await expect(page.getByText(/^This is one exact price, not a range\./)).toBeVisible()
  await expect(page.getByText(/<i>Thanks<\/i>/)).toBeVisible()
  await expect(page.locator('main i')).toHaveCount(0)
  await expect(
    page.getByText(/The work is agreed between you and Pat Sample Plumbing\./),
  ).toBeVisible()
  await expect(page.getByText(/Q3/)).toHaveCount(1) // the footer only
  await expectNoSidewaysScroll(page)
  await settle(page)
  await snap(page, 'customer-quote', false)
  await page.getByRole('button', { name: 'Accept the quote' }).click()
  await expect(
    page.getByRole('heading', { name: 'Accept this quote for €9,800, VAT included?' }),
  ).toBeFocused()
  await page.getByLabel('Anything to add? (optional)').fill('Could you start after the 6th?')
  await page.getByRole('button', { name: 'Send: I accept the quote' }).click()
  await expect(page.getByText(/^You accepted this quote on \d+ \w+ at \d\d:\d\d\.$/)).toBeVisible()
  await expect(page.locator('output').filter({ hasText: 'You accepted this quote' })).toBeFocused()
  await expect(
    page.getByText('Pat Sample Plumbing will be in touch to agree a start date.'),
  ).toBeVisible()
  await settle(page)
  await snap(page, 'customer-accepted', false)

  // The tradesman: the card first, the chip, the job screen.
  await page.goto('/#/home')
  const card = page.getByRole('region', {
    name: 'Aoife Byrne accepted your quote for Bathroom refit: €9,800',
  })
  await expect(card).toBeVisible()
  await expect(card).toContainText('Your next step: agree a start date.')
  await expect(card.getByRole('button')).toHaveCount(0)
  const top = async (l: ReturnType<Page['getByRole']>) => (await l.boundingBox())?.y ?? 0
  expect(await top(card)).toBeLessThan(await top(page.getByRole('link', { name: 'New estimate' })))
  await expect(page.getByText('Quote accepted').first()).toBeVisible()
  await expect(page.getByText(/Aoife Byrne · Quote €9,800 · \d+ \w+/)).toBeVisible()
  await settle(page)
  await snap(page, 'trader-home-accepted', false)
  await card.getByRole('link').click()
  const quoteBox = page.getByRole('region', { name: /^Quote Q-0001/ })
  await expect(quoteBox).toContainText('€9,800')
  await expect(quoteBox).toContainText(/Aoife accepted the quote on/)
  await expect(quoteBox).toContainText('Could you start after the 6th?')
  await expect(quoteBox).toContainText('Your next step: agree a start date.')
  await expect(page.getByText(/^The estimate · /)).toBeVisible()
  await settle(page)
  await snap(page, 'trader-job-quote', false)
  await expect.poll(() => ew.quoteResponses[0]?.seen_at ?? null).not.toBeNull()

  // The old estimate link now points to the quote, with no answers on the range.
  await page.goto(`/#/e/${estimateToken}`)
  await page.reload()
  await page.getByRole('button', { name: 'View estimate' }).click()
  await expect(
    page.getByRole('heading', { name: "There's a quote for this job now." }),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: "Yes, I'd like a quote" })).toHaveCount(0)
  await settle(page)
  await snap(page, 'estimate-link-quote-notice', false)
  await page.getByRole('button', { name: 'Open the quote' }).click()
  await expect(page.getByText(/^You accepted this quote on/)).toBeVisible()
})

test('a no, an updated quote, and a withdrawn one', async ({ page }) => {
  ew.estimates.push(
    draft(B, { customer_name: 'Liam Sample', draft: { ...draft(B).draft, title: 'Kitchen tap' } }),
  )
  await signIn(page)
  await sendEstimate(page, B)
  // No answer yet: Send a quote is outlined under the estimate.
  await page.goto(`/#/estimates/${B}`)
  const outlined = page.getByRole('link', { name: 'Send a quote' })
  await expect(outlined).not.toHaveCSS('background-color', 'rgb(0, 0, 0)')
  const first = await sendQuote(page, B, '640')

  await page.goto(`/#/q/${first}`)
  await page.reload()
  await page.getByRole('button', { name: "No, I won't go ahead" }).click()
  await page.getByRole('button', { name: "Send: no, I won't go ahead" }).click()
  await expect(
    page.getByText(/^On \d+ \w+ at \d\d:\d\d you told Pat Sample Plumbing you won't go ahead\.$/),
  ).toBeVisible()
  await page.goto('/#/home')
  await expect(
    page.getByRole('region', { name: 'Liam Sample said no to your quote for Kitchen tap' }),
  ).toBeVisible()
  await expect(page.getByText('Quote declined').first()).toBeVisible()

  // An updated quote: version 2, same number; the old link keeps only its answer.
  const second = await sendQuote(page, B, '600')
  await expect(page.getByText(/^Quote Q-0001, version 2, good until/)).toBeVisible()
  await page.goto(`/#/q/${first}`)
  await page.reload()
  await expect(
    page.getByText(
      /^On \d+ \w+ you told Pat Sample Plumbing you won't go ahead\. Pat Sample Plumbing has your answer\.$/,
    ),
  ).toBeVisible()
  // Whose quote it was: the sender mark above the heading (round 14d).
  const mark = page.getByText('Pat Sample Plumbing', { exact: true })
  const deadHeading = page.getByRole('heading', { name: 'This quote is no longer available' })
  expect((await mark.boundingBox())?.y ?? 1e9).toBeLessThan(
    (await deadHeading.boundingBox())?.y ?? 0,
  )
  await settle(page)
  await snap(page, 'dead-quote-answered', false)
  await page.goto(`/#/q/${second}`)
  await page.reload()
  await expect(page.getByRole('button', { name: 'Accept the quote' })).toBeVisible()

  // Withdrawn: the link no longer opens; History falls back to the estimate's chip.
  await page.goto(`/#/estimates/${B}`)
  await page.getByRole('button', { name: 'Withdraw the quote' }).click()
  await page.getByRole('button', { name: 'Yes, withdraw it' }).click()
  await expect(page.getByText('You withdrew this quote. Its link no longer opens.')).toBeVisible()
  await page.goto(`/#/q/${second}`)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'This quote is not available' })).toBeVisible()
  await page.goto('/#/home')
  await expect(page.getByText('Quote withdrawn')).toHaveCount(0)
})

test('the estimate revised meanwhile: the typed quote is kept, and sends again', async ({
  page,
}) => {
  ew.estimates.push(draft(A))
  await signIn(page)
  await sendEstimate(page, A)
  ew.quoteVersionChangedOnce = true
  await page.goto(`/#/estimates/${A}/quote`)
  await page.getByLabel(/^Your price/).fill('9800')
  await page.getByLabel('Note for your customer (optional)').fill('Kept')
  await page.getByRole('button', { name: 'Check and send' }).click()
  await page.getByRole('button', { name: 'Yes, create the quote link' }).click()
  await expect(page.getByRole('alert')).toContainText(
    'Your estimate was revised since you opened this',
  )
  await expect(page.getByLabel(/^Your price/)).toHaveValue('9800')
  await expect(page.getByLabel('Note for your customer (optional)')).toHaveValue('Kept')
  await page.getByRole('button', { name: 'Yes, create the quote link' }).click()
  await expect(page.getByRole('heading', { name: 'Your quote link is ready' })).toBeVisible()
})

test('answers off, expired, and fields or states this build does not know', async ({ page }) => {
  ew.estimates.push(draft(A), draft(B, { customer_name: 'Liam Sample' }))
  await signIn(page)
  await sendEstimate(page, A)
  await sendEstimate(page, B)
  const off = await sendQuote(page, A, '9800')
  const old = await sendQuote(page, B, '640')

  ew.quoteAnswersOff = true
  // A newer server's field on the quote must not break the page.
  const qa = ew.quotes.find((q) => q.estimate_id === A)
  if (qa) qa.extraPublic = { depositCents: 98000 }
  await page.goto(`/#/q/${off}`)
  await page.reload()
  await expect(page.getByText('Ring or email Pat Sample Plumbing to accept.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Accept the quote' })).toHaveCount(0)

  // Past its date: no price, the contact.
  const qb = ew.quotes.find((q) => q.estimate_id === B)
  if (qb) qb.valid_until = '2026-01-01'
  await page.goto(`/#/q/${old}`)
  await page.reload()
  await expect(page.getByRole('heading', { name: /^This quote was good until/ })).toBeVisible()
  await expect(page.getByText('Ring Pat Sample Plumbing for an updated one.')).toBeVisible()
  await expect(page.getByText(/€/)).toHaveCount(0)
  await settle(page)
  await snap(page, 'customer-quote-expired', false)

  // A state from a newer release reads "Quote updated".
  if (qa) qa.extra = { state: 'renegotiating' }
  await page.goto('/#/home')
  await expect(page.getByText('Quote updated')).toBeVisible()
  await expect(page.getByText('Quote expired')).toBeVisible()
})

test('an estimate page opened before the quote went out turns to the quote', async ({ page }) => {
  ew.estimates.push(draft(A))
  await signIn(page)
  const token = await sendEstimate(page, A)
  await page.goto(`/#/e/${token}`)
  await page.reload()
  await page.getByRole('button', { name: 'View estimate' }).click()
  await page.getByRole('button', { name: "Yes, I'd like a quote" }).click()
  // Meanwhile he sends a quote (straight through the fake, as from another phone).
  const e = ew.estimates[0]
  ew.quotes.push({
    id: 'qv1',
    estimate_id: A,
    estimate_version_id: e?.current_version_id,
    quote_number: 1,
    version_number: 1,
    price_cents: 980000,
    tax_label: 'VAT included',
    valid_until: '2099-01-01',
    note: null,
    created_at: new Date().toISOString(),
    snapshot: {},
  })
  ew.quoteLinks.push({
    token: 'q'.repeat(43),
    id: 'ql1',
    quote_version_id: 'qv1',
    estimate_id: A,
    revoked_at: null,
    first_viewed_at: null,
  })
  await page.getByRole('button', { name: "Send: yes, I'd like a quote" }).click()
  await expect(
    page.getByRole('heading', { name: "There's a quote for this job now." }),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'Open the quote' })).toBeVisible()
})

test('a house member sees no Send a quote', async ({ page }) => {
  ew.house = { name: 'Q3 Interiors', phone: '01 555 0100', email: 'bookings@example.com' }
  ew.estimates.push(draft(A))
  await signIn(page, 'staff@example.com')
  await sendEstimate(page, A)
  await page.goto(`/#/estimates/${A}`)
  await expect(page.getByRole('heading', { name: 'The link', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Send a quote' })).toHaveCount(0)
  await page.goto(`/#/estimates/${A}/quote`)
  await expect(page).toHaveURL(new RegExp(`#/estimates/${A}$`))
})

test("a quote straight after the ask: one card for the job, the quote's", async ({ page }) => {
  ew.estimates.push(draft(A))
  await signIn(page)
  const estimateToken = await sendEstimate(page, A)
  await askForQuote(page, estimateToken)
  // Straight to the quote, without opening the job first.
  const quoteToken = await sendQuote(page, A, '9800')
  await expect.poll(() => ew.responses[0]?.seen_at ?? null).not.toBeNull()
  await page.goto(`/#/q/${quoteToken}`)
  await page.reload()
  await page.getByRole('button', { name: 'Accept the quote' }).click()
  await page.getByRole('button', { name: 'Send: I accept the quote' }).click()
  await expect(page.getByText(/^You accepted this quote on/)).toBeVisible()
  // Even with the estimate's answer still unseen, the job reads as its quote only.
  const row = ew.responses[0]
  if (row) row.seen_at = null
  await page.goto('/#/home')
  await expect(
    page.getByRole('region', {
      name: 'Aoife Byrne accepted your quote for Bathroom refit: €9,800',
    }),
  ).toBeVisible()
  await expect(page.getByText(/customers answered/)).toHaveCount(0)
})

test('the job screen never shows the outlined Send a quote before the answers are in', async ({
  page,
}) => {
  ew.estimates.push(draft(A))
  await signIn(page)
  const token = await sendEstimate(page, A)
  await askForQuote(page, token)
  await page.goto(`/#/estimates/${A}`)
  await expect(page.getByRole('link', { name: 'Send a quote' })).toHaveCount(1)
  await expect(page.getByRole('link', { name: 'Send a quote' })).toHaveCSS(
    'background-color',
    'rgb(0, 0, 0)',
  )
})

test('the grade fixes: the note by the price, the confirm repeats it, a guarded update', async ({
  page,
}) => {
  ew.estimates.push(draft(A))
  await signIn(page)
  const estimateToken = await sendEstimate(page, A)
  await askForQuote(page, estimateToken)
  await page.goto(`/#/estimates/${A}/quote`)

  // A slipped zero: the note sits directly under the price and describes it.
  const price = page.getByLabel('Your price, VAT included (€)')
  await price.fill('20000')
  const note = page.getByText(/^€20,000 is €9,550 above your estimate\. That's fine/)
  await expect(price).toHaveAccessibleDescription(/€20,000 is €9,550 above your estimate\./)
  type L = ReturnType<Page['getByText']>
  const top = async (l: L) => (await l.boundingBox())?.y ?? 0
  const bottom = async (l: L) => {
    const box = await l.boundingBox()
    return (box?.y ?? 0) + (box?.height ?? 0)
  }
  expect(await top(note)).toBeGreaterThanOrEqual(await bottom(price))
  expect(await top(note)).toBeLessThan(await top(page.getByText(/^Your estimate was/)))
  expect(await top(note)).toBeLessThan(await top(page.getByText('Your customer sees')))

  // A small phone with the keyboard up: the field and the note both in view.
  await page.setViewportSize({ width: 360, height: 360 })
  await price.focus()
  await price.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await expect(price).toBeInViewport()
  await expect(note).toBeInViewport({ ratio: 1 })
  await settle(page)
  await snap(page, 'quote-outside-360x360', false)
  await page.setViewportSize({ width: 390, height: 844 })

  // Change what's included: the ✕ only, and the heading once.
  await page.getByRole('button', { name: /^Change/ }).click()
  await expect(
    page.getByRole('button', { name: /^Remove line 1 of What's included/ }),
  ).toBeVisible()
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: "What's included" })).toHaveCount(1)
  await settle(page)
  await snap(page, 'quote-change-scope', false)

  // The confirm repeats the line, and previews the customer's page.
  await page.getByRole('button', { name: 'Check and send' }).click()
  await expect(
    page.getByText('€20,000 is €9,550 above your estimate.', { exact: true }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Preview what Aoife sees' }).click()
  const preview = page.getByRole('region', { name: 'Quote: the price for this work' })
  await expect(preview).toContainText('€20,000')
  await expect(page.getByRole('heading', { level: 3, name: 'Bathroom refit' })).toBeVisible()
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
  await settle(page)
  await snap(page, 'quote-confirm-outside', true)
  await page.getByRole('button', { name: 'Not yet' }).click()

  // He fixes it and sends; Aoife accepts.
  await price.fill('1000')
  await page.getByRole('button', { name: 'Check and send' }).click()
  await page.getByRole('button', { name: 'Yes, create the quote link' }).click()
  await expect(page.getByRole('heading', { name: 'Your quote link is ready' })).toBeVisible()
  const quoteToken = (await page.getByLabel('The link').inputValue()).split('/').pop() ?? ''
  await page.goto(`/#/q/${quoteToken}`)
  await page.reload()
  await page.getByRole('button', { name: 'Accept the quote' }).click()
  await page.getByRole('button', { name: 'Send: I accept the quote' }).click()
  await expect(page.getByText(/^You accepted this quote on/)).toBeVisible()

  // The job: updating an accepted quote is quiet and asked first; no withdraw after an accept.
  await page.goto(`/#/estimates/${A}`)
  const update = page.getByRole('button', { name: 'Edit and send an updated quote' })
  await expect(update).toBeVisible()
  await expect(page.getByRole('link', { name: 'Edit and send an updated quote' })).toHaveCount(0)
  await expect(update).toHaveCSS('border-top-width', '0px')
  await expect(page.getByRole('button', { name: 'Withdraw the quote' })).toHaveCount(0)
  await settle(page)
  await snap(page, 'job-accepted-quiet-update', false)
  await update.click()
  const ask = page.getByRole('alertdialog', {
    name: 'Aoife accepted €1,000. An updated quote replaces it and asks again.',
  })
  await expect(ask).toBeVisible()
  await settle(page)
  await snap(page, 'job-accepted-update-ask', false)
  await ask.getByRole('button', { name: 'Go back' }).click()
  await expect(ask).toHaveCount(0)
  await update.click()
  await page.getByRole('link', { name: 'Continue' }).click()
  await expect(page).toHaveURL(new RegExp(`#/estimates/${A}/quote$`))
})
