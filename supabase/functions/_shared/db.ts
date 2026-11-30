// Postgres access for the functions (Deno only). Connects with SUPABASE_DB_URL, which the stack
// gives the functions container, as postgres: RLS does not apply here, so every read filters by
// the owner the function verified, and every write goes through a private.* function that checks
// the owner again (supabase/migrations/20261130140100_estimate_functions.sql).
import postgres from 'postgres'
import type { ClaimOutcome, Db, PublishOutcome, ResolvedLink } from './types.ts'

let shared: ReturnType<typeof postgres> | null = null

function sql() {
  if (!shared) {
    const url = Deno.env.get('SUPABASE_DB_URL')
    if (!url) throw new Error('SUPABASE_DB_URL is not set')
    shared = postgres(url, { prepare: false, max: 3, idle_timeout: 20, connect_timeout: 10 })
  }
  return shared
}

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v))
const iso = (v: unknown) => new Date(v as string).toISOString()

function link(row: Record<string, unknown> | undefined): ResolvedLink | null {
  const value = row?.link as { snapshot?: unknown; logo_path?: string | null } | null | undefined
  return value ? { snapshot: value.snapshot, logoPath: value.logo_path ?? null } : null
}

export function createDb(): Db {
  const q = sql()
  return {
    async getEstimate(owner, id) {
      const [r] = await q`
        select id, state, customer_email, customer_phone, draft, price_mode, detailed_inputs,
               single_inputs, range_pct, tax_mode, tax_rate_pct
        from public.estimates where id = ${id} and owner_id = ${owner}`
      if (!r) return null
      return {
        id: r.id,
        state: r.state,
        customerEmail: r.customer_email,
        customerPhone: r.customer_phone,
        draft: r.draft,
        priceMode: r.price_mode,
        detailedInputs: r.detailed_inputs,
        singleInputs: r.single_inputs,
        rangePct: num(r.range_pct),
        taxMode: r.tax_mode,
        taxRatePct: num(r.tax_rate_pct),
      }
    },
    async getBusiness(owner) {
      const [r] = await q`
        select name, logo_path, initials, phone, email, tax_mode, tax_rate_pct
        from public.businesses where owner_id = ${owner}`
      if (!r) return null
      return {
        name: r.name,
        logoPath: r.logo_path,
        initials: r.initials,
        phone: r.phone,
        email: r.email,
        taxMode: r.tax_mode,
        taxRatePct: num(r.tax_rate_pct),
      }
    },
    async claimAi(owner, estimateId, operationId, kind, audioPath) {
      const [r] = await q`
        select private.claim_ai_operation(${owner}, ${estimateId}, ${operationId}, ${kind},
          ${audioPath}) as c`
      const c = r?.c as { outcome: string; result?: unknown; free_drafts_remaining?: number }
      if (c.outcome === 'claimed')
        return { outcome: 'claimed', freeDraftsRemaining: c.free_drafts_remaining ?? 0 }
      if (c.outcome === 'replay') return { outcome: 'replay', result: c.result }
      return { outcome: c.outcome } as ClaimOutcome
    },
    async completeAi(operationId, usage, result) {
      await q`select private.complete_ai_operation(${operationId}, ${q.json(usage)},
        ${q.json(result as postgres.JSONValue)})`
    },
    async failAi(operationId, errorCode, usage) {
      await q`select private.fail_ai_operation(${operationId}, ${errorCode}, ${q.json(usage)})`
    },
    async freeDraftsRemaining(owner) {
      const [r] = await q`
        select greatest(coalesce(a.free_draft_limit, 3) - (
          select count(distinct coalesce(u.estimate_id::text, u.id::text))
          from public.ai_usage u
          where u.owner_id = ${owner} and u.status in ('pending', 'succeeded')
        ), 0)::integer as n
        from (select ${owner}::uuid as owner_id) o
        left join public.usage_accounts a on a.owner_id = o.owner_id`
      return Number(r?.n ?? 0)
    },
    async audioDue(limit) {
      const rows = await q`select path from private.audio_due_for_deletion(${limit})`
      return rows.map((r) => r.path as string)
    },
    async markAudioDeleted(paths) {
      await q`select private.mark_audio_deleted(${paths}::text[])`
    },
    async publish(a) {
      const [r] = await q`
        select private.publish_estimate(
          ${a.owner}, ${a.estimateId}, ${a.publishKey}, ${a.tokenHash}, ${a.formulaVersion},
          ${q.json(a.priceInput as postgres.JSONValue)}, ${q.json(a.quote as postgres.JSONValue)},
          ${a.lowerCents}, ${a.centralCents}, ${a.upperCents},
          ${q.json(a.snapshot as postgres.JSONValue)}, ${a.logoPath}, ${a.channel}) as p`
      const p = r?.p as {
        outcome: string
        version_id?: string
        version_number?: number
        expires_at?: string
      }
      if (p.outcome !== 'published') return { outcome: 'not_found' }
      return {
        outcome: 'published',
        versionId: p.version_id as string,
        versionNumber: Number(p.version_number),
        expiresAt: iso(p.expires_at),
      } satisfies PublishOutcome
    },
    async revoke(owner, estimateId) {
      const [r] = await q`select private.revoke_estimate(${owner}, ${estimateId}) as n`
      return r?.n === null || r?.n === undefined ? null : Number(r.n)
    },
    async resolveLink(tokenHash) {
      const [r] = await q`select private.resolve_link(${tokenHash}) as link`
      return link(r)
    },
    async recordView(tokenHash) {
      const [r] = await q`select private.record_view(${tokenHash}) as link`
      return link(r)
    },
    async cronSecret() {
      const [r] = await q`select private.cron_secret() as s`
      return (r?.s as string | null) ?? null
    },
    async rateLimitTake(bucket, addrHash, limit) {
      const [r] = await q`select private.rate_limit_take(${bucket}, ${addrHash}, ${limit}) as ok`
      return r?.ok === true
    },
  }
}
