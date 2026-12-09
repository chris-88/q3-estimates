import { describe, expect, it } from 'vitest'
import { offeredOptions } from '@/api/options'
import { buildEstimateOptions, defaultOptionWords, type QuoteSummaryRow } from '@/lib/estimate'
import {
  choiceCardLine,
  choiceChipLabel,
  choiceNextLine,
  choseLine,
  formatAmount,
  depositLine,
  fittingsPrompt,
  optionPricesLine,
  optionStep,
  optionsExplainer,
  sharedFirstPoint,
  oneLine,
  sendOptionsCommitment,
  summaryChoice,
  traderChoiceLine,
  updateAfterChoiceAsk,
  vatSentence,
  withOptionsRange,
  wordsProblem,
  wordsToSend,
} from '@/lib/options'
import { jobChip } from '@/lib/quotes'

const options = buildEstimateOptions(
  950000,
  defaultOptionWords('bathroom_fitter'),
  'bathroom_fitter',
)

describe('three options, the tradesman before sending', () => {
  it('shows each row with its step from the library, and asks whether the step is enough', () => {
    expect(options.items.map((i) => [i.name, optionStep(i), i.priceCents])).toEqual([
      ['Standard', 'your price', 950000],
      // The real uplift after rounding (the contract's actualPct), never a fixed "+5%".
      ['Upgraded', '+5.3%, €500 more', 1000000],
      ['Premium', '+10%, €950 more', 1045000],
    ])
    expect(fittingsPrompt(options.items)).toBe(
      'Is €500 enough for the better fittings? If not, raise your price or change the words.',
    )
    expect(optionPricesLine(options.items)).toBe('€9,500 · €10,000 · €10,450')
  })

  it('states the commitment with the name, or "your customer"; never a guess at gender', () => {
    expect(sendOptionsCommitment('Aoife Byrne')).toBe(
      'Aoife can pick any of these and gets a quote at that price straight away, with a 10% deposit to get a start date. Only send options for a job you have seen or checked.',
    )
    expect(sendOptionsCommitment(null)).toMatch(/^Your customer can pick/)
    for (const line of [
      sendOptionsCommitment(null),
      updateAfterChoiceAsk(null, 'Upgraded', 1000000),
      updateAfterChoiceAsk('Aoife', 'Upgraded', 1000000),
    ])
      expect(line).not.toMatch(/\b(he|she|him|her|his|hers)\b/i)
  })

  it('checks the words against the contract caps; empty points are dropped when sent', () => {
    const words = defaultOptionWords('general')
    expect(wordsProblem(words)).toBeNull()
    expect(wordsProblem([{ ...words[0]!, summary: ' ' }, words[1]!, words[2]!])).toBe(
      'Write a line about Standard.',
    )
    expect(wordsProblem([words[0]!, { ...words[1]!, points: ['', ' '] }, words[2]!])).toBe(
      'Give Upgraded at least one point.',
    )
    expect(wordsProblem([words[0]!, words[1]!, { ...words[2]!, summary: 'x'.repeat(141) }])).toBe(
      'Keep the words for Premium shorter.',
    )
    expect(wordsToSend([{ ...words[0]!, points: ['a', ''] }])[0]!.points).toEqual(['a'])
  })

  it('prices an estimate without a range as publish does (0), and leaves a set range alone', () => {
    const est = { pricing: { rangePct: null as number | null } }
    expect(withOptionsRange(true, est).pricing.rangePct).toBe(0)
    expect(withOptionsRange(false, est).pricing.rangePct).toBeNull()
    expect(withOptionsRange(true, { pricing: { rangePct: 10 } }).pricing.rangePct).toBe(10)
  })
})

describe('three options, the customer', () => {
  it('follows the estimate VAT line, never a fixed "Prices include VAT"', () => {
    expect(vatSentence('VAT included')).toBe('Prices include VAT.')
    expect(vatSentence('No VAT')).toBe('No VAT is added to these prices.')
    expect(vatSentence('plus VAT at 23%')).toBe('VAT at 23% is added to these prices.')
    expect(vatSentence('Something newer')).toBe('Prices: Something newer.')
    expect(optionsExplainer('plus VAT at 13.5%')).toBe(
      'All three are the same job. They differ in the finish and the fittings. Choosing one gets you a quote at that price. VAT at 13.5% is added to these prices.',
    )
  })

  it('states the deposit as the server does: 10% of the rounded price; else no amount', () => {
    // Small-job options are whole euros, so a deposit may carry cents (the server's figure).
    expect(formatAmount(100000)).toBe('€1,000')
    expect(formatAmount(1050)).toBe('€10.50')
    expect(depositLine(null, 1050, 'Pat')?.required).toBe(
      'A 10% deposit of €10.50 is required to get a start date.',
    )
    expect(depositLine(null, 100000, 'Pat Sample Plumbing')).toEqual({
      required: 'A 10% deposit of €1,000 is required to get a start date.',
      arrange: 'Pat Sample Plumbing will be in touch to arrange it.',
    })
    expect(depositLine(null, null, 'Pat')?.required).toBe(
      'A 10% deposit is required to get a start date.',
    )
    expect(choseLine('Upgraded', '2026-12-08T14:20:00Z')).toBe(
      'You chose Upgraded on 8 Dec at 14:20.',
    )
  })

  it('offers options only when all three known keys read; anything else is the range', () => {
    const view = {
      presentation: 'options',
      options: options.items.map((i) => ({
        key: i.key,
        name: i.name,
        summary: i.summary,
        points: i.points,
        priceCents: i.priceCents,
        newer: 'field',
      })),
    }
    expect(offeredOptions(view)?.map((o) => o.name)).toEqual(['Standard', 'Upgraded', 'Premium'])
    expect(offeredOptions({ ...view, presentation: 'tiers' })).toBeNull()
    expect(offeredOptions({ ...view, presentation: undefined })).toBeNull()
    expect(
      offeredOptions({
        ...view,
        options: [...view.options.slice(0, 2), { ...view.options[2], key: 'luxury' }],
      }),
    ).toBeNull()
    expect(offeredOptions({ ...view, options: view.options.slice(0, 2) })).toBeNull()
  })
})

