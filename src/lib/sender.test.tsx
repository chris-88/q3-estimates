import { render, screen } from '@testing-library/react'
import { PublicEstimateView } from '@/components/public-estimate-view'
import type { PublicSnapshot } from '@/lib/estimate'
import {
  afterSignInPath,
  clearPendingEnquiry,
  enquiryConsoleUrl,
  readEnquiryId,
  rememberPendingEnquiry,
  senderIdentity,
  senderName,
} from './sender'

const ID = '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f'

const snapshot = (extra: Partial<PublicSnapshot> = {}): PublicSnapshot => ({
  schemaVersion: 1,
  business: { name: 'Q3 Interiors', logoUrl: null, initials: null, phone: null, email: null },
  jobTitle: 'Bathroom refit',
  inclusions: ['Strip out'],
  exclusions: [],
  exclusionsNoneSpecified: true,
  assumptions: [],
  customerSupplied: [],
  range: { lowerCents: 100000, upperCents: 120000 },
  taxLabel: 'VAT included',
  estimateDate: '2026-11-30',
  notice: 'This is an estimate.',
  ...extra,
})

afterEach(() => window.sessionStorage.clear())

describe('the sender', () => {
  it('sends a house member as the house, VAT included', () => {
    const sender = {
      kind: 'house' as const,
      house: { name: 'Q3 Interiors', phone: '01 555 0100', email: null },
      business: null,
      admin: false,
    }
    expect(senderName(sender)).toBe('Q3 Interiors')
    expect(senderIdentity(sender)).toMatchObject({ name: 'Q3 Interiors', taxMode: 'included' })
  })

  it('reads only a well-formed enquiry id', () => {
    expect(readEnquiryId(ID.toUpperCase())).toBe(ID)
    expect(readEnquiryId('1; drop table')).toBeNull()
    expect(readEnquiryId(null)).toBeNull()
  })

  it('returns to a pending enquiry after sign-in, kept for this tab only', () => {
    expect(afterSignInPath()).toBe('/home')
    rememberPendingEnquiry(ID)
    expect(window.localStorage.getItem('q3.estimates.pendingEnquiry')).toBeNull()
    expect(afterSignInPath()).toBe(`/new?enquiry=${ID}`)
    clearPendingEnquiry()
    expect(afterSignInPath()).toBe('/home')
    expect(enquiryConsoleUrl(ID)).toBe(`https://staff.q3interiors.ie/#/enquiries/${ID}`)
  })
})

describe('the customer page for a house estimate', () => {
  it('shows the Q3 Interiors wordmark and Get my quote after the price', () => {
    render(
      <PublicEstimateView
        estimate={snapshot({
          house: true,
          nextStep: { label: 'Get my quote', url: `https://book.q3interiors.ie/#/quote/${ID}` },
        })}
      />,
    )
    expect(screen.getByRole('img', { name: 'Q3 Interiors' })).toHaveAttribute(
      'src',
      '/brand/q3-full-black.svg',
    )
    const button = screen.getByRole('link', { name: 'Get my quote' })
    const text = document.body.textContent ?? ''
    expect(text.indexOf('€1,000.00')).toBeLessThan(text.indexOf('Get my quote'))
    expect(button).toHaveAttribute('href', `https://book.q3interiors.ie/#/quote/${ID}`)
  })

  it('never offers a next step on another host', () => {
    const bad = snapshot()
    ;(bad as unknown as { nextStep: unknown }).nextStep = {
      label: 'Get my quote',
      url: 'https://evil.example.com/',
    }
    render(<PublicEstimateView estimate={bad} />)
    expect(screen.queryByRole('link', { name: 'Get my quote' })).not.toBeInTheDocument()
  })
})
