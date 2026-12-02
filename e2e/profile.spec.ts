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
  phone: '087 123 4567',
  email: 'office@example.com',
  daily_rate_cents: null,
  company_cost_pct: null,
  profit_pct: null,
  range_pct: 10,
  tax_mode: 'none',
  tax_rate_pct: null,
}

test.beforeEach(async ({ page }) => {
  world = newWorld()
  ew = newEstimatesWorld()
  await fakeBackend(page, world)
  await fakeEstimates(page, world, ew)
})

async function signIn(page: Page, start = '/#/sign-in') {
  await page.goto(start)
  await page.getByLabel('Email').fill('trader@example.com')
  await page.getByRole('button', { name: 'Send code' }).click()
  await page.getByLabel('Six-digit code').fill(GOOD_CODE)
}

test('setup asks the two quick picks; attribution is written once and the tags removed', async ({
  page,
}) => {
  ew.profile = null
  await page.goto('/?utm_source=instagram&utm_campaign=launch#/')
  await expect(page.getByRole('heading', { name: 'Do the work. Not the paperwork.' })).toBeVisible()
  await expect.poll(() => page.url()).not.toContain('utm_')
  await page.getByRole('link', { name: 'Start free' }).click()
  await page.getByLabel('Email').fill('trader@example.com')
  await page.getByRole('button', { name: 'Send code' }).click()
  await page.getByLabel('Six-digit code').fill(GOOD_CODE)

  await expect(page.getByRole('heading', { name: "What's your business called?" })).toBeVisible()
  await expect.poll(() => ew.attributionCalls.length).toBe(1)
  expect(ew.attributionCalls[0]).toMatchObject({
    p_utm_source: 'instagram',
    p_utm_campaign: 'launch',
    p_landing_path: '/#/',
  })
  await page.getByLabel("What's your business called?").fill('Murphy Plastering')
  await page.getByRole('button', { name: 'Next' }).click()
  await page.getByRole('button', { name: 'Next' }).click()
  await expect(page.getByText('Pick at least one trade.')).toBeVisible()
  await page.getByRole('button', { name: 'Plasterer' }).click()
  await page.getByRole('button', { name: 'Other', exact: true }).click()
  await page.getByRole('button', { name: 'Next' }).click()
  await expect(page.getByText('Say which trade, in a few words.')).toBeVisible()
  await page.getByLabel('Your other trade').fill('Lime render')
  await expectNoSidewaysScroll(page)
  await snap(page, '40-setup-picks', false)
  await page.getByRole('button', { name: 'Next' }).click()
  await page.getByRole('button', { name: 'Next' }).click()
  await expect(page.getByText('Pick at least one county.')).toBeVisible()
  await page.getByLabel('Find a county').fill('dub')
  await page.getByRole('button', { name: 'Dublin' }).click()
  await page.getByLabel('Find a county').fill('kild')
  await page.getByRole('button', { name: 'Kildare' }).click()
  await expect(page.getByText('Picked: Dublin, Kildare')).toBeVisible()
  await page.getByRole('button', { name: 'Next' }).click()
  await expect(page.getByLabel('What number can customers ring?')).toBeVisible()
  expect(ew.profile).toMatchObject({
    trades: ['plasterer', 'other'],
    trade_other: 'Lime render',
    counties: ['dublin', 'kildare'],
  })
  // A later sign-in in the same tab sends nothing again.
  await page.reload()
  await expect(page.getByLabel('What number can customers ring?')).toBeVisible()
  expect(ew.attributionCalls).toHaveLength(1)
})