describe('three options, the tradesman after a choice', () => {
  const summary = {
    estimate_id: 'e',
    quote_number: 'Q-0001',
    version_number: 1,
    price_cents: 1000000,
    tax_label: 'VAT included',
    valid_until: '2027-01-07',
    sent_at: '2026-12-08T14:20:00Z',
    viewed_at: null,
    state: 'accepted',
    response_id: 'r',
    answer: 'accepted',
    message: null,
    answered_at: '2026-12-08T14:20:00Z',
    seen_at: '2026-12-08T14:20:00Z',
    origin: 'customer_choice',
    option_key: 'middle',
    option_name: 'Upgraded',
    deposit_cents: 100000,
  } as QuoteSummaryRow

  it('reads the round 15 summary fields without trusting their shape', () => {
    expect(summaryChoice(summary)).toEqual({
      automatic: true,
      optionName: 'Upgraded',
      optionKey: 'middle',
      depositCents: 100000,
      depositRule: null,
    })
    expect(
      summaryChoice({ ...summary, origin: 'trader', option_name: null } as QuoteSummaryRow),
    ).toMatchObject({ automatic: false, optionName: null })
    // An older server: no fields at all.
    const {
      origin: _o,
      option_name: _n,
      deposit_cents: _d,
      ...older
    } = summary as Record<string, unknown>
    expect(summaryChoice(older as QuoteSummaryRow)).toMatchObject({
      automatic: false,
      depositCents: null,
    })
  })

  it('words the chip, the box, the card and the next step', () => {
    expect(choiceChipLabel('Upgraded')).toBe('Chose Upgraded')
    expect(choiceChipLabel(null)).toBe('Chose an option')
    expect(traderChoiceLine('Aoife Byrne', 'Upgraded', 1000000, 'Q-0001')).toBe(
      'Aoife chose Upgraded: €10,000. They have quote Q-0001 on their link.',
    )
    expect(choiceNextLine(null, 100000)).toBe(
      'Next: ring to take the 10% deposit (€1,000) and agree a start date.',
    )
    expect(choiceCardLine('Aoife Byrne', 'Upgraded', 'Bathroom refit', 1000000)).toBe(
      'Aoife Byrne chose Upgraded for Bathroom refit: €10,000',
    )
    expect(updateAfterChoiceAsk('Aoife Byrne', 'Upgraded', 1000000)).toBe(
      'Aoife chose Upgraded at €10,000. An updated quote replaces it, and Aoife is asked to accept the new price.',
    )
    expect(updateAfterChoiceAsk(null, 'Upgraded', 1000000)).toBe(
      'Your customer chose Upgraded at €10,000. An updated quote replaces it, and they are asked to accept the new price.',
    )
  })

  it('one chip per job: the automatic quote reads as the choice; a withdrawn one does not', () => {
    expect(jobChip('accepted', null, false, 'Chose Upgraded')).toEqual({
      label: 'Chose Upgraded',
      tone: 'filled',
    })
    expect(jobChip('withdrawn', 'Chose Upgraded', true, 'Chose Upgraded')).toEqual({
      label: 'Chose Upgraded',
      tone: 'filled',
    })
    expect(jobChip('sent', 'Chose Upgraded', true, null)).toEqual({
      label: 'Quote sent',
      tone: 'muted',
    })
  })
})

describe('round 15d', () => {
  it('finds a first point all three options share, on the words as sent', () => {
    const electrician = defaultOptionWords('electrician')
    expect(sharedFirstPoint(electrician)).toBe(
      'Wired, tested and certified the same way at every level',
    )
    expect(sharedFirstPoint(defaultOptionWords('bathroom_fitter'))).toBeNull()
    // An edited first point on one option: no longer shared.
    expect(
      sharedFirstPoint([
        electrician[0]!,
        { ...electrician[1]!, points: ['Something else', ...electrician[1]!.points.slice(1)] },
        electrician[2]!,
      ]),
    ).toBeNull()
    expect(sharedFirstPoint([{ points: [] }, { points: [] }, { points: [] }])).toBeNull()
  })

  it('keeps the words one line: typed or pasted line breaks become spaces', () => {
    expect(oneLine('Safe, tested wiring\nwith good\r\n  fittings')).toBe(
      'Safe, tested wiring with good fittings',
    )
  })
})

describe('round 15c: small jobs, the real step', () => {
  it('rounds a €100 job to the euro and labels each step as it is', () => {
    const small = buildEstimateOptions(10000, defaultOptionWords('painter'), 'painter')
    expect(small.items.map((i) => [optionStep(i), i.priceCents])).toEqual([
      ['your price', 10000],
      ['+5%, €5 more', 10500],
      ['+10%, €10 more', 11000],
    ])
    expect(fittingsPrompt(small.items)).toMatch(/^Is €5 enough for the better fittings\?/)
  })

  it('an option stored before round 15c (no actualPct) shows its rule figure', () => {
    expect(optionStep({ upliftPct: 5, stepCents: 50000 })).toBe('+5%, €500 more')
  })
})
