import { describe, expect, it } from 'vitest'
import { formatEuro, formatEuroRange, formatMicros, taxLabel, TAX_MODES } from './index.ts'

describe('taxLabel', () => {
  it('labels each treatment without arithmetic', () => {
    expect(taxLabel('none')).toEqual({ ok: true, label: 'No VAT' })
    expect(taxLabel('included')).toEqual({ ok: true, label: 'VAT included' })
    expect(taxLabel('plus', 23)).toEqual({ ok: true, label: 'plus VAT at 23%' })
    expect(taxLabel('plus', 13.5)).toEqual({ ok: true, label: 'plus VAT at 13.5%' })
    expect(taxLabel('plus', 9.25)).toEqual({ ok: true, label: 'plus VAT at 9.25%' })
    expect(taxLabel('plus', 0.05)).toEqual({ ok: true, label: 'plus VAT at 0.05%' })
  })

  it('unset blocks, and so does a mode this release does not know', () => {
    expect(taxLabel('unset')).toEqual({ ok: false, error: 'tax_unset' })
    expect(taxLabel(null)).toEqual({ ok: false, error: 'tax_unset' })
    expect(taxLabel(undefined)).toEqual({ ok: false, error: 'tax_unset' })
    expect(taxLabel('reverse_charge')).toEqual({ ok: false, error: 'tax_unset' })
  })

  it('plus VAT needs a rate the trader typed, never a guessed one', () => {
    for (const bad of [undefined, null, 0, -5, 101, NaN, Infinity, 23.456]) {
      expect(taxLabel('plus', bad)).toEqual({ ok: false, error: 'tax_rate_invalid' })
    }
  })

  it('lists the modes', () => {
    expect(TAX_MODES).toEqual(['unset', 'none', 'included', 'plus'])
  })
})

describe('formatEuro', () => {
  it('formats cents with grouping and two places', () => {
    expect(formatEuro(371_250)).toBe('€3,712.50')
    expect(formatEuro(0)).toBe('€0.00')
    expect(formatEuro(5)).toBe('€0.05')
    expect(formatEuro(100_000_000_000)).toBe('€1,000,000,000.00')
    expect(formatEuro(-1_050)).toBe('-€10.50')
  })

  it('does not print a broken amount', () => {
    expect(formatEuro(NaN)).toBe('€—')
    expect(formatEuro(1.5)).toBe('€—')
  })

  it('formats micro-euro to the cent, half-up', () => {
    expect(formatMicros(20_000_000)).toBe('€20.00')
    expect(formatMicros(44_600)).toBe('€0.04')
    expect(formatMicros(45_000)).toBe('€0.05')
    expect(formatMicros(4_999)).toBe('€0.00')
    expect(formatMicros(-15_000)).toBe('-€0.02')
    expect(formatMicros(0.5)).toBe('€—')
  })

  it('formats a range, or one amount at 0%', () => {
    expect(formatEuroRange(334_125, 408_375)).toBe('€3,341.25 – €4,083.75')
    expect(formatEuroRange(400_000, 400_000)).toBe('€4,000')
    expect(formatEuroRange(305_000, 375_000)).toBe('€3,050 – €3,750')
    expect(formatEuroRange(334_125, 410_000)).toBe('€3,341.25 – €4,100.00')
  })
})
