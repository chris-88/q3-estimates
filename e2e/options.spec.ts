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
 * Round 15: three options on a tradesman's estimate; the customer picks one and the quote goes
 * out by itself with a 10% deposit stated, or says no. Q3's own estimates keep the range.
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

test('three options end to end: the words, the choice, the quote, the tradesman', async ({
  page,
}) => {
  ew.estimates.push(draft(A))
  await signIn(page)

  // The editor: three rows where the range was, the library's figures, and the prompt.
  await page.goto(`/#/estimates/${A}/edit`)
  const result = page.getByRole('region', { name: 'Price result' })
  await expect(result).toContainText('Your customer chooses from')
  await expect(result).toContainText('Standard · your price€9,500')
  await expect(result).toContainText('Upgraded · +5.3%, €500 more€10,000')
  await expect(result).toContainText('Premium · +10%, €950 more€10,450')
  await expect(result).toContainText(
    'Is €500 enough for the better fittings? If not, raise your price or change the words.',
  )
  await expect(page.getByRole('slider', { name: 'Price range' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Use ± 10%' })).toHaveCount(0)
  await expectNoSidewaysScroll(page)
  await result.scrollIntoViewIfNeeded()
  await settle(page)
  await snap(page, 'editor-options', false)

  // Check and send: one Options row in place of the range box.
  await page.getByRole('button', { name: 'Check and send' }).click()
  const row = page.getByRole('region', { name: 'Options' })
  await expect(row).toContainText('€9,500 · €10,000 · €10,450')
  await expect(row).toContainText('Bathroom fitter words · VAT included')
  await expect(page.getByText(/Estimated price/)).toHaveCount(0)
  await expect(
    page.getByRole('heading', { name: 'Send €9,500 · €10,000 · €10,450, VAT included?' }),
  ).toBeVisible()
  await expect(
    page.getByText(
      'Aoife can pick any of these and gets a quote at that price straight away, with a 10% deposit to get a start date. Only send options for a job you have seen or checked.',
    ),
  ).toBeVisible()
  await expect(
    page.getByText(
      'If the job turns out different, you can send an updated quote before the deposit is paid.',
    ),
  ).toBeVisible()
  await expectNoSidewaysScroll(page)
  await settle(page)
  await snap(page, 'send-options', true)

  // The words: a trade picker (his first trade by default), then the words for this estimate.
  await row.getByRole('button', { name: 'See and change the words' }).click()
  const sheet = page.getByRole('dialog', { name: 'The words for the options' })
  await expect(sheet.getByLabel('Words for')).toHaveValue('bathroom_fitter')
  await sheet.getByLabel('Words for').selectOption('tiler')
  await expect(sheet.getByLabel('Words for')).toHaveValue('tiler')
  await sheet.getByLabel('Words for').selectOption('bathroom_fitter')
  const upgraded = sheet.getByLabel('Upgraded in one line')
  await upgraded.fill('Better taps, with more of the pipework hidden')
  // The names are fixed: no box for them.
  await expect(sheet.getByRole('textbox', { name: /name/i })).toHaveCount(0)
  await settle(page)
  await snap(page, 'words-sheet', false)
  await upgraded.fill('')
  await expect(sheet.getByRole('alert')).toHaveText('Write a line about Upgraded.')
  await upgraded.fill('Better taps, with more of the pipework hidden')
  await sheet.getByRole('button', { name: 'Done' }).click()
  await expect(sheet).toBeHidden()

  await page.getByRole('button', { name: 'Yes, create the link' }).click()
  await expect(page.getByRole('heading', { name: 'Your link is ready' })).toBeVisible()
  const call = ew.publishCalls[0] as Record<string, unknown>
  expect(call).toMatchObject({
    confirmedLowerCents: 950000,
    confirmedUpperCents: 1045000,
    presentation: 'options',
    options: { trade: 'bathroom_fitter' },
  })
  const words = (call.options as { words: { key: string; summary: string }[] }).words
  expect(words.map((w) => w.key)).toEqual(['basic', 'middle', 'top'])
  expect(words[1]?.summary).toBe('Better taps, with more of the pipework hidden')
  const token = (await page.getByLabel('The link').inputValue()).split('/').pop() ?? ''

  // The customer: three equal cards, cheapest first, then the confirm in place.
  await view(page, token)
  await expect(page.getByRole('heading', { name: 'Choose an option' })).toBeVisible()
  await expect(
    page.getByText(
      'All three are the same job. They differ in the finish and the fittings. Choosing one gets you a quote at that price. Prices include VAT.',
    ),
  ).toBeVisible()
  const choose = page.getByRole('button', { name: /^Choose / })
  await expect(choose).toHaveText(['Choose Standard', 'Choose Upgraded', 'Choose Premium'])
  for (const b of await choose.all())
    await expect(b).not.toHaveCSS('background-color', 'rgb(0, 0, 0)')
  await expect(page.getByText('Better taps, with more of the pipework hidden')).toBeVisible()
  await expect(page.getByText(/€9,500 – €10,450/)).toHaveCount(0)
  await expectNoSidewaysScroll(page)
  await settle(page)
  await snap(page, 'customer-options', true)

  await page.getByRole('button', { name: 'Choose Upgraded' }).click()
  await expect(page.getByRole('heading', { name: 'Choose Upgraded for €10,000?' })).toBeFocused()
  await expect(
    page.getByText(
      'Your quote at this price shows on this page as soon as you send. You can keep a copy.',
    ),
  ).toBeVisible()
  await expect(
    page.locator('strong', {
      hasText: 'A 10% deposit of €1,000 is required to get a start date.',
    }),
  ).toBeVisible()
  await expect(
    page.getByText('The work is agreed between you and Pat Sample Plumbing.'),
  ).toBeVisible()
  const send = page.getByRole('button', { name: 'Send: I choose Upgraded' })
  await expect(send).toHaveCSS('background-color', 'rgb(0, 0, 0)')
  await page.getByLabel('Anything to add? (optional)').fill('Any day after 4.\n<i>thanks</i>')
  await settle(page)
  await snap(page, 'customer-confirm', false)
  await send.click()

  // After choosing: the quote, not the options.
  const box = page.getByRole('region', { name: 'Quote: Upgraded' })
  await expect(box).toContainText('€10,000')
  await expect(box).toContainText('VAT included')
  await expect(box).toContainText(/Good until \w{3} \d+ \w{3} \d{4}/)
  await expect(page.getByText(/^Quote Q-0001 · /)).toBeVisible()
  // Round 18: the page is the quote; focus goes to its heading.
  await expect(page.getByRole('heading', { name: 'Here is your quote' })).toBeFocused()
  await expect(page.getByText(/^You chose Upgraded on \d+ \w+ at \d\d:\d\d\.$/)).toBeVisible()
  await expect(
    page.getByText("Pay the 10% deposit of €1,000 to Pat Sample Plumbing. They'll tell you how."),
  ).toBeVisible()
  await expect(page.getByText(/<i>thanks<\/i>/)).toBeVisible()
  await expect(page.locator('main i')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Upgraded means' })).toBeVisible()
  await expect(page.getByText('Better taps, with more of the pipework hidden')).toBeVisible()
  await expect(page.getByRole('button', { name: /Accept|Choose|pay/i })).toHaveCount(0)
  expect(ew.chooseCalls[0]).toMatchObject({ choice: 'middle' })
  await expectNoSidewaysScroll(page)
  await settle(page)
  await snap(page, 'customer-chosen', true)

  // Reopening the estimate link shows the same quote, never the options again.
  await view(page, token)
  await expect(page.getByRole('region', { name: 'Quote: Upgraded' })).toContainText('€10,000')
  await expect(page.getByText(/^You chose Upgraded on/)).toBeVisible()
  await expect(page.getByText(/Pay the 10% deposit of €1,000 to/)).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Upgraded means' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Choose an option' })).toHaveCount(0)
  await settle(page)
  await snap(page, 'customer-reopened', true)

  // The tradesman: one card (a link), the chip, the job screen.
  await page.goto('/#/home')
  const card = page.getByRole('region', {
    name: 'Aoife Byrne chose Upgraded for Bathroom refit: €10,000',
  })
  await expect(card).toBeVisible()
  await expect(card).toContainText(
    'They have quote Q-0001 on their link. Next: ring to take the 10% deposit (€1,000) and agree a start date.',
  )
  await expect(card.getByRole('button')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'New estimate' })).toHaveCSS(
    'background-color',
    'rgb(0, 0, 0)',
  )
  await expect(page.getByText('Chose Upgraded').first()).toBeVisible()
  await expect(page.getByText(/Aoife Byrne · Quote €10,000 · \d+ \w+/)).toBeVisible()
  await settle(page)
  await snap(page, 'trader-home-choice', false)

  await expect(card).toContainText('Open the job')
  await card.getByRole('link').click()
  const job = page.getByRole('region', {
    name: 'Aoife chose Upgraded: €10,000. They have quote Q-0001 on their link.',
  })
  await expect(job).toContainText(
    'Next: ring to take the 10% deposit (€1,000) and agree a start date.',
  )
  await expect(job).toContainText('Any day after 4.')
  await expect(job.getByRole('link', { name: 'Ring Aoife' })).toHaveCSS(
    'background-color',
    'rgb(0, 0, 0)',
  )
  await expect(
    page.getByText('The estimate · €9,500 · €10,000 · €10,450 · Chose Upgraded'),
  ).toBeVisible()
  await expect(page.getByRole('link', { name: 'Send a quote' })).toHaveCount(0)
  await settle(page)
  await snap(page, 'trader-job-choice', false)
  await expect
    .poll(() => ew.responses.find((r) => r.answer === 'chose')?.seen_at ?? null)
    .not.toBeNull()

  // An updated quote is asked first.
  await job.getByRole('button', { name: 'Send an updated quote' }).click()
  const ask = page.getByRole('alertdialog', {
    name: 'Aoife chose Upgraded at €10,000. An updated quote replaces it, and Aoife is asked to accept the new price.',
  })
  await expect(ask).toBeVisible()
  await settle(page)
  await snap(page, 'trader-update-ask', false)
  await ask.getByRole('button', { name: 'Go back' }).click()
  await expect(ask).toHaveCount(0)
  await job.getByRole('button', { name: 'Send an updated quote' }).click()
  await page.getByRole('link', { name: 'Continue' }).click()
  await expect(page).toHaveURL(new RegExp(`#/estimates/${A}/quote$`))

  // He sends one by hand: the round 14 quote, which the customer accepts or not.
  await page.getByLabel(/^Your price/).fill('10200')
  await page.getByRole('button', { name: 'Check and send' }).click()
  await page.getByRole('button', { name: 'Yes, create the quote link' }).click()
  await expect(page.getByText(/^Quote Q-0001, version 2, good until/)).toBeVisible()
  await view(page, token)
  await expect(page.getByRole('button', { name: 'Accept the quote' })).toBeVisible()
  await page.goto('/#/home')
  await expect(page.getByText('Quote viewed').first()).toBeVisible()
})

