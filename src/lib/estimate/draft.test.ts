import { describe, expect, it } from 'vitest'
import {
  activePriceInput,
  canPublish,
  asHouseEstimate,
  effectiveTax,
  houseIdentity,
  priceTax,
  emptyDetailed,
  emptyScope,
  isValidPhone,
  readScope,
  ScopeDraftSchema,
  switchMode,
  whatsAppNumber,
  type BusinessIdentity,
  type EstimateForPublish,
  type ScopeItem,
} from './index.ts'

const item = (text: string, confirmed = true): ScopeItem => ({
  id: text,
  text,
  confirmed,
  source: 'trader',
})

const business: BusinessIdentity = {
  name: 'Doyle Plumbing',
  email: 'office@example.com',
  phone: null,
  taxMode: 'none',
  taxRatePct: null,
}

function ready(): EstimateForPublish {
  return {
    scope: {
      ...emptyScope(),
      title: 'Bathroom renovation',
      inclusions: [item('Strip out to plaster')],
      exclusions: [item('Supply of tiles')],
    },
    pricing: {
      mode: 'detailed',
      detailed: {
        materialsCents: 120_000,
        labour: { kind: 'days', days: 5, dailyRateCents: 30_000 },
        companyCostPct: 10,
        profitPct: 20,
      },
      single: { centralCents: 400_000 },
      rangePct: 10,
    },
    delivery: { channel: 'whatsapp', customerEmail: null, customerPhone: '087 123 4567' },
    taxMode: null,
    taxRatePct: null,
  }
}

const codes = (e: EstimateForPublish, b: BusinessIdentity = business) => {
  const result = canPublish(e, b)
  return result.ok ? [] : result.missing.map((m) => m.code)
}

describe('canPublish', () => {
  it('passes a complete estimate and returns the server-side quote and tax label', () => {
    const result = canPublish(ready(), business)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.quote.centralCents).toBe(371_250)
    expect(result.quote.lowerCents).toBe(335_000)
    expect(result.taxLabel).toBe('No VAT')
  })

  it('adds VAT for VAT included (13.5% unless a rate is set) and labels it', () => {
    const result = canPublish({ ...ready(), taxMode: 'included' }, business)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    // 3,712.50 + 501.19 = 4,213.69; ± 10% -> €3,800 – €4,650
    expect(result.quote.beforeVatCents).toBe(371_250)
    expect(result.quote.vatCents).toBe(50_119)
    expect(result.quote.centralCents).toBe(421_369)
    expect([result.quote.lowerCents, result.quote.upperCents]).toEqual([380_000, 465_000])
    expect(result.taxLabel).toBe('VAT included')
  })

  it("takes VAT included from the business and the estimate's own rate before the business's", () => {
    const vatBusiness = { ...business, taxMode: 'included', taxRatePct: 23 }
    expect(priceTax(ready(), vatBusiness)).toEqual({ mode: 'included', ratePct: 23 })
    expect(priceTax({ taxMode: null, taxRatePct: 13.5 }, vatBusiness)).toEqual({
      mode: 'included',
      ratePct: 13.5,
    })
    expect(priceTax({ taxMode: 'included', taxRatePct: null }, business)).toEqual({
      mode: 'included',
      ratePct: null,
    })
    expect(priceTax({ taxMode: 'none', taxRatePct: null }, vatBusiness).mode).toBe('none')
    // A business's "plus VAT at 23%" rate is never added to an estimate set to VAT included.
    const plusBusiness = { ...business, taxMode: 'plus', taxRatePct: 23 }
    expect(priceTax({ taxMode: 'included', taxRatePct: null }, plusBusiness)).toEqual({
      mode: 'included',
      ratePct: null,
    })
  })

  it('prices a house estimate with VAT included at 13.5%, whatever the estimate says', () => {
    const house = houseIdentity({ name: 'Q3 Interiors', phone: null, email: 'hello@example.com' })
    const result = canPublish(asHouseEstimate({ ...ready(), taxMode: 'none' }), house)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.quote.vatRatePct).toBe(13.5)
    expect(result.quote.centralCents).toBe(421_369)
    expect(result.taxLabel).toBe('VAT included')
  })

  it('lists everything missing from an empty draft', () => {
    const empty: EstimateForPublish = {
      scope: emptyScope(),
      pricing: {
        mode: 'detailed',
        detailed: emptyDetailed(),
        single: { centralCents: null },
        rangePct: null,
      },
      delivery: { channel: null, customerEmail: null, customerPhone: null },
      taxMode: null,
      taxRatePct: null,
    }
    expect(
      codes(empty, { name: ' ', email: null, phone: null, taxMode: 'unset', taxRatePct: null }),
    ).toEqual([
      'business_name',
      'business_contact',
      'title',
      'inclusion',
      'exclusions',
      'price',
      'tax',
      'channel',
    ])
  })

  it('needs at least one confirmed inclusion', () => {
    const e = ready()
    e.scope.inclusions = [item('Strip out', false)]
    expect(codes(e)).toEqual(['inclusion', 'unconfirmed_items'])
  })

  it('accepts an explicit "none specified" instead of exclusions', () => {
    const e = ready()
    e.scope.exclusions = []
    expect(codes(e)).toEqual(['exclusions'])
    e.scope.exclusionsNoneSpecified = true
    expect(codes(e)).toEqual([])
  })

  it('blocks while an AI suggestion is still unchecked in any list', () => {
    const e = ready()
    e.scope.assumptions = [{ ...item('Walls are sound', false), source: 'ai' }]
    expect(codes(e)).toEqual(['unconfirmed_items'])
  })

  it('reports invalid price inputs with their errors', () => {
    const e = ready()
    e.pricing.detailed = { ...e.pricing.detailed, profitPct: 100 }
    const result = canPublish(e, business)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.missing).toEqual([
      { code: 'price', priceErrors: [{ field: 'profitPct', code: 'profit_too_high' }] },
    ])
  })

  it('rejects a zero price', () => {
    const e = ready()
    e.pricing = { ...e.pricing, mode: 'single', single: { centralCents: 0 } }
    expect(codes(e)).toEqual(['price_zero'])
  })

  it('never requires a detailed breakdown in single-price mode', () => {
    const e = ready()
    e.pricing = { ...e.pricing, mode: 'single', detailed: emptyDetailed() }
    const result = canPublish(e, business)
    expect(result.ok && result.quote.breakdown).toBeNull()
    expect(result.ok && result.quote.upperCents).toBe(440_000)
  })

  it('uses the estimate tax choice over the business default', () => {
    const e = ready()
    e.taxMode = 'plus'
    e.taxRatePct = 13.5
    const result = canPublish(e, business)
    expect(result.ok && result.taxLabel).toBe('plus VAT at 13.5%')
    expect(effectiveTax({ ...e, taxMode: 'unset' }, business)).toEqual({
      mode: 'none',
      ratePct: null,
    })
    expect(codes({ ...e, taxMode: null }, { ...business, taxMode: 'unset' })).toEqual(['tax'])
  })

  it('needs a valid destination for the chosen channel', () => {
    const e = ready()
    e.delivery = { channel: 'whatsapp', customerEmail: 'a@example.com', customerPhone: '12' }
    expect(codes(e)).toEqual(['destination'])
    e.delivery = { channel: 'email', customerEmail: 'not-an-email', customerPhone: null }
    expect(codes(e)).toEqual(['destination'])
    e.delivery = { channel: 'email', customerEmail: 'customer@example.com', customerPhone: null }
    expect(codes(e)).toEqual([])
    e.delivery = { channel: 'share', customerEmail: null, customerPhone: null }
    expect(codes(e)).toEqual([])
    e.delivery = { channel: 'carrier_pigeon', customerEmail: null, customerPhone: null }
    expect(codes(e)).toEqual(['channel'])
  })

  it('accepts a phone as the business contact', () => {
    expect(codes(ready(), { ...business, email: null, phone: '01 234 5678' })).toEqual([])
  })
})