test('an account from before: Two quick questions once on Home, then never again', async ({
  page,
}) => {
  world.business = { ...BUSINESS }
  ew.profile = null
  await signIn(page)
  await expect(page.getByRole('heading', { name: 'Two quick questions' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'New estimate' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Save and carry on' }).click()
  await expect(page.getByText('Pick at least one county.')).toBeVisible()
  await page.getByRole('button', { name: 'Electrician' }).click()
  await page.getByRole('button', { name: 'Cork' }).click()
  await page.getByRole('button', { name: 'Save and carry on' }).click()
  await expect(page.getByRole('link', { name: 'New estimate' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('link', { name: 'New estimate' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Two quick questions' })).toHaveCount(0)
})

const SENT = {
  id: '22222222-2222-4222-8222-222222222222',
  state: 'shared',
  customer_name: null,
  customer_email: null,
  customer_phone: null,
  channel: 'share',
  draft: { title: 'Kitchen' },
  price_mode: 'single',
  detailed_inputs: {},
  single_inputs: { centralCents: 100000 },
  range_pct: 10,
  tax_mode: null,
  tax_rate_pct: null,
  current_version_id: 'v1',
  published_at: '2026-11-30T10:00:00Z',
  created_at: '2026-11-30T10:00:00Z',
  updated_at: '2026-11-30T10:00:00Z',
}

test('first Home after the first send: one card at a time, under New estimate', async ({
  page,
}) => {
  world.business = { ...BUSINESS }
  ew.estimates.push({ ...SENT })
  await signIn(page)
  const newEstimate = page.getByRole('link', { name: 'New estimate' })
  await expect(newEstimate).toBeVisible()
  const install = page.getByRole('region', { name: 'Add to your home screen' })
  await expect(install).toBeVisible()
  const top = async (l: typeof install) => (await l.boundingBox())?.y ?? 0
  expect(await top(install)).toBeGreaterThan(await top(newEstimate))
  await expect(page.getByText(/Plan your year|Tell us about your business/)).toHaveCount(0)
  await snap(page, 'fixes/home-after-first-send', false)
  // The next Home: the install card has had its turn, so Plan your year.
  await page.reload()
  await expect(page.getByRole('region', { name: /Plan your year/ })).toBeVisible()
  await expect(install).toHaveCount(0)
  await expect(page.getByText(/Tell us about your business/)).toHaveCount(0)
  await snap(page, 'fixes/home-after-first-send-next', false)
})

test('About your business: optional answers saved as given, the two ticks off by default', async ({
  page,
}) => {
  world.business = { ...BUSINESS }
  await signIn(page)
  await expect(page.getByRole('link', { name: 'New estimate' })).toBeVisible()
  // The card shows only once an estimate has been sent.
  await expect(page.getByText(/Tell us about your business/)).toHaveCount(0)
  ew.estimates.push({
    id: '11111111-1111-4111-8111-111111111111',
    state: 'shared',
    customer_name: null,
    customer_email: null,
    customer_phone: null,
    channel: 'share',
    draft: { title: 'Kitchen' },
    price_mode: 'single',
    detailed_inputs: {},
    single_inputs: { centralCents: 100000 },
    range_pct: 10,
    tax_mode: null,
    tax_rate_pct: null,
    current_version_id: 'v1',
    published_at: '2026-11-30T10:00:00Z',
    created_at: '2026-11-30T10:00:00Z',
    updated_at: '2026-11-30T10:00:00Z',
  })
  await page.reload()
  // One card at a time, under New estimate: Plan your year first.
  const plan = page.getByRole('region', {
    name: 'Plan your year: see what your day rate adds up to',
  })
  await expect(plan).toBeVisible()
  await expect(page.getByText(/Tell us about your business/)).toHaveCount(0)
  const below = async (el: typeof plan) => (await el.boundingBox())?.y ?? 0
  expect(await below(plan)).toBeGreaterThan(
    await below(page.getByRole('link', { name: 'New estimate' })),
  )
  await expect(plan.getByRole('link', { name: 'Plan my year' })).toHaveAttribute(
    'href',
    '#/account/pricing',
  )
  await snap(page, '41-home-plan-card', false)
  await plan.getByRole('button', { name: 'No thanks' }).click()
  await expect(plan).toHaveCount(0)
  // The next visit offers the other one.
  await page.reload()
  const card = page.getByRole('region', {
    name: 'Tell us about your business: 2 minutes, all optional',
  })
  await expect(card).toBeVisible()
  await snap(page, '41-home-card', false)
  await card.getByRole('link', { name: 'Tell us' }).click()

  await expect(page.getByRole('heading', { name: 'About your business' })).toBeVisible()
  const work = page.getByRole('checkbox', { name: 'Tell me about work through Q3 Interiors.' })
  const news = page.getByRole('checkbox', { name: 'Email me about new features.' })
  await expect(work).not.toBeChecked()
  await expect(news).not.toBeChecked()
  await expect(
    page.getByText(
      'Q3 Interiors may contact you on your business phone or email about working together. No obligation either way.',
    ),
  ).toBeVisible()
  await page.getByRole('button', { name: '6 to 10 years' }).click()
  await page.getByRole('button', { name: 'Just me' }).click()
  await page
    .getByRole('group', { name: 'Public liability insurance' })
    .getByRole('button', { name: 'Yes' })
    .click()
  await page.getByLabel('Website or Instagram').fill('www.example.com')
  await expect(page.getByText('Start the address with https://')).toBeVisible()
  await page.getByLabel('Website or Instagram').fill('https://example.com')
  await work.check()
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await expect
    .poll(() => ew.profile)
    .toMatchObject({
      years_trading_band: '6_to_10',
      team_size_band: 'just_me',
      insured: true,
      website: 'https://example.com',
      q3_work_interest: true,
    })
  expect(ew.profile?.product_emails).toBe(false)
  await expectNoSidewaysScroll(page)
  await snap(page, '42-about')

  // The card is gone for good once visited.
  await page.goto('/#/home')
  await expect(page.getByRole('link', { name: 'New estimate' })).toBeVisible()
  await expect(page.getByText(/Tell us about your business/)).toHaveCount(0)
})

const ROW = {
  trader_id: 't1',
  business_name: 'Murphy Plastering',
  trades: ['plasterer', 'brand_new_trade'],
  trade_other: null,
  counties: ['dublin'],
  years_trading_band: '6_to_10',
  team_size_band: 'just_me',
  business_type: 'sole_trader',
  vat_registered: true,
  insured: true,
  registrations: null,
  job_size_band: '1k_to_5k',
  website: 'https://example.com',
  heard_from: 'instagram',
  heard_from_other: null,
  q3_work_interest: true,
  q3_work_interest_at: '2026-11-30T10:00:00Z',
  product_emails: false,
  product_emails_at: null,
  profile_complete: true,
  utm_source: 'instagram',
  utm_medium: 'paid',
  utm_campaign: 'launch',
  utm_content: null,
  referrer_host: 'l.instagram.com',
  landing_path: '/#/',
  signed_up_at: '2026-11-20T10:00:00Z',
  last_active_at: '2026-11-30T09:00:00Z',
  estimates_sent: 7,
  opened_pct: 71,
  paying: true,
  topups: 1,
  job_kinds: ['bathroom', 'kitchen'],
  usual_size_band: '1k_to_5k',
  contact_email: 'office@example.com',
  contact_phone: '087 123 4567',
}

test('the tradesmen list for a Q3 admin: filters, a card opened, tolerant of new values', async ({
  page,
}) => {
  ew.house = { name: 'Q3 Interiors', phone: '01 555 0100', email: 'bookings@example.com' }
  ew.houseAdmin = true
  ew.adminRows = [
    ROW,
    {
      ...ROW,
      trader_id: 't2',
      business_name: 'Doyle Electrical',
      trades: ['electrician'],
      counties: ['cork'],
      q3_work_interest: false,
      paying: false,
      estimates_sent: 0,
      opened_pct: null,
      contact_email: null,
      contact_phone: null,
      job_kinds: [],
      usual_size_band: null,
    },
  ]
  await signIn(page)
  await expect(page.getByRole('link', { name: 'New estimate' })).toBeVisible()
  await page.getByRole('link', { name: 'Your account', exact: true }).click()
  await page.getByRole('link', { name: 'Tradesmen list' }).click()
  await expect(page.getByRole('heading', { name: 'Tradesmen' })).toBeVisible()
  await expect(page.getByText('Self-declared answers are not checked.')).toBeVisible()
  await expect(page.getByText('2 tradesmen')).toBeVisible()
  const card = page.getByRole('button', { name: /Murphy Plastering/ })
  await expect(card).toContainText('Plasterer, brand_new_trade')
  await expect(card).toContainText('Wants to hear about work')
  await expect(card).toContainText('087 123 4567')
  await expect(page.getByRole('button', { name: /Doyle Electrical/ })).not.toContainText('@')
  await expectNoSidewaysScroll(page)
  await snap(page, '43-admin-list')
  await card.click()
  await expect(page.getByRole('heading', { name: 'Worked out from estimates sent' })).toBeVisible()
  await expect(page.getByText('Bathroom, Kitchen')).toBeVisible()
  await expect(page.getByText('l.instagram.com')).toBeVisible()

  await page.getByRole('button', { name: 'Filter' }).click()
  await page.getByLabel('Wants to hear about work').check()
  await page.getByRole('button', { name: 'Show tradesmen' }).click()
  await expect(page.getByText('1 tradesman')).toBeVisible()
  await expect(page.getByRole('button', { name: /Doyle Electrical/ })).toHaveCount(0)
})

test('a house member who is not an admin, and a trader, are sent home from the list', async ({
  page,
}) => {
  ew.house = { name: 'Q3 Interiors', phone: null, email: null }
  ew.houseAdmin = false
  await signIn(page)
  await expect(page.getByRole('link', { name: 'New estimate' })).toBeVisible()
  await page.goto('/#/admin/traders')
  await expect(page).toHaveURL(/#\/home$/)
  await page.getByRole('link', { name: 'Your account', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Tradesmen list' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: /About your business/ })).toHaveCount(0)
})

test('a trader is sent home from the list too', async ({ page }) => {
  world.business = { ...BUSINESS }
  await signIn(page)
  await expect(page.getByRole('link', { name: 'New estimate' })).toBeVisible()
  await page.goto('/#/admin/traders')
  await expect(page).toHaveURL(/#\/home$/)
})
