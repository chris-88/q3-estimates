// The customer's range is rounded so it never shows cents (owner's decision, 2026-12-02; vault
// decision 2026-11-30-q3-estimates-build-set-up v0.5.0): each end to the nearest €10 while that
// end is under €2,000, to the nearest €50 from €2,000 up, halves rounding up. This is the one
// place the rule lives: calculatePrice applies it, so every preview, the publish check, the
// stored version, the customer page and the bridge all carry the same figures.

/** Recorded in every quote (and so in each published version's `quote`), so the rule can change. */
export const ROUNDING_VERSION = 'nearest-10-under-2000-else-50-v1' as const
export type RoundingVersion = typeof ROUNDING_VERSION

const TEN_EUROS = 1_000n
const FIFTY_EUROS = 5_000n
const STEP_CHANGE = 200_000n

/** The step a figure rounds to: €10 under €2,000, €50 from €2,000. */
export function roundingStep(cents: bigint): bigint {
  return cents < STEP_CHANGE ? TEN_EUROS : FIFTY_EUROS
}

/** One end in whole cents to its step, half up (BigInt, as the rest of the engine). */
export function roundEnd(cents: bigint): bigint {
  const step = cents < STEP_CHANGE ? TEN_EUROS : FIFTY_EUROS
  return ((2n * cents + step) / (2n * step)) * step
}

/**
 * The customer's range from the exact ends (whole cents, non-negative). The low end never rounds
 * to €0 unless the price itself is 0: it keeps at least €10. The two ends may meet (a 0% range,
 * or a narrow one); the high end is never below the low end.
 */
export function roundRangeCents(
  lowerCents: number,
  upperCents: number,
  centralCents: number,
): { lowerCents: number; upperCents: number } {
  if (centralCents <= 0) return { lowerCents: 0, upperCents: 0 }
  let lower = roundEnd(BigInt(lowerCents))
  let upper = roundEnd(BigInt(upperCents))
  if (lower < TEN_EUROS) lower = TEN_EUROS
  if (upper < lower) upper = lower
  return { lowerCents: Number(lower), upperCents: Number(upper) }
}
