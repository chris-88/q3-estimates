// Display of integer cents as euro, without Intl, so the app and the functions print the same
// string on every platform: 371250 -> "€3,712.50".

export function formatEuro(cents: number): string {
  if (!Number.isSafeInteger(cents)) return '€—'
  const sign = cents < 0 ? '-' : ''
  const abs = Math.abs(cents)
  const euros = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${sign}€${euros}.${String(abs % 100).padStart(2, '0')}`
}

/**
 * Micro-euro (the ledger's unit, 1 EUR = 1,000,000) as euro, rounded half-up to the cent for
 * display only: 44_600 -> "€0.04", 45_000 -> "€0.05".
 */
export function formatMicros(micros: number): string {
  if (!Number.isSafeInteger(micros)) return '€—'
  const sign = micros < 0 ? -1 : 1
  return formatEuro(sign * Math.floor((Math.abs(micros) + 5_000) / 10_000))
}

/** "€3,341.25 – €4,083.75", or one amount when the range is 0%. */
export function formatEuroRange(lowerCents: number, upperCents: number): string {
  return lowerCents === upperCents
    ? formatEuro(lowerCents)
    : `${formatEuro(lowerCents)} – ${formatEuro(upperCents)}`
}
