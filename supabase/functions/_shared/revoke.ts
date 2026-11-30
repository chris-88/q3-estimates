// POST /revoke: the owner withdraws every live link of an estimate, immediately.
import { RevokeRequestSchema } from '../_lib/estimate/index.ts'
import { fail, ok, type HandlerResult } from './http.ts'
import type { Db } from './types.ts'

export async function handleRevoke(
  owner: string,
  body: unknown,
  db: Db,
  afterRevoke?: (estimateId: string) => void,
): Promise<HandlerResult> {
  const parsed = RevokeRequestSchema.safeParse(body)
  if (!parsed.success) return fail('bad_request', 400)
  const count = await db.revoke(owner, parsed.data.estimateId)
  if (count === null) return fail('not_found', 404)
  if (count > 0) afterRevoke?.(parsed.data.estimateId)
  return ok({ status: 'revoked', revokedLinks: count })
}
