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
 * Round 13: the customer answers the estimate ("Yes, I'd like a quote" or "No, I won't go
 * ahead"), and the tradesman sees it on Home, in History and on the status page.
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
    inclusions: [{ id: 'i1', text: 'Strip out the old suite', confirmed: true, source: 'trader' }],
    exclusions: [],
    exclusionsNoneSpecified: true,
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

const A = '55555555-5555-4555-8555-555555555551'
const B = '55555555-5555-4555-8555-555555555552'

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

/** Sends a seeded draft through the app and returns the customer's token. */
async function send(page: Page, id: string): Promise<string> {
  await page.goto(`/#/estimates/${id}/send`)
  await page.getByRole('button', { name: 'Yes, create the link' }).click()
  await expect(page.getByRole('heading', { name: 'Your link is ready' })).toBeVisible()
  const url = await page.getByLabel('The link').inputValue()
  return url.split('/').pop() ?? ''
}

async function openAsCustomer(page: Page, token: string) {
  await page.goto(`/#/e/${token}`)
  await page.getByRole('button', { name: 'View estimate' }).click()
  await expect(page.getByRole('heading', { name: 'What would you like to do?' })).toBeVisible()
}

const settle = (page: Page) =>
  page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)))

test('a yes with a message: the customer, then the tradesman, then the card clears', async ({
  page,
}) => {
  ew.estimates.push(draft(A))
  await signIn(page)
  const token = await send(page, A)

  await openAsCustomer(page, token)
  await expect(
    page.getByText(
      'An estimate is a price range; a quote is one exact price. Asking for a quote is not a booking and does not agree a price.',
    ),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: "Yes, I'd like a quote" })).toBeVisible()
  await expectNoSidewaysScroll(page)
  await page.getByRole('heading', { name: 'What would you like to do?' }).scrollIntoViewIfNeeded()
  await settle(page)
  await snap(page, 'customer-answers', false)

  await page.getByRole('button', { name: "Yes, I'd like a quote" }).click()
  await expect(
    page.getByRole('heading', { name: 'Ask Pat Sample Plumbing for a quote?' }),
  ).toBeFocused()
  await page.getByLabel('Anything to add? (optional)').fill('<b>please</b>\nAny day after 4')
  await expect(page.getByText('29 of 500')).toBeVisible()
  // The counter is tied to the box, not read out at every keystroke; only near the limit.
  const messageBox = page.getByLabel('Anything to add? (optional)')
  const counterId = await messageBox.getAttribute('aria-describedby')
  await expect(page.locator(`[id="${counterId}"]`)).not.toHaveAttribute('aria-live', /.*/)
  const live = page.locator('main [aria-live="polite"]')
  await expect(live).toHaveText('')
  await messageBox.fill('x'.repeat(455))
  await expect(live).toHaveText('45 characters left')
  await messageBox.fill('<b>please</b>\nAny day after 4')
  await expect(live).toHaveText('')
  await settle(page)
  await snap(page, 'customer-confirm-yes', false)
  await page.getByRole('button', { name: "Send: yes, I'd like a quote" }).click()
  await expect(page.getByText(/^You asked for a quote on \d+ \w+ at \d\d:\d\d\.$/)).toBeVisible()
  // Focus moves to the answer, never lost to the page.
  await expect(page.locator('output').filter({ hasText: 'You asked for a quote on' })).toBeFocused()
  await expect(page.getByText(/Your message: “<b>please<\/b>/)).toBeVisible()
  await expect(page.locator('main b')).toHaveCount(0)
  expect(ew.respondCalls).toHaveLength(1)
  await settle(page)
  await snap(page, 'customer-answered', false)

  // Opened again: the answer, never the buttons.
  await page.reload()
  await expect(page.getByText(/^You answered this estimate on \d+ \w+\.$/)).toBeVisible()
  await page.getByRole('button', { name: 'View estimate' }).click()
  await expect(page.getByText(/^You asked for a quote on/)).toBeVisible()
  await expect(page.getByRole('button', { name: /I'd like a quote/ })).toHaveCount(0)

  // The tradesman: the card first of all, the chip, the status page.
  await page.goto('/#/home')
  const card = page.getByRole('region', { name: 'Aoife Byrne wants a quote for Bathroom refit' })
  await expect(card).toBeVisible()
  await expect(card).toContainText('Your next step: firm up the price and send a quote.')
  const top = async (l: ReturnType<Page['getByRole']>) => (await l.boundingBox())?.y ?? 0
  expect(await top(card)).toBeLessThan(await top(page.getByRole('link', { name: 'New estimate' })))
  await expect(page.getByText('Wants a quote').first()).toBeVisible()
  await expect(page.locator('body')).not.toContainText(/\b(she|her)\b/)
  await settle(page)
  await snap(page, 'trader-home-card', false)

  // The whole card is one link, named by the card; no button inside it.
  await expect(card.getByRole('link')).toHaveCount(1)
  await expect(card.getByRole('button')).toHaveCount(0)
  await card.getByRole('link').click()
  const box = page.getByRole('region', { name: /^Aoife asked for a quote on/ })
  await expect(box).toBeVisible()
  await expect(box).toContainText('<b>please</b>')
  await expect(box.getByRole('link', { name: 'Ring Aoife' })).toHaveAttribute(
    'href',
    'tel:0871234567',
  )
  await expect(box.getByRole('link', { name: 'Message on WhatsApp' })).toHaveAttribute(
    'href',
    'https://wa.me/353871234567',
  )
  await expect(page.getByRole('heading', { name: 'The link', exact: true })).toBeVisible()
  await settle(page)
  await snap(page, 'trader-status', false)
  await expect.poll(() => ew.responses[0]?.seen_at ?? null).not.toBeNull()

  await page.getByRole('link', { name: 'Back to home' }).click()
  await expect(page.getByRole('link', { name: 'New estimate' })).toBeVisible()
  await expect(page.getByRole('region', { name: /wants a quote for/ })).toHaveCount(0)
  await expect(page.getByText('Wants a quote').first()).toBeVisible()
})

test('a no: quieter, no filled action, and it still says the answer', async ({ page }) => {
  ew.estimates.push(
    draft(B, { customer_name: 'Liam Sample', draft: { ...draft(B).draft, title: 'Kitchen tap' } }),
  )
  await signIn(page)
  const token = await send(page, B)
  await openAsCustomer(page, token)
  await page.getByRole('button', { name: "No, I won't go ahead" }).click()
  await expect(
    page.getByRole('heading', { name: "Tell Pat Sample Plumbing you won't go ahead?" }),
  ).toBeFocused()
  await settle(page)
  await snap(page, 'customer-confirm-no', false)
  await page.getByRole('button', { name: "Send: no, I won't go ahead" }).click()
  await expect(
    page.getByText(/^On \d+ \w+ at \d\d:\d\d you told Pat Sample Plumbing you won't go ahead\.$/),
  ).toBeVisible()

  await page.goto('/#/home')
  const card = page.getByRole('region', { name: 'Liam Sample said no to Kitchen tap' })
  await expect(card).toBeVisible()
  const top = async (l: ReturnType<Page['getByRole']>) => (await l.boundingBox())?.y ?? 0
  expect(await top(card)).toBeGreaterThan(
    await top(page.getByRole('link', { name: 'New estimate' })),
  )
  // The whole card is one link, named by the card; no button inside it.
  await expect(card.getByRole('link')).toHaveCount(1)
  await expect(card.getByRole('button')).toHaveCount(0)
  await card.getByRole('link').click()
  const box = page.getByRole('region', { name: /^Liam said no on/ })
  await expect(box).toBeVisible()
  // A no has no filled action.
  for (const link of await box.getByRole('link').all())
    await expect(link).not.toHaveCSS('background-color', 'rgb(0, 0, 0)')
})

test('two answers make one card; an unknown answer reads Answered; no contact, no dead button', async ({
  page,
}) => {
  ew.estimates.push(
    draft(A, {
      state: 'evidenced',
      current_version_id: 'va',
      customer_phone: null,
      channel: 'share',
    }),
    draft(B, { state: 'evidenced', current_version_id: 'vb', customer_name: 'Liam Sample' }),
  )
  ew.responses.push(
    {
      token: 'x'.repeat(43),
      id: 'r1',
      estimate_id: A,
      version_id: 'va',
      answer: 'callback_requested',
      message: null,
      answered_at: '2026-12-08T14:20:00Z',
      seen_at: null,
      // A newer release's column.
      channel_hint: 'phone',
    },
    {
      token: 'y'.repeat(43),
      id: 'r2',
      estimate_id: B,
      version_id: 'vb',
      answer: 'wants_quote',
      message: null,
      answered_at: '2026-12-08T15:00:00Z',
      seen_at: null,
    },
  )
  await signIn(page)
  const card = page.getByRole('region', { name: '2 customers answered' })
  await expect(card).toBeVisible()
  await expect(card).toContainText('Liam Sample wants a quote for Bathroom refit')
  await expect(card).toContainText('Aoife Byrne answered Bathroom refit')
  await expect(page.getByText('Answered', { exact: true }).first()).toBeVisible()
  await settle(page)
  await snap(page, 'trader-home-two', false)

  await page.goto(`/#/estimates/${A}`)
  const box = page.getByRole('region', { name: /^Aoife answered on 8 Dec at 14:20\./ })
  await expect(box).toBeVisible()
  await expect(box.getByRole('link')).toHaveCount(0)
})

test('the customer page when sending fails, and a link that went away', async ({ page }) => {
  ew.estimates.push(draft(A))
  await signIn(page)
  const token = await send(page, A)
  await openAsCustomer(page, token)
  await page.getByRole('button', { name: "Yes, I'd like a quote" }).click()
  await page.getByLabel('Anything to add? (optional)').fill('Mornings are best')

  ew.respondFails = 'rate_limited'
  await page.getByRole('button', { name: "Send: yes, I'd like a quote" }).click()
  await expect(page.getByRole('alert')).toContainText('Too many tries')
  ew.respondFails = 'offline'
  await page.getByRole('button', { name: "Send: yes, I'd like a quote" }).click()
  await expect(page.getByRole('alert')).toContainText('Check your connection')
  // The message is kept for the next try.
  await expect(page.getByLabel('Anything to add? (optional)')).toHaveValue('Mornings are best')
  // The counter stops at 500 (the box takes no more).
  await expect(page.getByLabel('Anything to add? (optional)')).toHaveAttribute('maxlength', '500')

  // The tradesman withdraws the link meanwhile.
  ew.respondFails = null
  const link = ew.links.find((l) => l.token === token)
  if (link) link.revoked_at = new Date().toISOString()
  await page.getByRole('button', { name: "Send: yes, I'd like a quote" }).click()
  await expect(page.getByText(/can no longer be answered/)).toBeVisible()
})

test('a different answer given first is shown, not overwritten', async ({ page }) => {
  ew.estimates.push(draft(A))
  await signIn(page)
  const token = await send(page, A)
  await openAsCustomer(page, token)
  // Someone answered no on another phone in the meantime.
  const l = ew.links.find((x) => x.token === token)
  ew.responses.push({
    token,
    id: 'r9',
    estimate_id: A,
    version_id: String(l?.version_id),
    answer: 'declined',
    message: null,
    answered_at: '2026-12-08T09:05:00Z',
    seen_at: null,
  })
  await page.getByRole('button', { name: "Yes, I'd like a quote" }).click()
  await page.getByRole('button', { name: "Send: yes, I'd like a quote" }).click()
  await expect(page.getByText('This estimate was already answered.')).toBeVisible()
  await expect(page.locator('output').filter({ hasText: "won't go ahead" })).toBeFocused()
  await expect(
    page.getByText(/^On 8 Dec at \d\d:\d\d you told Pat Sample Plumbing you won't go ahead\.$/),
  ).toBeVisible()
})

test("Q3's own estimate: the next step stays, outlined once the customer has answered", async ({
  page,
}) => {
  ew.house = { name: 'Q3 Interiors', phone: '01 555 0100', email: 'bookings@example.com' }
  ew.estimates.push(draft(A, { enquiry_ref: '66666666-6666-4666-8666-666666666666' }))
  await signIn(page, 'staff@example.com')
  const token = await send(page, A)
  await openAsCustomer(page, token)
  const next = page.getByRole('link', { name: 'Get my quote' })
  await expect(next).toBeVisible()
  // One filled action before an answer: Yes. Get my quote is the outlined alternative.
  await expect(page.getByText('Or book a time with us now')).toBeVisible()
  await expect(next).not.toHaveCSS('background-color', 'rgb(0, 0, 0)')
  await expect(page.getByRole('button', { name: "Yes, I'd like a quote" })).toHaveCSS(
    'background-color',
    'rgb(0, 0, 0)',
  )
  await page.getByRole('heading', { name: 'What would you like to do?' }).scrollIntoViewIfNeeded()
  await settle(page)
  await snap(page, 'house-before-answer', false)
  await page.getByRole('button', { name: "Yes, I'd like a quote" }).click()
  await page.getByRole('button', { name: "Send: yes, I'd like a quote" }).click()
  await expect(page.getByText(/^You asked for a quote on/)).toBeVisible()
  await expect(next).toBeVisible()
  await expect(next).not.toHaveCSS('background-color', 'rgb(0, 0, 0)')
  await settle(page)
  await snap(page, 'house-after-answer', false)
})

test('moving from one link to another without a page load starts afresh', async ({ page }) => {
  ew.estimates.push(
    draft(A),
    draft(B, { customer_name: 'Liam Sample', draft: { ...draft(B).draft, title: 'Kitchen tap' } }),
  )
  await signIn(page)
  const first = await send(page, A)
  const second = await send(page, B)
  await openAsCustomer(page, first)
  await page.getByRole('button', { name: "Yes, I'd like a quote" }).click()
  await page.getByRole('button', { name: "Send: yes, I'd like a quote" }).click()
  await expect(page.getByText(/^You asked for a quote on/)).toBeVisible()
  // Same document, another link (a hash change, as an in-app link would do).
  await page.evaluate((t) => (window.location.hash = `#/e/${t}`), second)
  await expect(page.getByRole('button', { name: 'View estimate' })).toBeVisible()
  await page.getByRole('button', { name: 'View estimate' }).click()
  await expect(page.getByRole('heading', { name: 'Kitchen tap' })).toBeVisible()
  await expect(page.getByRole('button', { name: "Yes, I'd like a quote" })).toBeVisible()
})

test('a revised link notes the earlier answer; the replaced link keeps it (round 13e)', async ({
  page,
}) => {
  ew.estimates.push(draft(A))
  await signIn(page)
  const first = await send(page, A)
  await openAsCustomer(page, first)
  await page.getByRole('button', { name: "Yes, I'd like a quote" }).click()
  await page.getByRole('button', { name: "Send: yes, I'd like a quote" }).click()
  await expect(page.getByText(/^You asked for a quote on/)).toBeVisible()

  // He revises the estimate and sends the new version.
  const second = await send(page, A)
  expect(second).not.toBe(first)
  await page.goto(`/#/e/${second}`)
  await page.reload()
  await page.getByRole('button', { name: 'View estimate' }).click()
  await expect(
    page.getByText(
      /^You asked for a quote on \d+ \w+\. This is an updated estimate, so you can answer again\.$/,
    ),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: "Yes, I'd like a quote" })).toBeVisible()
  await page.getByRole('heading', { name: 'What would you like to do?' }).scrollIntoViewIfNeeded()
  await settle(page)
  await snap(page, 'revised-link', false)
  // Answered: only this link's answer.
  await page.getByRole('button', { name: "No, I won't go ahead" }).click()
  await page.getByRole('button', { name: "Send: no, I won't go ahead" }).click()
  await expect(page.getByText(/you told Pat Sample Plumbing you won't go ahead\./)).toBeVisible()
  await expect(page.getByText(/asking again/)).toHaveCount(0)

  // The replaced link: the answer it holds, and the contact, nothing else.
  await page.goto(`/#/e/${first}`)
  await page.reload()
  await expect(
    page.getByRole('heading', { name: 'This estimate is no longer available' }),
  ).toBeVisible()
  await expect(
    page.getByText(/^You asked for a quote on \d+ \w+\. Pat Sample Plumbing has your answer\.$/),
  ).toBeVisible()
  await expect(page.getByRole('link', { name: '087 765 4321' })).toBeVisible()
  await expect(page.getByText(/€/)).toHaveCount(0)
  // Whose estimate it was: the sender mark above the heading (round 14d).
  const mark = page.getByText('Pat Sample Plumbing', { exact: true })
  const deadHeading = page.getByRole('heading', { name: 'This estimate is no longer available' })
  expect((await mark.boundingBox())?.y ?? 1e9).toBeLessThan(
    (await deadHeading.boundingBox())?.y ?? 0,
  )
  await settle(page)
  await snap(page, 'dead-answered', false)
})

test('a withdrawn link that was answered no keeps the answer; an unanswered one reads as before', async ({
  page,
}) => {
  ew.estimates.push(draft(A), draft(B, { customer_name: 'Liam Sample' }))
  await signIn(page)
  const answered = await send(page, A)
  const unanswered = await send(page, B)
  await openAsCustomer(page, answered)
  await page.getByRole('button', { name: "No, I won't go ahead" }).click()
  await page.getByRole('button', { name: "Send: no, I won't go ahead" }).click()
  await expect(page.getByText(/you told Pat Sample Plumbing you won't go ahead\./)).toBeVisible()
  for (const id of [A, B]) {
    await page.goto(`/#/estimates/${id}`)
    await page.getByRole('button', { name: 'Withdraw the link' }).click()
    await page.getByRole('button', { name: 'Yes, withdraw it' }).click()
    await expect(page.getByText('The link is withdrawn. It no longer opens.')).toBeVisible()
  }
  await page.goto(`/#/e/${answered}`)
  await page.reload()
  await expect(
    page.getByText(
      /^On \d+ \w+ you told Pat Sample Plumbing you won't go ahead\. Pat Sample Plumbing has your answer\.$/,
    ),
  ).toBeVisible()
  await page.goto(`/#/e/${unanswered}`)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'This estimate is not available' })).toBeVisible()
  await expect(page.getByText(/has your answer/)).toHaveCount(0)
})
