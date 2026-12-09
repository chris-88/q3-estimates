import { describe, expect, it } from 'vitest'
import { TRADES } from '../profile/index.ts'
import {
  buildEstimateOptions,
  DepositRuleSchema,
  depositRuleRead,
  readDepositRule,
  defaultOptionWords,
  EstimateOptionsSchema,
  OPTION_COPY_TRADES,
  OPTION_COPY_VERSION,
  OPTION_NAME_MAX,
  OPTION_POINT_MAX,
  OPTION_POINTS_MAX,
  OPTION_SUMMARY_MAX,
  OptionWordsSchema,
  optionCopyTrade,
  PublicChooseRequestSchema,
  PublicViewResponseSchema,
  PublishWithOptionsRequestSchema,
} from './index.ts'

describe('the option copy', () => {
  it('is the reviewer file, with an entry for every trade and general', () => {
    expect(OPTION_COPY_VERSION).toBe('options-copy-v1')
    for (const t of TRADES) expect(OPTION_COPY_TRADES).toContain(t.key)
    expect(OPTION_COPY_TRADES).toContain('general')
  })

  it('every entry fits the caps the publish enforces', () => {
    for (const trade of OPTION_COPY_TRADES) {
      for (const w of defaultOptionWords(trade)) {
        expect(OptionWordsSchema.safeParse(w).success, `${trade}/${w.key}`).toBe(true)
        expect(w.name.length).toBeLessThanOrEqual(OPTION_NAME_MAX)
        expect(w.summary.length).toBeLessThanOrEqual(OPTION_SUMMARY_MAX)
        expect(w.points.length).toBeGreaterThanOrEqual(1)
        expect(w.points.length).toBeLessThanOrEqual(OPTION_POINTS_MAX)
        for (const p of w.points) expect(p.length).toBeLessThanOrEqual(OPTION_POINT_MAX)
      }
    }
  })

  it('names Standard / Upgraded / Premium; unknown and missing trades read general', () => {
    expect(defaultOptionWords('tiler').map((w) => w.name)).toEqual([
      'Standard',
      'Upgraded',
      'Premium',
    ])
    expect(optionCopyTrade('astronaut')).toBe('general')
    expect(optionCopyTrade(null)).toBe('general')
    expect(defaultOptionWords('astronaut')).toEqual(defaultOptionWords('general'))
  })
})

