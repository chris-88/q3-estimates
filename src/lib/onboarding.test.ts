import {
  canOpen,
  firstUnanswered,
  fixedDone,
  nextStep,
  previousStep,
  priceModeOf,
  progressOf,
  type Known,
} from './onboarding'

const business = (over: Partial<NonNullable<Known['business']>> = {}) => ({
  name: 'Pat Sample Plumbing',
  phone: null,
  email: null,
  tax_mode: 'unset',
  default_price_mode: 'detailed',
  daily_rate_cents: null,
  company_cost_pct: null,
  profit_pct: null,
  ...over,
})

describe('onboarding steps', () => {
  it('starts at the name with nothing saved, and counts answers from what was saved', () => {
    const none: Known = { business: null, trades: [], counties: [] }
    expect(firstUnanswered(none)).toBe('name')
    expect(fixedDone(none)).toBe(0)

    const four: Known = {
      business: business({ phone: '087 765 4321' }),
      trades: ['plumber'],
      counties: ['dublin'],
    }
    expect(firstUnanswered(four)).toBe('vat')
    expect(fixedDone(four)).toBe(4)
  })

  it('asks the phone question even though the sign-in email was saved with the name', () => {
    const base = { trades: ['plumber'], counties: ['dublin'] }
    const named = business({ email: 'pat@example.com' })
    expect(firstUnanswered({ ...base, business: named })).toBe('contact')
    expect(fixedDone({ ...base, business: named })).toBe(3)
    expect(canOpen('vat', { ...base, business: named })).toBe(true)
    expect(canOpen('pricing', { ...base, business: named })).toBe(false)
    expect(canOpen('vat', { ...base, business: business() })).toBe(false)
    // "Skip, email only", then VAT answered: the contact counts.
    expect(firstUnanswered({ ...base, business: { ...named, tax_mode: 'none' } })).toBe('pricing')
  })

  it('treats the pricing question as answered only when it can be told from the default', () => {
    const base = { trades: ['plumber'], counties: ['dublin'] }
    const vatDone = business({ email: 'pat@example.com', tax_mode: 'none' })
    expect(firstUnanswered({ ...base, business: vatDone })).toBe('pricing')
    expect(
      firstUnanswered({ ...base, business: { ...vatDone, default_price_mode: 'single' } }),
    ).toBe('done')
    expect(firstUnanswered({ ...base, business: { ...vatDone, daily_rate_cents: 30000 } })).toBe(
      'costs',
    )
    expect(
      firstUnanswered({
        ...base,
        business: { ...vatDone, daily_rate_cents: 30000, company_cost_pct: 20, profit_pct: 15 },
      }),
    ).toBe('done')
  })

  it('branches after pricing and goes back the same way', () => {
    expect(nextStep('pricing', 'single')).toBe('done')
    expect(nextStep('pricing', 'detailed')).toBe('day-rate')
    expect(nextStep('profit', 'detailed')).toBe('done')
    expect(previousStep('done', 'single')).toBe('pricing')
    expect(previousStep('done', 'detailed')).toBe('profit')
    expect(previousStep('name', 'detailed')).toBeNull()
    expect(previousStep('trade', 'detailed')).toBe('name')
  })

  it('opens no step past the first unanswered one', () => {
    const known: Known = { business: business(), trades: [], counties: [] }
    expect(canOpen('name', known)).toBe(true)
    expect(canOpen('trade', known)).toBe(true)
    expect(canOpen('area', known)).toBe(false)
    expect(canOpen('done', known)).toBe(false)
    // "Days, materials…" saved as the default: the day rate opens next, nothing past it.
    const priced: Known = {
      business: business({ phone: '087 765 4321', tax_mode: 'none' }),
      trades: ['plumber'],
      counties: ['dublin'],
    }
    expect(firstUnanswered(priced)).toBe('pricing')
    expect(canOpen('day-rate', priced)).toBe(true)
    expect(canOpen('costs', priced)).toBe(false)
  })

  it('names the section and step, with a reliable total in each', () => {
    expect(progressOf('name')).toEqual({ caption: 'Your business · 1 of 4', filled: 1 })
    expect(progressOf('contact')).toEqual({ caption: 'Your business · 4 of 4', filled: 4 })
    expect(progressOf('pricing')).toEqual({ caption: 'Your prices · 2 of 2', filled: 6 })
    expect(progressOf('costs')).toEqual({ caption: 'Your day rate · 2 of 3', filled: 6 })
    expect(progressOf('done')).toBeNull()
  })

  it('reads an unknown price mode as detailed', () => {
    const known: Known = {
      business: business({ default_price_mode: 'per_m2' }),
      trades: [],
      counties: [],
    }
    expect(priceModeOf(known)).toBe('detailed')
  })
})
