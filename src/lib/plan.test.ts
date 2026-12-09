import { afterEach, describe, expect, it } from 'vitest'
import { buildEstimateOptions, defaultOptionWords } from '@/lib/estimate'
import { nextSteps } from '@/lib/deposit'
import {
  forgetWeeks,
  keepWeeks,
  parseWeeks,
  planLabel,
  planRuleLine,
  planText,
  readPlan,
  staged,
  startingWeeks,
  traderPlanLine,
  weeksFromDays,
} from '@/lib/plan'

afterEach(() => forgetWeeks('e1'))

const plans = (jobWeeks: number | null, pct = 10) =>
  buildEstimateOptions(1000000, defaultOptionWords(null), 'general', {
    rule: { mode: 'percent', pct },
    jobWeeks,
  }).items.map((i) => readPlan(i.plan))

describe('the payment plan (round 19)', () => {
  it('reads the contract worked examples in the brief words', () => {
    const six = plans(6)[0]!
    expect(six.map((l) => l.cents)).toEqual([100000, 425000, 475000])
    expect(planText(six)).toBe(
      'Deposit to get a start date €1,000 · Halfway through the job €4,250 · When the job is finished €4,750',
    )
    expect(staged(six)).toBe(true)
    const three = plans(3)[0]!
    expect(planText(three)).toBe(
      'Deposit to get a start date €1,000 · When the job is finished €9,000',
    )
    expect(staged(three)).toBe(false)
    expect(plans(null)[0]!.map((l) => l.key)).toEqual(['deposit', 'balance'])
    // No deposit: no deposit line.
    expect(planText(plans(6, 0)[0]!)).toBe(
      'Halfway through the job €4,750 · When the job is finished €5,250',
    )
    expect(traderPlanLine(six)).toBe(
      'Payment plan: €1,000 deposit · €4,250 halfway · €4,750 at the end',
    )
  })

  it('reads tolerantly: none is null (today), an unknown key is a plain payment', () => {
    expect(readPlan(null)).toBeNull()
    expect(readPlan(undefined)).toBeNull()
    expect(readPlan({ version: 'x', lines: [] })).toBeNull()
    expect(
      readPlan({ version: 'x', lines: [{ key: 'retention', cents: 5000 }, { bad: 1 }] }),
    ).toEqual([{ key: 'retention', cents: 5000 }])
    expect(planLabel('retention')).toBe('Payment')
  })

  it('the job length: half weeks, prefilled from labour days, kept on the phone', () => {
    expect(weeksFromDays(5)).toBe(1)
    expect(weeksFromDays(21)).toBe(4.5)
    expect(weeksFromDays(null)).toBeNull()
    expect(parseWeeks('')).toBeNull()
    expect(parseWeeks('6')).toBe(6)
    expect(parseWeeks('2,5')).toBe(2.5)
    expect(parseWeeks('0')).toBeUndefined()
    expect(parseWeeks('six')).toBeUndefined()
    expect(startingWeeks('e1', undefined, 25)).toBe(5)
    expect(startingWeeks('e1', 3, 25)).toBe(3)
    expect(startingWeeks('e1', null, 25)).toBeNull()
    keepWeeks('e1', 8)
    expect(startingWeeks('e1', 3, 25)).toBe(8)
    keepWeeks('e1', null)
    expect(startingWeeks('e1', 3, 25)).toBeNull()
  })

  it('says the rule on Check and send, and the steps point to the plan', () => {
    expect(planRuleLine(6)).toMatch(/^Job length: 6 weeks\. Payment plan: the deposit, a halfway/)
    expect(planRuleLine(null)).toBe(
      'Job length: not given. Payment plan: the deposit, then the balance when the job is finished.',
    )
    const ten = { mode: 'percent', pct: 10 } as const
    // Long job, 10%: the deposit, the start date, then the rest as the plan sets out.
    expect(nextSteps('Pat', 'Standard', ten, 100000, plans(6)[0])).toEqual([
      'Pat has been told you chose Standard, and will be in touch.',
      "Pay the 10% deposit of €1,000 to Pat. They'll tell you how.",
      'Agree a start date with them.',
      "Pay the rest as set out under How you'd pay.",
    ])
    // Short job: the same four (the balance is after the deposit).
    expect(nextSteps('Pat', 'Standard', ten, 100000, plans(3)[0])).toHaveLength(4)
    // 0% on a long job: no deposit step; the first payment is halfway.
    expect(nextSteps('Pat', 'Standard', { mode: 'percent', pct: 0 }, 0, plans(6, 0)[0])).toEqual([
      'Pat has been told you chose Standard, and will be in touch.',
      'Agree a start date with them.',
      "Pay the rest as set out under How you'd pay.",
    ])
    // Materials: the amount, never the word.
    const materials = nextSteps('Pat', 'Premium', { mode: 'materials' }, 120000, [
      { key: 'deposit', cents: 120000 },
      { key: 'halfway', cents: 160875 },
      { key: 'completion', cents: 184125 },
    ])
    expect(materials[1]).toBe("Pay the deposit of €1,200 to Pat. They'll tell you how.")
    expect(materials.join(' ')).not.toMatch(/material/i)
    // No plan: as before, three steps.
    expect(nextSteps('Pat', 'Standard', ten, 100000, null)).toHaveLength(3)
  })
})