test('a no on an options estimate, and the states of the choice', async ({ page }) => {
  ew.estimates.push(draft(A), draft(B, { customer_name: 'Liam Sample' }))
  await signIn(page)
  const a = await sendFromCheck(page, A)
  const b = await sendFromCheck(page, B)

  // A no: the quiet button, today's panel, and the answer kept.
  await view(page, b)
  await page.getByRole('button', { name: "No, I won't go ahead" }).click()
  await expect(
    page.getByRole('heading', { name: "Tell Pat Sample Plumbing you won't go ahead?" }),
  ).toBeFocused()
  await page.getByLabel('Want to say why? (optional)').fill('Too dear')
  await page.getByRole('button', { name: "Send: no, I won't go ahead" }).click()
  await expect(
    page.getByText(/^On \d+ \w+ at \d\d:\d\d you told Pat Sample Plumbing you won't go ahead\.$/),
  ).toBeVisible()
  await settle(page)
  await snap(page, 'customer-declined', false)
  expect(ew.chooseCalls.at(-1)).toMatchObject({ choice: 'declined', message: 'Too dear' })
  await page.goto('/#/home')
  await expect(page.getByText('Said no').first()).toBeVisible()

  // Rate limited, then offline: the choice and the message are kept.
  await view(page, a)
  await page.getByRole('button', { name: 'Choose Standard' }).click()
  await page.getByLabel('Anything to add? (optional)').fill('Soon please')
  ew.chooseFails = 'rate_limited'
  await page.getByRole('button', { name: 'Send: I choose Standard' }).click()
  await expect(page.getByRole('alert')).toHaveText(/Too many tries from this connection/)
  ew.chooseFails = 'offline'
  await page.getByRole('button', { name: 'Send: I choose Standard' }).click()
  await expect(page.getByRole('alert')).toHaveText(/Check your connection/)
  await expect(page.getByLabel('Anything to add? (optional)')).toHaveValue('Soon please')
  ew.chooseFails = null

  // Chosen meanwhile elsewhere (Premium): the stored choice and its quote show.
  await page.evaluate(async (token) => {
    await fetch('http://127.0.0.1:54321/functions/v1/public-estimate-choose', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, choice: 'top', message: null }),
    })
  }, a)
  await page.getByRole('button', { name: 'Send: I choose Standard' }).click()
  await expect(page.getByText('This estimate was already answered.')).toBeVisible()
  await expect(page.getByRole('region', { name: 'Quote: Premium' })).toContainText('€10,450')
  await expect(page.getByText(/Pay the 10% deposit of €1,045 to/)).toBeVisible()
})

