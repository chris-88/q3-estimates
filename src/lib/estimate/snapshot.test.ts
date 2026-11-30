import { describe, expect, it } from 'vitest'
import {
  houseIdentity,
  isNextStepUrl,
  buildPublicSnapshot,
  dublinDate,
  emptyScope,
  ESTIMATE_NOTICE,
  initialsFor,
  PublicSnapshotSchema,
  type ScopeDraft,
} from './index.ts'

const scope: ScopeDraft = {
  ...emptyScope(),
  title: 'Bathroom renovation',
  jobAddress: '1 Private Road',
  inclusions: [
    { id: 'a', text: 'Strip out to plaster', confirmed: true, source: 'ai' },
    { id: 'b', text: 'Unchecked line', confirmed: false, source: 'ai' },
  ],
  exclusions: [{ id: 'c', text: 'Supply of tiles', confirmed: true, source: 'trader' }],
  customerSupplied: [{ id: 'd', text: 'Tiles', confirmed: true, source: 'trader' }],
  reviewFlags: ['PRIVATE FLAG'],
}

const build = (overrides: Partial<Parameters<typeof buildPublicSnapshot>[0]> = {}) =>
  buildPublicSnapshot({
    scope,
    business: {
      name: 'Doyle Plumbing',
      email: 'office@example.com',
      phone: '01 234 5678',
      initials: null,
      taxMode: 'none',
      taxRatePct: null,
    },
    range: { lowerCents: 334_125, upperCents: 408_375 },
    taxLabel: 'No VAT',
    publishedAt: new Date('2026-11-30T23:30:00Z'),
    ...overrides,
  })

describe('public snapshot', () => {
  it('holds exactly the allowlisted fields', () => {
    const s = build()
    expect(Object.keys(s).sort()).toEqual(
      [
        'schemaVersion',
        'business',
        'jobTitle',
        'inclusions',
        'exclusions',
        'exclusionsNoneSpecified',
        'assumptions',
        'customerSupplied',
        'range',
        'taxLabel',
        'estimateDate',
        'notice',
      ].sort(),
    )
    expect(Object.keys(s.business).sort()).toEqual([
      'email',
      'initials',
      'logoUrl',
      'name',
      'phone',
    ])
    expect(Object.keys(s.range).sort()).toEqual(['lowerCents', 'upperCents'])
    expect(s.notice).toBe(ESTIMATE_NOTICE)
  })

  it('publishes only confirmed lines and nothing private', () => {
    const s = build()
    expect(s.inclusions).toEqual(['Strip out to plaster'])
    const text = JSON.stringify(s)
    for (const secret of ['Unchecked line', 'PRIVATE FLAG', '1 Private Road', '371250', 'margin']) {
      expect(text).not.toContain(secret)
    }
  })

  it('a strict schema refuses an extra key', () => {
    const s = build()
    expect(PublicSnapshotSchema.safeParse({ ...s, centralCents: 371_250 }).success).toBe(false)
    expect(
      PublicSnapshotSchema.safeParse({ ...s, business: { ...s.business, dailyRateCents: 1 } })
        .success,
    ).toBe(false)
  })

  it('dates the estimate in Dublin and derives initials when none are set', () => {
    const s = build()
    expect(s.estimateDate).toBe('2026-11-30')
    expect(dublinDate(new Date('2026-06-30T23:30:00Z'))).toBe('2026-07-01')
    expect(s.business.initials).toBe('DP')
    expect(
      build({ business: { ...build().business, taxMode: null, taxRatePct: null, initials: 'Q3' } })
        .business.initials,
    ).toBe('Q3')
    expect(initialsFor('  ')).toBe('?')
    expect(initialsFor("O'Brien & Sons Ltd")).toBe('OS')
  })

  it('"none specified" only stands when there are no exclusions', () => {
    expect(build().exclusionsNoneSpecified).toBe(false)
    expect(
      build({ scope: { ...scope, exclusions: [], exclusionsNoneSpecified: true } })
        .exclusionsNoneSpecified,
    ).toBe(true)
  })

  it('throws rather than publish an incomplete snapshot', () => {
    expect(() => build({ scope: { ...scope, title: null } })).toThrow()
  })
})

describe('house estimates (round 3)', () => {
  it('carry the house marker; the stored snapshot never holds a next step', () => {
    const s = build({ house: true })
    expect(s.house).toBe(true)
    expect(s).not.toHaveProperty('nextStep')
    expect(build()).not.toHaveProperty('house')
  })

  it('a next step must be on book.q3interiors.ie over https', () => {
    expect(isNextStepUrl('https://book.q3interiors.ie/#/enquiry/x')).toBe(true)
    for (const bad of [
      'https://evil.example/',
      'http://book.q3interiors.ie/',
      'https://book.q3interiors.ie.evil.example/',
      'https://book.q3interiors.ie:444/',
      'not a url',
      null,
    ])
      expect(isNextStepUrl(bad)).toBe(false)
    const s = build()
    expect(
      PublicSnapshotSchema.safeParse({
        ...s,
        nextStep: { label: 'Get my quote', url: 'https://evil.example/' },
      }).success,
    ).toBe(false)
  })

  it('the house identity always says VAT included', () => {
    expect(
      houseIdentity({ name: 'Q3 Interiors', phone: null, email: 'office@example.com' }),
    ).toEqual({
      name: 'Q3 Interiors',
      email: 'office@example.com',
      phone: null,
      taxMode: 'included',
      taxRatePct: null,
    })
  })
})
