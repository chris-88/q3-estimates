// The customer-facing tax line the trader picks. Since 2026-12-08 "VAT included" also adds VAT to
// a worked-out price (vat.ts; vault decision 2026-11-30-q3-estimates-build-set-up v0.6.0); this
// file only words the line. "plus VAT at X%" is a label on a before-VAT price, its rate typed by
// the trader, never guessed. `unset` blocks publishing.
import { toHundredths } from './fixed.ts'

export const TAX_MODES = ['unset', 'none', 'included', 'plus'] as const
export type TaxMode = (typeof TAX_MODES)[number]

export type TaxLabelResult =
  { ok: true; label: string } | { ok: false; error: 'tax_unset' | 'tax_rate_invalid' }

/** "23", "13.5", "9": the rate as the trader would write it. */
function formatRate(hundredths: number): string {
  const whole = Math.floor(hundredths / 100)
  const rest = hundredths % 100
  if (rest === 0) return String(whole)
  return `${whole}.${String(rest).padStart(2, '0').replace(/0$/, '')}`
}

/**
 * The customer-facing tax line. A mode this release does not know (written by a newer one) is
 * treated as unset, so it blocks publishing rather than showing something wrong.
 */
export function taxLabel(mode: string | null | undefined, ratePct?: number | null): TaxLabelResult {
  switch (mode) {
    case 'none':
      return { ok: true, label: 'No VAT' }
    case 'included':
      return { ok: true, label: 'VAT included' }
    case 'plus': {
      if (typeof ratePct !== 'number' || !Number.isFinite(ratePct) || ratePct <= 0 || ratePct > 100)
        return { ok: false, error: 'tax_rate_invalid' }
      const hundredths = toHundredths(ratePct)
      if (hundredths === null) return { ok: false, error: 'tax_rate_invalid' }
      return { ok: true, label: `plus VAT at ${formatRate(hundredths)}%` }
    }
    default:
      return { ok: false, error: 'tax_unset' }
  }
}
