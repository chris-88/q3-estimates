import { expect, type Page } from '@playwright/test'
import { expectNoSidewaysScroll, snap } from './fake-backend'

/** What a walk through onboarding answers. */
export type Answers = {
  name: string
  trades: string[]
  counties: { search: string; label: string }[]
  phone?: string
  email?: boolean
  vat: 'none' | 'included' | { plus: string }
  pricing: 'detailed' | 'single'
  dayRate?: string
  costs?: string
  profit?: string
}

export const ANSWERS: Answers = {
  name: 'Pat Sample Plumbing',
  trades: ['Plumber', 'Heating / gas engineer'],
  counties: [
    { search: 'dub', label: 'Dublin' },
    { search: 'mea', label: 'Meath' },
  ],
  phone: '087 765 4321',
  vat: 'included',
  pricing: 'detailed',
  dayRate: '300',
  costs: '20',
  profit: '15',
}

export const next = (page: Page) => page.getByRole('button', { name: 'Next' }).click()

const percent = (page: Page, value: string) =>
  page
    .locator('label')
    .filter({ hasText: new RegExp(`^${value === 'other' ? 'Other' : `${value}%`}$`) })
    .click()

/**
 * Answers every question from the current one (the name, or wherever it starts), checking each
 * heading. With `shots`, saves a screenshot of each step as `<shots>-NN-<step>`.
 */
export async function onboard(page: Page, a: Answers = ANSWERS, shots?: string) {
  let n = 0
  const shot = async (step: string) => {
    n += 1
    // Let the slide and the button's colour change finish, so the shot shows the settled screen.
    await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)))
    await page.evaluate(() => window.scrollTo({ top: 0 }))
    await expectNoSidewaysScroll(page)
    if (shots) await snap(page, `${shots}-${String(n).padStart(2, '0')}-${step}`, false)
  }

  await expect(page.getByRole('heading', { name: "What's your business called?" })).toBeVisible()
  await expect(page.getByLabel("What's your business called?")).toBeFocused()
  await page.getByLabel("What's your business called?").fill(a.name)
  await shot('name')
  await page.getByLabel("What's your business called?").press('Enter')

  await expect(page.getByRole('heading', { name: "What's your trade?" })).toBeFocused()
  for (const trade of a.trades) {
    const chip = page.getByRole('button', { name: trade, exact: true })
    if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  }
  await shot('trade')
  await next(page)

  await expect(page.getByRole('heading', { name: 'Where do you take work?' })).toBeFocused()
  for (const county of a.counties) {
    await page.getByLabel('Find a county').fill(county.search)
    const chip = page.getByRole('button', { name: county.label, exact: true })
    if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  }
  await shot('area')
  await next(page)

  // The sign-in email is already the business email: the phone, or "Skip, email only".
  await expect(page.getByLabel('What number can customers ring?')).toBeFocused()
  await expect(page.getByText(/Your estimates also show/)).toBeVisible()
  if (a.email) {
    await shot('contact')
    await page.getByRole('button', { name: 'Skip, email only' }).click()
  } else {
    await page.getByLabel('What number can customers ring?').fill(a.phone ?? '087 765 4321')
    await shot('contact')
    await page.keyboard.press('Enter')
  }

  await expect(page.getByRole('heading', { name: 'Do you charge VAT?' })).toBeFocused()
  if (a.vat === 'none') await page.getByRole('radio', { name: /^No\b/ }).check()
  else if (a.vat === 'included')
    await page.getByRole('radio', { name: /^Yes, included in my prices/ }).check()
  else {
    await page.getByRole('radio', { name: /^Yes, I add VAT on top/ }).check()
    await page.getByLabel('VAT rate (%)').fill(a.vat.plus)
  }
  await shot('vat')
  await next(page)

  await expect(page.getByRole('heading', { name: 'How do you price a job?' })).toBeFocused()
  await page
    .getByRole('radio', {
      name: a.pricing === 'single' ? /^I put in one price/ : /^Days, materials/,
    })
    .check()
  await shot('pricing')
  await next(page)

  if (a.pricing === 'detailed') {
    const rate = page.getByLabel("What do you pay yourself for a day's work?")
    await expect(rate).toBeFocused()
    await rate.fill(a.dayRate ?? '300')
    await shot('day-rate')
    await rate.press('Enter')

    await expect(
      page.getByRole('heading', { name: 'What do you add for running costs?' }),
    ).toBeFocused()
    await percent(page, a.costs ?? '20')
    await shot('costs')
    await next(page)

    await expect(page.getByRole('heading', { name: 'What profit do you add?' })).toBeFocused()
    await percent(page, a.profit ?? '15')
    await shot('profit')
    await next(page)
  }

  await expect(page.getByRole('heading', { name: "You're set up" })).toBeFocused()
  await shot('done')
}
