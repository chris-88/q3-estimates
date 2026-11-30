import { z } from 'zod'

/*
 * Reading data that a newer release may already have written. Migrations are applied before a
 * deploy, so an open page meets new data for a while: new enum values, extra columns. A read path
 * tolerates what it does not know and degrades to a plain rendering, never to a failed screen.
 *
 * - `openEnum`: the known values for typing and labels, but any string is accepted.
 * - `parseOne`: a single object; a mismatch throws `DataShapeError` (paths only, never values).
 */

/** A string that is one of `values` as far as types go, or something newer. */
export type Open<T extends string> = T | (string & Record<never, never>)

export function openEnum<const T extends readonly [string, ...string[]]>(_values: T) {
  return z.string() as unknown as z.ZodType<Open<T[number]>, string>
}

export function isKnown<const T extends readonly string[]>(
  values: T,
  value: string | null | undefined,
): value is T[number] {
  return typeof value === 'string' && (values as readonly string[]).includes(value)
}

/** A response this build could not read. `paths` name the fields, never their values. */
export class DataShapeError extends Error {
  readonly where: string
  readonly paths: string[]
  constructor(where: string, paths: string[]) {
    super(`Could not read ${where}`)
    this.name = 'DataShapeError'
    this.where = where
    this.paths = paths
  }
}

export function parseOne<S extends z.ZodType>(
  schema: S,
  data: unknown,
  where: string,
): z.output<S> {
  const parsed = schema.safeParse(data)
  if (parsed.success) return parsed.data
  const paths = [...new Set(parsed.error.issues.map((i) => i.path.join('.') || '(root)'))]
  console.warn(`Q3: could not read ${where}`, { paths: paths.slice(0, 10) })
  throw new DataShapeError(where, paths)
}
