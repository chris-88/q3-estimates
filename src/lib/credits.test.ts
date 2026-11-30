import { ledgerText, salesOpen, sendCost, usageLine } from './credits'
import { safeBack } from '@/pages/credits-page'
import { HELD_POLL_MS, summaryPollMs } from '@/api/credits'

const summary = (estimates: Record<string, unknown>[], availableMicros = 5_000_000) => ({
  balanceMicros: availableMicros,
  reservedMicros: 0,
  availableMicros,
  freeDraftLimit: 3,
  freeDraftsRemaining: 0,
  freeAllowanceApplies: false,
  tariffVersion: 'v0-placeholder',
  tariffApproved: false,
  estimates: estimates.map((e) => ({
    estimateId: 'e1',
    free: false,
    usageMicros: 10_000,
    unbilledMicros: 10_000,
    reservedMicros: 0,
    settledMicros: 0,
    operations: 1,
    ...e,
  })),
})

describe('credits in plain words', () => {
  it('words each ledger line, and a kind it does not know', () => {
    expect(ledgerText('purchase', 10_000_000, null)).toEqual({ text: 'Top-up', amount: '+€10.00' })
    expect(ledgerText('bonus', 10_000_000, null)).toEqual({
      text: 'Welcome bonus',
      amount: '+€10.00',
    })
    expect(ledgerText('settle', 10_000, 'Bathroom, Mrs D')).toEqual({
      text: 'Estimate delivered: Bathroom, Mrs D',
      amount: '−€0.01',
    })
    expect(ledgerText('refund_v2', 500_000, null).text).toBe('Account change')
  })

  it('works out what sending costs from the summary only', () => {
    expect(sendCost(summary([]), 'e1')).toEqual({ kind: 'none' })
    expect(sendCost(summary([{ free: true }]), 'e1')).toEqual({ kind: 'free' })
    expect(sendCost(summary([{}]), 'e1')).toEqual({
      kind: 'charge',
      usageMicros: 10_000,
      availableMicros: 5_000_000,
      enough: true,
    })
    expect(sendCost(summary([{}], 5_000), 'e1')).toMatchObject({ enough: false })
  })

  it('keeps the usage line quiet', () => {
    expect(usageLine(summary([]), 'e1')).toBeNull()
    expect(usageLine(summary([{ free: true }]), 'e1')).toMatch(/free drafts/)
    expect(usageLine(summary([{}]), 'e1')).toBe(
      'Usage so far €0.01. Charged only when your customer opens the estimate.',
    )
  })

  it('offers top-up unless the server or checkout says sales are off', () => {
    expect(salesOpen(null, false)).toBe(true)
    expect(salesOpen(false, false)).toBe(false)
    expect(salesOpen(true, true)).toBe(false)
  })

  it('only goes back to an estimate of this app', () => {
    expect(safeBack('/estimates/0b0f5c1e-1f9d-4c1a-9a43-6a1b2c3d4e5f/send')).toBe(
      '/estimates/0b0f5c1e-1f9d-4c1a-9a43-6a1b2c3d4e5f/send',
    )
    expect(safeBack('https://evil.example.com')).toBeNull()
    expect(safeBack('//evil.example.com')).toBeNull()
  })
})

describe('refreshing the credit summary', () => {
  it('polls every 20 seconds only while something is held', () => {
    expect(summaryPollMs({ reservedMicros: 10_000 }, false)).toBe(HELD_POLL_MS)
    expect(HELD_POLL_MS).toBe(20_000)
    expect(summaryPollMs({ reservedMicros: 0 }, false)).toBe(false)
    expect(summaryPollMs(undefined, undefined)).toBe(false)
    expect(summaryPollMs({ reservedMicros: 0 }, 2000)).toBe(2000)
  })
})
