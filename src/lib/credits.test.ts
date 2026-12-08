import {
  balanceLine,
  freeLeftLine,
  ledgerText,
  newEstimateGate,
  salesOpen,
  sendCost,
} from './credits'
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

  it('works out what sending costs from the per-estimate charge', () => {
    const free = { ...summary([]), freeDraftsRemaining: 2, freeAllowanceApplies: true }
    expect(sendCost(free, 'e1')).toEqual({ kind: 'free' })
    expect(sendCost(summary([{ charge: 'free' }]), 'e1')).toEqual({ kind: 'free' })
    expect(sendCost(summary([{ charge: 'charged' }]), 'e1')).toEqual({ kind: 'paid_already' })
    expect(sendCost(summary([{ charge: 'house' }]), 'e1')).toEqual({ kind: 'house' })
    expect(sendCost(summary([]), 'e1')).toEqual({
      kind: 'charge',
      priceMicros: 1_000_000,
      availableMicros: 5_000_000,
      enough: true,
    })
    expect(sendCost(summary([{ charge: 'not_held' }], 500_000), 'e1')).toMatchObject({
      enough: false,
    })
    // A held estimate carries its hold to the revision.
    expect(sendCost(summary([{ charge: 'held' }], 0), 'e1')).toMatchObject({ enough: true })
    // A charge state from a newer release reads as the plain €1 line.
    expect(sendCost(summary([{ charge: 'refunded_v9' }]), 'e1')).toMatchObject({ kind: 'charge' })
  })

  it('leads with what the balance covers, from the server', () => {
    expect(balanceLine({ ...summary([], 20_000_000), estimatesCovered: 20 })).toBe(
      '€20.00: enough for 20 estimates',
    )
    expect(balanceLine({ ...summary([], 1_000_000), estimatesCovered: 1 })).toBe(
      '€1.00: enough for 1 estimate',
    )
    expect(balanceLine(summary([], 2_500_000))).toBe('€2.50')
    expect(
      freeLeftLine({ ...summary([]), freeDraftsRemaining: 2, freeAllowanceApplies: true }),
    ).toBe('2 free estimates left')
    expect(freeLeftLine(summary([]))).toBeNull()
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

describe('whether another estimate can be started (round 11a)', () => {
  const state = (over: Record<string, unknown> = {}) => ({
    ...summary([], 0),
    // As live: false once the free ones are used.
    freeAllowanceApplies: false,
    freeDraftsRemaining: 0,
    pricePerEstimateMicros: 1_000_000,
    salesEnabled: true as boolean | null,
    ...over,
  })

  it('stays open with free estimates left, or credit for one more', () => {
    expect(newEstimateGate(state({ freeDraftsRemaining: 1 }))).toEqual({ kind: 'open' })
    expect(newEstimateGate(state({ availableMicros: 1_000_000 }))).toEqual({ kind: 'open' })
  })

  it('asks for credit once the free ones are used and there is none', () => {
    expect(newEstimateGate(state())).toEqual({
      kind: 'top_up',
      reason: 'You have used your 3 free estimates. Add credit to write another.',
    })
    // Some credit, but under the price of one estimate.
    expect(newEstimateGate(state({ availableMicros: 500_000 }))).toEqual({
      kind: 'top_up',
      reason: 'You do not have enough credit for another estimate. Add credit to write another.',
    })
  })

  it('agrees with Send for an estimate not sent yet', () => {
    for (const s of [
      state(),
      state({ availableMicros: 999_999 }),
      state({ freeDraftsRemaining: 2 }),
    ]) {
      const cost = sendCost(s, 'not-sent-yet')
      const blocked = cost.kind === 'charge' && !cost.enough
      expect(newEstimateGate(s).kind === 'top_up').toBe(blocked)
    }
  })

  it('never shuts the door with no way to pay, or without a summary', () => {
    expect(newEstimateGate(state({ salesEnabled: false }))).toEqual({ kind: 'open' })
    expect(newEstimateGate(state({ salesEnabled: null }))).toEqual({ kind: 'open' })
    expect(newEstimateGate(undefined)).toEqual({ kind: 'open' })
    expect(newEstimateGate(null)).toEqual({ kind: 'open' })
  })
})