test('a quote sent by hand first: the options give way to it', async ({ page }) => {
  ew.estimates.push(draft(A))
  await signIn(page)
  const token = await sendFromCheck(page, A)
  await view(page, token)
  await expect(page.getByRole('heading', { name: 'Choose an option' })).toBeVisible()
  // He sends a quote by hand while the customer has the page open.
  const versionId = String(ew.estimates[0]?.current_version_id)
  await page.evaluate(
    async ({ estimateId, estimateVersionId }) => {
      await fetch('http://127.0.0.1:54321/functions/v1/quote-publish', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ estimateId, estimateVersionId, priceCents: 980000 }),
      })
    },
    { estimateId: A, estimateVersionId: versionId },
  )
  await page.getByRole('button', { name: 'Choose Upgraded' }).click()
  await page.getByRole('button', { name: 'Send: I choose Upgraded' }).click()
  await expect(
    page.getByRole('heading', { name: "There's a quote for this job now." }),
  ).toBeVisible()
})

test("Q3's own estimates keep the range, the yes or no and the next step", async ({ page }) => {
  ew.house = { name: 'Q3 Interiors', phone: '01 555 0100', email: 'hello@example.com' }
  world.business = null
  ew.estimates.push(draft(A, { range_pct: 10, tax_mode: 'included' }))
  await signIn(page)
  await page.goto(`/#/estimates/${A}/edit`)
  const result = page.getByRole('region', { name: 'Price result' })
  await expect(result).toContainText('The customer sees')
  await expect(result).not.toContainText('Your customer chooses from')
  await page.getByRole('button', { name: 'Check and send' }).click()
  await expect(
    page.getByRole('heading', { name: /^Send €[\d,]+ – €[\d,]+, VAT included\?$/ }),
  ).toBeVisible()
  await expect(page.getByRole('region', { name: 'Options' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Yes, create the link' }).click()
  await expect(page.getByRole('heading', { name: 'Your link is ready' })).toBeVisible()
  expect(ew.publishCalls[0]).not.toHaveProperty('presentation')
  const token = (await page.getByLabel('The link').inputValue()).split('/').pop() ?? ''
  await view(page, token)
  await expect(page.getByRole('button', { name: "Yes, I'd like a quote" })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Choose an option' })).toHaveCount(0)
})

test('the grade fixes: one shared safety line, readable words at 360 px, three prices everywhere', async ({
  page,
}) => {
  ew.profile = { ...ew.profile, trades: ['electrician'] }
  ew.estimates.push(
    draft(A, { customer_name: 'Liam Sample', draft: { ...draft(A).draft, title: 'Rewire' } }),
  )
  await signIn(page)

  // The words at 360 px: boxes that grow, so every line can be read; one line of text each.
  await page.setViewportSize({ width: 360, height: 640 })
  await page.goto(`/#/estimates/${A}/send`)
  await page.getByRole('button', { name: 'See and change the words' }).click()
  const sheet = page.getByRole('dialog', { name: 'The words for the options' })
  await expect(sheet.getByLabel('Words for')).toHaveValue('electrician')
  const boxes = sheet.locator('textarea')
  expect(await boxes.count()).toBeGreaterThan(9)
  for (const box of await boxes.all())
    expect(await box.evaluate((el) => el.scrollHeight <= el.clientHeight + 2)).toBe(true)
  const summary = sheet.getByLabel('Standard in one line')
  await expect(summary).toHaveValue('Safe, tested wiring with good standard fittings')
  await expect(sheet.getByText(/characters left/)).toHaveCount(0)
  await summary.fill('Safe, tested wiring\nwith good standard fittings')
  await expect(summary).toHaveValue('Safe, tested wiring with good standard fittings')
  await summary.fill('x'.repeat(125))
  await expect(sheet.getByText('15 characters left')).toBeVisible()
  await summary.fill('Safe, tested wiring with good standard fittings')
  await settle(page)
  await snap(page, 'words-sheet-360', false)
  await sheet.getByRole('button', { name: 'Done' }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'Yes, create the link' }).click()
  await expect(page.getByRole('heading', { name: 'Your link is ready' })).toBeVisible()
  const token = (await page.getByLabel('The link').inputValue()).split('/').pop() ?? ''

  // The customer: the shared safety line once, under the intro; not on the cards.
  await view(page, token)
  const safety = 'Wired, tested and certified the same way at every level'
  await expect(page.getByText(safety)).toHaveCount(1)
  const cards = page.locator('li > article')
  await expect(cards).toHaveCount(3)
  for (const card of await cards.all()) await expect(card).not.toContainText(safety)
  await expect(page.getByText('Good standard sockets, switches and light fittings')).toBeVisible()
  await expectNoSidewaysScroll(page)
  await settle(page)
  await snap(page, 'customer-electrician', true)
  await page.setViewportSize({ width: 360, height: 640 })
  await settle(page)
  await snap(page, 'customer-electrician-360', true)
  await page.setViewportSize({ width: 390, height: 844 })

  // A no; the job screen and History show the three prices it went out with, never a range.
  await page.getByRole('button', { name: "No, I won't go ahead" }).click()
  await page.getByRole('button', { name: "Send: no, I won't go ahead" }).click()
  await expect(page.getByText(/you told Pat Sample Plumbing you won't go ahead\./)).toBeVisible()
  await page.goto('/#/home')
  const item = page.getByRole('link', { name: /Rewire/ }).last()
  await expect(item).toContainText('€9,500 · €10,000 · €10,450')
  await expect(item).not.toContainText('–')
  await item.click()
  await expect(page.getByText(/^€9,500 · €10,000 · €10,450 · \d+ \w+/)).toBeVisible()
  await expect(page.getByText(/€9,500 – €10,450/)).toHaveCount(0)
  await settle(page)
  await snap(page, 'job-declined-three-prices', true)
})

test('a €100 job: euro rounding, the real step, and the deposit from the server, with cents', async ({
  page,
}) => {
  ew.profile = { ...ew.profile, trades: ['painter'] }
  ew.estimates.push(
    draft(A, {
      single_inputs: { centralCents: 10000 },
      draft: { ...draft(A).draft, title: 'Touch-up painting' },
    }),
  )
  await signIn(page)
  await page.goto(`/#/estimates/${A}/edit`)
  const result = page.getByRole('region', { name: 'Price result' })
  await expect(result).toContainText('Standard · your price€100')
  await expect(result).toContainText('Upgraded · +5%, €5 more€105')
  await expect(result).toContainText('Premium · +10%, €10 more€110')
  await expect(result).toContainText('Is €5 enough for the better fittings?')
  await result.scrollIntoViewIfNeeded()
  await settle(page)
  await snap(page, 'editor-100', false)
  await page.setViewportSize({ width: 360, height: 640 })
  await result.scrollIntoViewIfNeeded()
  await settle(page)
  await snap(page, 'editor-100-360', false)
  await page.setViewportSize({ width: 390, height: 844 })

  const token = await sendFromCheck(page, A)
  expect(ew.publishCalls[0]).toMatchObject({
    confirmedLowerCents: 10000,
    confirmedUpperCents: 11000,
  })
  await view(page, token)
  await page.getByRole('button', { name: 'Choose Upgraded' }).click()
  await expect(page.getByRole('heading', { name: 'Choose Upgraded for €105?' })).toBeFocused()
  await expect(
    page.locator('strong', { hasText: 'A 10% deposit of €10.50 is required to get a start date.' }),
  ).toBeVisible()
  await settle(page)
  await snap(page, 'customer-confirm-100', false)
  await page.getByRole('button', { name: 'Send: I choose Upgraded' }).click()
  await expect(page.getByRole('region', { name: 'Quote: Upgraded' })).toContainText('€105')
  await expect(page.getByText(/Pay the 10% deposit of €10\.50 to/)).toBeVisible()

  // Reopened: the quote's origin, option and deposit come from the server, as stored.
  await view(page, token)
  await expect(page.getByRole('region', { name: 'Quote: Upgraded' })).toContainText('€105')
  await expect(page.getByText(/Pay the 10% deposit of €10\.50 to/)).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Upgraded means' })).toBeVisible()
  await settle(page)
  await snap(page, 'customer-reopened-100', true)
  await page.setViewportSize({ width: 360, height: 640 })
  await settle(page)
  await snap(page, 'customer-reopened-100-360', true)
  await page.setViewportSize({ width: 390, height: 844 })

  // The tradesman: the deposit as the server gives it.
  await page.goto('/#/home')
  const card = page.getByRole('region', { name: /chose Upgraded for Touch-up painting/ })
  await expect(card).toContainText(
    'Next: ring to take the 10% deposit (€10.50) and agree a start date.',
  )
})

test('a quote by a pick reads as one only when the server says so (origin)', async ({ page }) => {
  ew.estimates.push(draft(A))
  await signIn(page)
  const token = await sendFromCheck(page, A)
  await view(page, token)
  await page.getByRole('button', { name: 'Choose Standard' }).click()
  await page.getByRole('button', { name: 'Send: I choose Standard' }).click()
  await expect(page.getByRole('region', { name: 'Quote: Standard' })).toBeVisible()
  // An older server with no origin: the round 14 quote page, never a guess from the version.
  const q = ew.quotes[0] as Record<string, unknown>
  q.origin = undefined
  await view(page, token)
  await expect(page.getByRole('region', { name: 'Quote: the price for this work' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Standard means' })).toHaveCount(0)
})
