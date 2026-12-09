import { describe, expect, it } from 'vitest'
import {
  DEPOSIT_DEFAULT,
  depositClause,
  depositNextLine,
  depositRuleLine,
  depositSentence,
  nextSteps,
  effectiveRule,
  forgetDeposit,
  keepDeposit,
  readDepositRule,
  sliderShown,
  startingDeposit,
} from '@/lib/deposit'
import { depositLine, sendOptionsCommitment, sendOptionsWayOut } from '@/lib/options'

describe("the deposit is the tradesman's choice (round 16)", () => {
  it('reads the rule tolerantly: pct null for materials, anything unreadable as 10%', () => {
    expect(readDepositRule({ mode: 'percent', pct: 25 })).toEqual({ mode: 'percent', pct: 25 })
    expect(readDepositRule({ mode: 'materials', pct: null, newer: 1 })).toEqual({
      mode: 'materials',
    })
    // Unreadable: the 10% every older version had (the contract's readDepositRule).
    expect(readDepositRule({ mode: 'percent', pct: 120 })).toEqual(DEPOSIT_DEFAULT)
    expect(readDepositRule({ mode: 'labour' })).toEqual(DEPOSIT_DEFAULT)
    // None at all (an older server, a hand-sent quote): null, and the screens read as today.
    expect(readDepositRule(undefined)).toBeNull()
    expect(readDepositRule(null)).toBeNull()
  })

  it("words the customer's sentence: his percentage, materials unnamed, none at zero", () => {
    expect(depositSentence({ mode: 'percent', pct: 25 }, 237500)).toBe(
      'A 25% deposit of €2,375 is required to get a start date.',
    )
    expect(depositSentence({ mode: 'materials' }, 120000)).toBe(
      'A deposit of €1,200 is required to get a start date.',
    )
    expect(depositSentence({ mode: 'materials' }, 120000)).not.toMatch(/material/i)
    expect(depositSentence({ mode: 'percent', pct: 0 }, 0)).toBeNull()
    expect(depositSentence({ mode: 'materials' }, 0)).toBeNull()
    // An older server: no rule, today's wording.
    expect(depositSentence(null, 100000)).toBe(
      'A 10% deposit of €1,000 is required to get a start date.',
    )
    expect(depositLine({ mode: 'percent', pct: 0 }, 0, 'Pat')).toBeNull()
  })

  it('words his next step by the same rule', () => {
    expect(depositNextLine({ mode: 'percent', pct: 25 }, 250000)).toBe(
      'Next: ring to take the 25% deposit (€2,500) and agree a start date.',
    )
    expect(depositNextLine({ mode: 'materials' }, 120000)).toBe(
      'Next: ring to take the deposit (€1,200) and agree a start date.',
    )
    expect(depositNextLine({ mode: 'percent', pct: 0 }, 0)).toBe(
      'Next: ring to agree a start date.',
    )
    expect(depositNextLine(null, 100000)).toBe(
      'Next: ring to take the 10% deposit (€1,000) and agree a start date.',
    )
  })

  it('states the rule he sends, and the commitment follows it', () => {
    expect(depositRuleLine({ mode: 'percent', pct: 25 }, null)).toBe(
      'Deposit: 25% of the option chosen.',
    )
    expect(depositRuleLine({ mode: 'materials' }, 120000)).toMatch(
      /^Deposit: the cost of materials, €1,200, on whichever option is chosen\./,
    )
    expect(depositRuleLine({ mode: 'percent', pct: 0 }, null)).toMatch(/^No deposit/)
    expect(sendOptionsCommitment('Aoife Byrne', { mode: 'percent', pct: 0 })).toBe(
      'Aoife can pick any of these and gets a quote at that price straight away. Only send options for a job you have seen or checked.',
    )
    expect(sendOptionsCommitment('Aoife', { mode: 'materials' }, 120000)).toMatch(
      /straight away, with a deposit of €1,200 to get a start date\./,
    )
    expect(depositClause(DEPOSIT_DEFAULT, null)).toBe(', with a 10% deposit to get a start date')
    expect(sendOptionsWayOut({ mode: 'percent', pct: 0 })).toMatch(/before you agree a start date/)
    expect(sliderShown(0)).toBe('No deposit')
    expect(sliderShown(25)).toBe('25%')
  })

  it('materials only where the estimate has a materials figure', () => {
    expect(effectiveRule({ mode: 'materials', pct: 25 }, 120000)).toEqual({ mode: 'materials' })
    expect(effectiveRule({ mode: 'materials', pct: 25 }, null)).toEqual({
      mode: 'percent',
      pct: 25,
    })
    expect(effectiveRule({ mode: 'materials', pct: 25 }, 0)).toEqual({ mode: 'percent', pct: 25 })
  })

  it("a revision starts from the last version's rule; edits on this phone win; new is 10%", () => {
    forgetDeposit('e1')
    expect(startingDeposit('e1', null)).toEqual({ mode: 'percent', pct: 10 })
    expect(startingDeposit('e1', { mode: 'percent', pct: 30 })).toEqual({
      mode: 'percent',
      pct: 30,
    })
    expect(startingDeposit('e1', { mode: 'materials' })).toEqual({ mode: 'materials', pct: 10 })
    keepDeposit('e1', { mode: 'percent', pct: 45 })
    expect(startingDeposit('e1', { mode: 'materials' })).toEqual({ mode: 'percent', pct: 45 })
    forgetDeposit('e1')
  })
})

describe('what happens next, for the customer (round 18)', () => {
  it('follows the deposit rule: three steps, or two with no deposit', () => {
    expect(
      nextSteps('Pat Sample Plumbing', 'Upgraded', { mode: 'percent', pct: 25 }, 250000),
    ).toEqual([
      'Pat Sample Plumbing has been told you chose Upgraded, and will be in touch.',
      "Pay the 25% deposit of €2,500 to Pat Sample Plumbing. They'll tell you how.",
      'Agree a start date with them.',
    ])
    expect(nextSteps('Pat', 'Premium', { mode: 'materials' }, 120000)[1]).toBe(
      "Pay the deposit of €1,200 to Pat. They'll tell you how.",
    )
    expect(nextSteps('Pat', 'Premium', { mode: 'materials' }, 120000).join(' ')).not.toMatch(
      /material/i,
    )
    expect(nextSteps('Pat', 'Standard', { mode: 'percent', pct: 0 }, 0)).toEqual([
      'Pat has been told you chose Standard, and will be in touch.',
      'Agree a start date with them.',
    ])
    // An older server: no rule, today's 10%.
    expect(nextSteps('Pat', 'Standard', null, 95000)[1]).toBe(
      "Pay the 10% deposit of €950 to Pat. They'll tell you how.",
    )
  })
})
