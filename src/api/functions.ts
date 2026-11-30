import type { z } from 'zod'
import { ErrorBodySchema } from '@/lib/estimate'
import { env } from '@/lib/env'
import { supabase } from '@/lib/supabase'

/**
 * A failed edge-function call. `code` is the function's `error` (docs/backend.md), `offline` when
 * the request never reached it, or `bad_response` when a 2xx body did not match the contract.
 */
export class FunctionError extends Error {
  readonly status: number
  readonly code: string
  readonly body: Record<string, unknown>
  constructor(status: number, code: string, body: Record<string, unknown> = {}) {
    super(`function error ${status} ${code}`)
    this.name = 'FunctionError'
    this.status = status
    this.code = code
    this.body = body
  }
}

async function readError(response: Response): Promise<FunctionError> {
  let body: unknown = null
  try {
    body = await response.json()
  } catch {
    // not JSON
  }
  const parsed = ErrorBodySchema.safeParse(body)
  return parsed.success
    ? new FunctionError(response.status, parsed.data.error, parsed.data)
    : new FunctionError(response.status, response.status === 429 ? 'rate_limited' : 'server_error')
}

function parse<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  const parsed = schema.safeParse(data)
  if (!parsed.success) throw new FunctionError(200, 'bad_response')
  return parsed.data
}

/** A trader function (signed in): the user's session goes with the call. */
export async function callTraderFunction<S extends z.ZodType>(
  name: string,
  body: Record<string, unknown>,
  schema: S,
): Promise<z.output<S>> {
  const { data, error } = await supabase.functions.invoke(name, { body })
  if (error) {
    const context: unknown = (error as { context?: unknown }).context
    if (context instanceof Response) throw await readError(context)
    throw new FunctionError(0, 'offline')
  }
  return parse(schema, data)
}

/**
 * A public function (the customer's page): the anon key only, never a trader's session, and the
 * token only in the body.
 */
export async function callPublicFunction<S extends z.ZodType>(
  name: string,
  body: unknown,
  schema: S,
): Promise<z.output<S>> {
  let response: Response
  try {
    response = await fetch(`${env.supabaseUrl}/functions/v1/${name}`, {
      method: 'POST',
      headers: {
        apikey: env.supabaseAnonKey,
        authorization: `Bearer ${env.supabaseAnonKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      cache: 'no-store',
    })
  } catch {
    throw new FunctionError(0, 'offline')
  }
  if (!response.ok) throw await readError(response)
  return parse(schema, await response.json())
}