describe('pricing modes', () => {
  it('switching mode keeps both sets of inputs', () => {
    const p = ready().pricing
    const single = switchMode(p, 'single')
    expect(single.detailed).toBe(p.detailed)
    expect(single.single).toBe(p.single)
    expect(activePriceInput(single)).toEqual({
      mode: 'single',
      single: { centralCents: 400_000 },
      rangePct: 10,
    })
    const back = switchMode(single, 'detailed')
    expect(back).toEqual(p)
    expect(activePriceInput(back).mode).toBe('detailed')
  })
})

describe('phones', () => {
  it('validates loosely written numbers', () => {
    expect(isValidPhone('087 123 4567')).toBe(true)
    expect(isValidPhone('+353 (87) 123-4567')).toBe(true)
    expect(isValidPhone('123')).toBe(false)
    expect(isValidPhone('call me')).toBe(false)
    expect(isValidPhone(null)).toBe(false)
  })

  it('makes a wa.me number in international form', () => {
    expect(whatsAppNumber('087 123 4567')).toBe('353871234567')
    expect(whatsAppNumber('+44 7700 900123')).toBe('447700900123')
    expect(whatsAppNumber('00353 87 123 4567')).toBe('353871234567')
    expect(whatsAppNumber('353871234567')).toBe('353871234567')
    expect(whatsAppNumber('nope')).toBeNull()
  })
})

describe('reading a stored draft', () => {
  it('round-trips a valid draft', () => {
    const scope = ready().scope
    expect(readScope(ScopeDraftSchema.parse(scope))).toEqual(scope)
  })

  it('tolerates data from a newer release and junk', () => {
    expect(readScope(null)).toEqual(emptyScope())
    expect(readScope('x')).toEqual(emptyScope())
    const read = readScope({
      title: '  Kitchen  ',
      futureField: { a: 1 },
      inclusions: [
        { id: '1', text: 'Fit units', confirmed: true, source: 'voice-v2' },
        { id: '2', text: '', confirmed: true, source: 'ai' },
        'garbage',
      ],
      exclusions: 'not a list',
      exclusionsNoneSpecified: 'yes',
      reviewFlags: ['Check access', 4],
    })
    expect(read.title).toBe('Kitchen')
    expect(read.inclusions).toEqual([
      { id: '1', text: 'Fit units', confirmed: true, source: 'trader' },
    ])
    expect(read.exclusions).toEqual([])
    expect(read.exclusionsNoneSpecified).toBe(false)
    expect(read.reviewFlags).toEqual(['Check access'])
  })
})
