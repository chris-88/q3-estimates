import {
  businessFormSchema,
  businessRowSchema,
  centsToEuros,
  emptyBusinessForm,
  eurosToCents,
  formToWrite,
  initialsFrom,
  parsePercent,
  rowToForm,
  taxLabel,
} from './business'

const filled = (overrides: Partial<ReturnType<typeof emptyBusinessForm>> = {}) => ({
  ...emptyBusinessForm(),
  name: 'Murphy Plastering',
  ...overrides,
})

const messages = (values: ReturnType<typeof filled>) => {
  const result = businessFormSchema.safeParse(values)
  return result.success
    ? {}
    : Object.fromEntries(result.error.issues.map((i) => [i.path[0], i.message]))
}

describe('money and percentages', () => {
  it('reads euros as typed into whole cents', () => {
    expect(eurosToCents('300')).toBe(30000)
    expect(eurosToCents('€300.5')).toBe(30050)
    expect(eurosToCents(' 1,200.75 ')).toBe(120075)
    expect(eurosToCents('0.07')).toBe(7)
    expect(eurosToCents('-5')).toBeNull()
    expect(eurosToCents('3.555')).toBeNull()
    expect(eurosToCents('abc')).toBeNull()
  })

  it('writes cents back as plain euros', () => {
    expect(centsToEuros(30000)).toBe('300')
    expect(centsToEuros(30050)).toBe('300.50')
    expect(centsToEuros(7)).toBe('0.07')
  })

  it('reads percentages with up to two decimals', () => {
    expect(parsePercent('20')).toBe(20)
    expect(parsePercent('12.5%')).toBe(12.5)
    expect(parsePercent('1.234')).toBeNull()
    expect(parsePercent('-1')).toBeNull()
  })

  it('suggests initials from the name', () => {
    expect(initialsFrom('Murphy & Sons Plastering')).toBe('MSP')
    expect(initialsFrom('  joe  ')).toBe('J')
  })
})

describe('the business form', () => {
  it('needs only a name', () => {
    expect(messages(filled())).toEqual({})
    expect(messages(filled({ name: '  ' }))).toEqual({ name: 'Enter your business name.' })
  })

  it('rejects profit of 100% or more, since profit is a share of the price', () => {
    expect(messages(filled({ profitPct: '99.99' }))).toEqual({})
    expect(messages(filled({ profitPct: '100' }))).toHaveProperty('profitPct')
  })

  it('rejects a range or running costs outside 0 to 100', () => {
    expect(messages(filled({ rangePct: '101' }))).toHaveProperty('rangePct')
    expect(messages(filled({ companyCostPct: 'ten' }))).toHaveProperty('companyCostPct')
  })

  it('needs a typed rate for "plus VAT", and never supplies one', () => {
    expect(messages(filled({ taxMode: 'plus' }))).toEqual({
      taxRate: 'Enter the VAT rate you charge, like 13.5.',
    })
    expect(messages(filled({ taxMode: 'plus', taxRate: '0' }))).toHaveProperty('taxRate')
    expect(messages(filled({ taxMode: 'plus', taxRate: '13.5' }))).toEqual({})
  })

  it('"VAT included" shows the default rate, saves it with the mode, and the default as null', () => {
    expect(emptyBusinessForm().includedRate).toBe('13.5')
    expect(formToWrite(filled({ taxMode: 'included' }))).toMatchObject({
      tax_mode: 'included',
      tax_rate_pct: null,
    })
    expect(formToWrite(filled({ taxMode: 'included', includedRate: '23' }))).toMatchObject({
      tax_mode: 'included',
      tax_rate_pct: 23,
    })
    expect(messages(filled({ taxMode: 'included', includedRate: '0' }))).toHaveProperty(
      'includedRate',
    )
    // "Plus VAT" is never prefilled with the "included" rate.
    expect(formToWrite(filled({ taxMode: 'none', includedRate: '23' }))).toMatchObject({
      tax_rate_pct: null,
    })
  })

  it('reads a saved "VAT included" rate, and never carries it into "plus VAT"', () => {
    const row = (over: Record<string, unknown>) =>
      businessRowSchema.parse({
        owner_id: 'u',
        name: 'Murphy Plastering',
        logo_path: null,
        initials: null,
        phone: null,
        email: null,
        daily_rate_cents: null,
        company_cost_pct: null,
        profit_pct: null,
        range_pct: null,
        tax_mode: 'included',
        tax_rate_pct: null,
        ...over,
      })
    expect(rowToForm(row({}))).toMatchObject({ includedRate: '13.5', taxRate: '' })
    expect(rowToForm(row({ tax_rate_pct: 23 }))).toMatchObject({ includedRate: '23', taxRate: '' })
    expect(rowToForm(row({ tax_mode: 'plus', tax_rate_pct: 23 }))).toMatchObject({
      taxRate: '23',
      includedRate: '13.5',
    })
  })

  it('checks the email and phone only when given', () => {
    expect(messages(filled({ email: 'not-an-email' }))).toHaveProperty('email')
    expect(messages(filled({ phone: '087 123 4567', email: 'jo@example.com' }))).toEqual({})
  })

  it('writes blanks as null and converts money and percentages', () => {
    expect(
      formToWrite(
        filled({
          initials: 'mp',
          dailyRate: '300',
          profitPct: '20',
          taxMode: 'none',
          taxRate: '9',
        }),
      ),
    ).toEqual({
      name: 'Murphy Plastering',
      initials: 'MP',
      phone: null,
      email: null,
      daily_rate_cents: 30000,
      company_cost_pct: null,
      profit_pct: 20,
      range_pct: null,
      tax_mode: 'none',
      tax_rate_pct: null,
      plan_days_per_month: 20,
      plan_weeks_off: 0,
    })
    expect(formToWrite(filled({ planDays: 18, planWeeks: 4 }))).toMatchObject({
      plan_days_per_month: 18,
      plan_weeks_off: 4,
    })
    expect(businessFormSchema.safeParse(filled({ planDays: 32 })).success).toBe(false)
    expect(businessFormSchema.safeParse(filled({ planWeeks: 52 })).success).toBe(false)
    expect(formToWrite(filled({ taxMode: 'plus', taxRate: '13.5' }))).toMatchObject({
      tax_mode: 'plus',
      tax_rate_pct: 13.5,
    })
  })
})

describe('reading a business written by a newer version', () => {
  const row = {
    owner_id: 'u1',
    name: 'Murphy Plastering',
    logo_path: null,
    initials: null,
    phone: null,
    email: null,
    daily_rate_cents: 30000,
    company_cost_pct: '10.00',
    profit_pct: 20,
    range_pct: null,
    tax_mode: 'reverse_charge',
    tax_rate_pct: null,
    a_new_column: true,
  }

  it('accepts an unknown VAT mode, numeric strings and extra columns', () => {
    const parsed = businessRowSchema.parse(row)
    expect(parsed.tax_mode).toBe('reverse_charge')
    expect(parsed.company_cost_pct).toBe(10)
    expect(taxLabel(parsed.tax_mode, null)).toBeNull()
  })

  it('keeps the unknown VAT mode on save by leaving it out of the write', () => {
    const write = formToWrite(rowToForm(businessRowSchema.parse(row)))
    expect(write).not.toHaveProperty('tax_mode')
    expect(write).not.toHaveProperty('tax_rate_pct')
    expect(write.company_cost_pct).toBe(10)
  })
})