describe('the options on an estimate', () => {
  it('prices, exact prices and the step over the basic, from the basic', () => {
    const o = buildEstimateOptions(421_369, defaultOptionWords('tiler'), 'tiler')
    expect(
      o.items.map((i) => [i.key, i.exactCents, i.priceCents, i.stepCents, i.upliftPct]),
    ).toEqual([
      ['basic', 421_369, 420_000, 0, 0],
      ['middle', 442_437, 440_000, 20_000, 5],
      ['top', 463_506, 465_000, 45_000, 10],
    ])
    expect(o.trade).toBe('tiler')
    expect(EstimateOptionsSchema.parse(o).items).toHaveLength(3)
  })

  it('words are cleaned to one line and capped; a publish needs all three keys', () => {
    const w = OptionWordsSchema.parse({
      key: 'top',
      name: ' Premium\r\n',
      summary: 'a\nb',
      points: [' x '],
    })
    expect([w.name, w.summary, w.points]).toEqual(['Premium', 'a b', ['x']])
    expect(
      OptionWordsSchema.safeParse({ key: 'top', name: '', summary: 's', points: ['x'] }).success,
    ).toBe(false)
    expect(
      OptionWordsSchema.safeParse({
        key: 'top',
        name: 'n',
        summary: 'x'.repeat(141),
        points: ['x'],
      }).success,
    ).toBe(false)
    const base = {
      estimateId: '6f1e2d3c-4b5a-4987-8a6b-5c4d3e2f1a0b',
      idempotencyKey: '6f1e2d3c-4b5a-4987-8a6b-5c4d3e2f1a0d',
      confirmedLowerCents: 1,
      confirmedUpperCents: 2,
      channel: 'share',
      presentation: 'options',
    }
    const words = defaultOptionWords('general')
    expect(PublishWithOptionsRequestSchema.safeParse({ ...base, options: { words } }).success).toBe(
      true,
    )
    expect(
      PublishWithOptionsRequestSchema.safeParse({
        ...base,
        options: { words: [words[0], words[0], words[2]] },
      }).success,
    ).toBe(false)
    expect(
      PublishWithOptionsRequestSchema.safeParse({ ...base, presentation: undefined }).success,
    ).toBe(true)
  })

  it('a choice is an option key or declined', () => {
    const token = 'A'.repeat(43)
    expect(PublicChooseRequestSchema.safeParse({ token, choice: 'middle' }).success).toBe(true)
    expect(
      PublicChooseRequestSchema.safeParse({ token, choice: 'declined', message: 'no' }).success,
    ).toBe(true)
    expect(PublicChooseRequestSchema.safeParse({ token, choice: 'wants_quote' }).success).toBe(
      false,
    )
  })

  it('the view carries options; an older reader ignores them', () => {
    const parsed = PublicViewResponseSchema.safeParse({ status: 'not_available' })
    expect(parsed.success).toBe(true)
  })

  it("round 16: the rule is stored with the options, with each option's deposit", () => {
    const words = defaultOptionWords('general')
    // A detailed job with €1,200 materials: 4,213.69 gives €4,200 / €4,400 / €4,650
    const m = buildEstimateOptions(421_369, words, 'general', {
      rule: { mode: 'materials' },
      materialsCents: 120_000,
    })
    expect(m.depositRule).toEqual({ mode: 'materials' })
    expect(m.items.map((i) => i.deposit)).toEqual([
      { pct: null, cents: 120_000 },
      { pct: null, cents: 120_000 },
      { pct: null, cents: 120_000 },
    ])
    const p = buildEstimateOptions(421_369, words, 'general', {
      rule: { mode: 'percent', pct: 25 },
    })
    expect(p.items.map((i) => i.deposit.cents)).toEqual([105_000, 110_000, 116_250])
    // Default 10%
    expect(buildEstimateOptions(421_369, words, 'general').items[0]!.deposit).toEqual({
      pct: 10,
      cents: 42_000,
    })
  })

  it('round 16: the publish takes 0 to 100 in steps of 5, or materials; reads default to 10%', () => {
    expect(DepositRuleSchema.safeParse({ mode: 'percent', pct: 25 }).success).toBe(true)
    expect(DepositRuleSchema.safeParse({ mode: 'percent', pct: 0 }).success).toBe(true)
    expect(DepositRuleSchema.safeParse({ mode: 'percent', pct: 12 }).success).toBe(false)
    expect(DepositRuleSchema.safeParse({ mode: 'percent', pct: 110 }).success).toBe(false)
    expect(DepositRuleSchema.safeParse({ mode: 'materials' }).success).toBe(true)
    expect(DepositRuleSchema.safeParse({ mode: 'labour' }).success).toBe(false)
    expect(readDepositRule(undefined)).toEqual({ mode: 'percent', pct: 10 })
    expect(readDepositRule({ mode: 'something-new' })).toEqual({ mode: 'percent', pct: 10 })
    expect(depositRuleRead({ mode: 'materials' })).toEqual({ mode: 'materials', pct: null })
    expect(depositRuleRead({ mode: 'percent', pct: 25 })).toEqual({ mode: 'percent', pct: 25 })
  })

  it('round 17: each option carries its plan from the job length; the publish takes half weeks', () => {
    const words = defaultOptionWords('general')
    const o = buildEstimateOptions(1_000_000, words, 'general', { jobWeeks: 6 })
    expect(o.jobWeeks).toBe(6)
    expect(o.items[0]!.plan.lines.map((l) => l.cents)).toEqual([100_000, 425_000, 475_000])
    expect(
      buildEstimateOptions(1_000_000, words, 'general').items[0]!.plan.lines.map((l) => l.key),
    ).toEqual(['deposit', 'balance'])
    const base = {
      estimateId: '6f1e2d3c-4b5a-4987-8a6b-5c4d3e2f1a0b',
      idempotencyKey: '6f1e2d3c-4b5a-4987-8a6b-5c4d3e2f1a0d',
      confirmedLowerCents: 1,
      confirmedUpperCents: 2,
      channel: 'share',
      presentation: 'options',
    }
    expect(PublishWithOptionsRequestSchema.safeParse({ ...base, jobWeeks: 6.5 }).success).toBe(true)
    expect(PublishWithOptionsRequestSchema.safeParse({ ...base, jobWeeks: 6.25 }).success).toBe(
      false,
    )
    expect(PublishWithOptionsRequestSchema.safeParse({ ...base, jobWeeks: 0 }).success).toBe(false)
    expect(PublishWithOptionsRequestSchema.safeParse({ ...base, jobWeeks: 105 }).success).toBe(
      false,
    )
    expect(PublishWithOptionsRequestSchema.safeParse({ ...base, jobWeeks: null }).success).toBe(
      true,
    )
  })
})
