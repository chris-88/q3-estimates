// Exact arithmetic for the pricing engine. Every amount is kept as a fraction of BigInts, so no
// intermediate value is ever rounded; only `roundHalfUp` turns a fraction into whole cents, once,
// at the boundary. Pure: no I/O, no platform APIs, shared with the Deno functions.

/** A non-negative exact fraction n / d (d > 0). */
export type Fraction = { readonly n: bigint; readonly d: bigint }

export const fraction = (n: bigint, d: bigint = 1n): Fraction => ({ n, d })

export const add = (a: Fraction, b: Fraction): Fraction => ({
  n: a.n * b.d + b.n * a.d,
  d: a.d * b.d,
})

export const sub = (a: Fraction, b: Fraction): Fraction => ({
  n: a.n * b.d - b.n * a.d,
  d: a.d * b.d,
})

export const mul = (a: Fraction, b: Fraction): Fraction => ({ n: a.n * b.n, d: a.d * b.d })

/** a / b; the caller guarantees b is not zero. */
export const div = (a: Fraction, b: Fraction): Fraction => ({ n: a.n * b.d, d: a.d * b.n })

/**
 * Whole cents, rounded half-up (0.5 goes up). Defined for non-negative fractions only, which is
 * all the engine produces: every input is validated as non-negative first.
 */
export function roundHalfUp(value: Fraction): number {
  return Number((2n * value.n + value.d) / (2n * value.d))
}

/** Is the exact fraction greater than a whole number of cents? */
export const exceeds = (value: Fraction, limit: number): boolean =>
  value.n > BigInt(limit) * value.d

/**
 * A decimal with at most two places as hundredths (12.5 -> 1250), or null when it has more
 * precision than that. Tolerates binary noise such as 0.1 + 0.2.
 */
export function toHundredths(value: number): number | null {
  const scaled = Math.round(value * 100)
  return Math.abs(scaled - value * 100) < 1e-6 ? scaled : null
}
