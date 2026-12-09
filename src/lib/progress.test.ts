import { describe, expect, it } from 'vitest'
import { nextSteps } from '@/lib/deposit'
import {
  NO_PROGRESS,
  chipDay,
  depositConfirm,
  depositTakenLine,
  nothingOutstanding,
  progressChip,
  progressNextLine,
  readStartDate,
  readTakenOn,
  shortDay,
  stepsWithProgress,
} from '@/lib/progress'

const BEFORE = 'Next: ring to take the 10% deposit (€1,000) and agree a start date.'
const taken = { depositTakenOn: '2026-12-09', startDate: null }
const dated = { depositTakenOn: null, startDate: '2027-01-12' }
const both = { depositTakenOn: '2026-12-09', startDate: '2027-01-12' }

describe('reading', () => {
  it('takes plain days and dates, and nothing else', () => {
    expect(readStartDate('2027-01-12')).toBe('2027-01-12')
    expect(readStartDate('soon')).toBeNull()
    expect(readStartDate(undefined)).toBeNull()
    expect(readTakenOn('2026-12-09')).toBe('2026-12-09')
    expect(readTakenOn(42)).toBeNull()
  })

  it('words the days', () => {
    expect(shortDay('2027-01-12')).toBe('Tue 12 Jan')
    expect(chipDay('2027-01-12')).toBe('12 Jan')
  })
})

describe("the tradesman's side", () => {
  it('follows the state for a deposit', () => {
    expect(progressNextLine(BEFORE, true, 100000, NO_PROGRESS)).toBe(BEFORE)
    expect(progressNextLine(BEFORE, true, 100000, taken)).toBe('Next: ring to agree a start date.')
    expect(progressNextLine(BEFORE, true, 100000, both)).toBe('Starts Tue 12 Jan.')
    expect(progressNextLine(BEFORE, true, 100000, dated)).toBe(
      'Starts Tue 12 Jan. Next: ring to take the deposit (€1,000).',
    )
  })

  it('without a deposit, only the date moves it', () => {
    const before = 'Next: ring to agree a start date.'
    expect(progressNextLine(before, false, null, NO_PROGRESS)).toBe(before)
    expect(progressNextLine(before, false, null, dated)).toBe('Starts Tue 12 Jan.')
  })

  it('says when nothing is outstanding', () => {
    expect(nothingOutstanding(true, dated)).toBe(false)
    expect(nothingOutstanding(true, both)).toBe(true)
    expect(nothingOutstanding(false, dated)).toBe(true)
    expect(nothingOutstanding(false, NO_PROGRESS)).toBe(false)
  })

  it('reads the chip: the date first, then the deposit', () => {
    expect(progressChip(NO_PROGRESS)).toBeNull()
    expect(progressChip(taken)).toBe('Deposit taken')
    expect(progressChip(both)).toBe('Starts 12 Jan')
  })

  it('words the done line and the confirm', () => {
    expect(depositTakenLine(100000, '2026-12-09')).toBe('€1,000 deposit taken 9 Dec.')
    expect(depositConfirm(100000)).toBe(
      'Mark the €1,000 deposit as taken? Your customer will see this.',
    )
  })
})

describe("the customer's steps", () => {
  const rule = { mode: 'percent', pct: 10 } as const
  const plan = [
    { key: 'deposit', cents: 100000 },
    { key: 'halfway', cents: 425000 },
    { key: 'completion', cents: 475000 },
  ]

  it('marks the deposit and the date as done, the rest as they are', () => {
    const steps = nextSteps('Pat', 'Standard', rule, 100000, plan)
    expect(stepsWithProgress(steps, 'Pat', 100000, both)).toEqual([
      { text: 'Pat has been told you chose Standard, and will be in touch.', done: false },
      { text: 'Pat has marked your deposit of €1,000 as received on 9 Dec.', done: true },
      { text: 'Start date: Tue 12 Jan 2027.', done: true },
      { text: "Pay the rest as set out under How you'd pay.", done: false },
    ])
  })

  it('materials and no deposit', () => {
    const materials = nextSteps('Pat', 'Premium', { mode: 'materials' }, 120000, null)
    expect(stepsWithProgress(materials, 'Pat', 120000, taken)[1]).toEqual({
      text: 'Pat has marked your deposit of €1,200 as received on 9 Dec.',
      done: true,
    })
    const zero = nextSteps('Pat', 'Standard', { mode: 'percent', pct: 0 }, 0, null)
    expect(stepsWithProgress(zero, 'Pat', 0, dated).map((s) => s.done)).toEqual([false, true])
  })

  it('without anything marked, nothing changes', () => {
    const steps = nextSteps('Pat', 'Standard', rule, 100000, null)
    expect(stepsWithProgress(steps, 'Pat', 100000, NO_PROGRESS).every((s) => !s.done)).toBe(true)
  })
})
