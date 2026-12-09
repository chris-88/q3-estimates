// Postgres access for the functions (Deno only). Connects with SUPABASE_DB_URL, which the stack
// gives the functions container, as postgres: RLS does not apply here, so every read filters by
// the owner the function verified, and every write goes through a private.* function that checks
// the owner again (supabase/migrations/20261130140100_estimate_functions.sql).
import postgres from 'postgres'
import type {
  ClaimOutcome,
  Db,
  PublishOutcome,
  RespondOutcome,
  ResolvedLink,
  StoredResponse,
} from './types.ts'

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
  const value = row?.link as
    { snapshot?: unknown; logo_path?: string | null; link_id?: string } | null | undefined
  return value
    ? { snapshot: value.snapshot, logoPath: value.logo_path ?? null, linkId: value.link_id }
    : null
}

/** A respond_to_link / respond_to_quote answer in the functions' shape. */
function respondOutcome(v: Record<string, unknown> | null): RespondOutcome {
  const outcome = v?.outcome
  if (outcome === 'answered' || outcome === 'conflict') {
    const stored = {
      answer: String(v?.answer),
      message: (v?.message as string | null) ?? null,
      answeredAt: iso(v?.answered_at),
    }
    return outcome === 'conflict'
      ? { outcome, ...stored }
      : {
          outcome,
          created: v?.created === true,
          responseId: String(v?.response_id),
          estimateId: String(v?.estimate_id),
          ...stored,
        }
  }
  if (
    outcome === 'not_viewed' ||
    outcome === 'quote_sent' ||
    outcome === 'expired' ||
    outcome === 'options_estimate'
  )
    return { outcome }
  return { outcome: 'not_available' }
}

export function createDb(): Db {
  const q = sql()
  return {
    async getEstimate(owner, id) {
      const [r] = await q`
        select id, state, customer_email, customer_phone, draft, price_mode, detailed_inputs,
               single_inputs, range_pct, tax_mode, tax_rate_pct, enquiry_ref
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
        enquiryRef: r.enquiry_ref ?? null,
      }
    },
    async houseMember(owner) {
      const [r] = await q`select * from private.active_house(${owner})`
      if (!r) return null
      return {
        house: { name: r.house_name, phone: r.house_phone, email: r.house_email },
        isAdmin: r.is_admin === true,
        checkedAt: iso(r.checked_at),
        confirmedAt: iso(r.confirmed_at),
      }
    },
    async recordHouseCheck(owner, house, isAdmin = false) {
      await q`select private.record_house_check(${owner}, ${house !== null}, ${house?.name ?? null},
        ${house?.phone ?? null}, ${house?.email ?? null}, ${isAdmin})`
    },
    async touchHouseCheck(owner) {
      await q`select private.touch_house_check(${owner})`
    },
    async setNextStep(versionId, label, url) {
      await q`select private.set_next_step(${versionId}, ${label}, ${url})`
    },
    async respondToLink(tokenHash, answer, message) {
      const [r] = await q`select private.respond_to_link(${tokenHash}, ${answer}, ${message}) as r`
      return respondOutcome(r?.r as Record<string, unknown> | null)
    },
    async respondToQuote(linkId, answer, message) {
      const [r] = await q`select private.respond_to_quote(${linkId}, ${answer}, ${message}) as r`
      return respondOutcome(r?.r as Record<string, unknown> | null)
    },
    async estimateForQuote(owner, estimateId) {
      const [r] = await q`
        select e.current_version_id, v.snapshot, v.price_input, v.logo_path
        from public.estimates e
        left join public.estimate_versions v on v.id = e.current_version_id
        where e.id = ${estimateId} and e.owner_id = ${owner}`
      if (!r) return null
      return {
        currentVersionId: r.current_version_id ?? null,
        snapshot: r.snapshot ?? null,
        priceInput: r.price_input ?? null,
        logoPath: r.logo_path ?? null,
      }
    },
    async publishQuote(a) {
      const [r] = await q`select private.publish_quote(${a.owner}, ${a.estimateId},
        ${a.estimateVersionId}, ${a.publishKey}, ${a.tokenHash}, ${a.priceCents}, ${a.taxMode},
        ${a.taxLabel}, ${a.validUntil}, ${a.note}, ${q.json(a.snapshot as postgres.JSONValue)},
        ${a.logoPath}, ${a.channel}) as r`
      const v = r?.r as Record<string, unknown> | undefined
      if (v?.outcome === 'published')
        return {
          outcome: 'published',
          quoteNumber: Number(v.quote_number),
          versionNumber: Number(v.version_number),
          validUntil: String(v.valid_until),
        }
      const o = String(v?.outcome)
      if (o === 'not_sent' || o === 'house' || o === 'version_changed' || o === 'bad_valid_until')
        return { outcome: o }
      return { outcome: 'not_found' }
    },
    async resolveQuoteLink(tokenHash, viaEstimate) {
      const [r] = await q`select private.resolve_quote_link(${tokenHash}, ${viaEstimate}) as id`
      return (r?.id as string | null) ?? null
    },
    async readQuoteLink(linkId, countView) {
      const [r] = await q`select private.read_quote_link(${linkId}, ${countView}) as r`
      const v = r?.r as Record<string, unknown> | null
      if (!v) return null
      const resp = v.response as Record<string, unknown> | null
      return {
        state: v.state === 'live' || v.state === 'expired' ? v.state : 'dead',
        linkId: String(v.link_id),
        snapshot: v.snapshot,
        logoPath: (v.logo_path as string | null) ?? null,
        quoteNumber: Number(v.quote_number),
        versionNumber: Number(v.version_number),
        validUntil: String(v.valid_until),
        sentAt: iso(v.sent_at),
        origin: typeof v.origin === 'string' ? v.origin : 'trader',
        option:
          (v.option as { key: string; name: string; summary: string; points: string[] } | null) ??
          null,
        deposit:
          v.deposit_cents == null
            ? null
            : {
                pct: v.deposit_pct == null ? null : Number(v.deposit_pct),
                cents: Number(v.deposit_cents),
              },
        paymentPlan: v.payment_plan ?? null,
        depositMode:
          v.deposit_cents == null ? null : v.deposit_mode === 'materials' ? 'materials' : 'percent',
        depositTakenOn: typeof v.deposit_taken_on === 'string' ? v.deposit_taken_on : null,
        startDate: typeof v.start_date === 'string' ? v.start_date : null,
        response: resp
          ? {
              answer: String(resp.answer),
              message: (resp.message as string | null) ?? null,
              answeredAt: iso(resp.answered_at),
            }
          : null,
      }
    },
    async quoteForEstimateLink(linkId) {
      const [r] = await q`select private.quote_for_estimate_link(${linkId}) as r`
      const v = r?.r as Record<string, unknown> | null
      return v ? { quoteNumber: Number(v.quote_number), sentAt: iso(v.sent_at) } : null
    },
    async peekQuoteLink(tokenHash) {
      const [r] = await q`select private.peek_quote_link(${tokenHash}) as link`
      return link(r)
    },
    async claimQuoteResponseEmail(responseId) {
      const [r] = await q`select private.claim_quote_response_email(${responseId}) as r`
      const v = r?.r as Record<string, unknown> | null
      if (!v || typeof v.to !== 'string') return null
      return {
        to: v.to,
        businessName: String(v.business_name ?? ''),
        customerName: (v.customer_name as string | null) ?? null,
        jobTitle: (v.job_title as string | null) ?? null,
        estimateId: String(v.estimate_id),
        answer: String(v.answer),
        message: (v.message as string | null) ?? null,
        priceCents: Number(v.price_cents),
        taxLabel: String(v.tax_label ?? ''),
        quoteNumber: Number(v.quote_number),
      }
    },
    async noteQuoteResponseEmailError(responseId, error) {
      await q`select private.note_quote_response_email_error(${responseId}, ${error})`
    },
    async linkResponse(linkId) {
      const [r] = await q`select private.link_response(${linkId}) as r`
      const v = r?.r as Record<string, unknown> | null
      if (!v) return null
      const stored: StoredResponse = {
        answer: String(v.answer),
        message: (v.message as string | null) ?? null,
        answeredAt: iso(v.answered_at),
        ...(v.option_key ? { optionKey: String(v.option_key) } : {}),
      }
      return stored
    },
    async noteResponseEmailError(responseId, error) {
      await q`select private.note_response_email_error(${responseId}, ${error})`
    },
    async earlierResponse(linkId) {
      const [r] = await q`select private.earlier_response(${linkId}) as r`
      const v = r?.r as Record<string, unknown> | null
      return v ? { answer: String(v.answer), answeredAt: iso(v.answered_at) } : null
    },
    async answeredDeadLink(tokenHash) {
      const [r] = await q`select private.answered_dead_link(${tokenHash}) as r`
      const v = r?.r as Record<string, unknown> | null
      if (!v) return null
      const b = (v.business ?? {}) as Record<string, unknown>
      const text = (x: unknown) => (typeof x === 'string' && x.length > 0 ? x : null)
      return {
        answer: String(v.answer),
        answeredAt: iso(v.answered_at),
        business: { name: String(b.name ?? ''), phone: text(b.phone), email: text(b.email) },
      }
    },
    async versionOptions(linkId) {
      const [r] = await q`select o.options from public.share_links l
        join public.estimate_version_options o on o.version_id = l.version_id
        where l.id = ${linkId}`
      return r?.options ?? null
    },
    async claimQuoteEmail(linkId, limit) {
      const [r] = await q`select private.claim_quote_email(${linkId}, ${limit}) as ok`
      return r?.ok === true
    },
    async pushClaim(kind, ref) {
      const [r] = await q`select private.push_claim(${kind}, ${ref}) as p`
      const v = r?.p as Record<string, unknown> | null
      if (!v) return null
      const subs = Array.isArray(v.subscriptions)
        ? (v.subscriptions as Record<string, unknown>[])
        : []
      return {
        estimateId: String(v.estimate_id),
        customerName: (v.customer_name as string | null) ?? null,
        jobTitle: (v.job_title as string | null) ?? null,
        answer: (v.answer as string | null) ?? null,
        optionName: (v.option_name as string | null) ?? null,
        priceCents: v.price_cents == null ? null : Number(v.price_cents),
        subscriptions: subs.map((s) => ({
          id: String(s.id),
          endpoint: String(s.endpoint),
          p256dh: String(s.p256dh),
          auth: String(s.auth),
        })),
      }
    },
    async pushResult(subscriptionId, status) {
      await q`select private.push_result(${subscriptionId}, ${status})`
    },
    async firstTrade(owner) {
      const [r] =
        await q`select trades[1] as t from public.trader_profiles where owner_id = ${owner}`
      return (r?.t as string | null) ?? null
    },
    async linkOptions(tokenHash) {
      const [r] = await q`select private.link_options(${tokenHash}) as o`
      const v = r?.o as Record<string, unknown> | null
      if (!v) return null
      return {
        linkId: String(v.link_id),
        presentation: v.presentation === 'options' ? 'options' : 'range',
        options: v.options ?? null,
        snapshot: v.snapshot,
        priceInput: v.price_input ?? null,
        logoPath: (v.logo_path as string | null) ?? null,
      }
    },
    async chooseOption(a) {
      const [r] = await q`select private.choose_option(${a.tokenHash}, ${a.choice}, ${a.message},
        ${a.quoteTokenHash}, ${q.json(a.quoteSnapshot as postgres.JSONValue)}, ${a.validUntil}) as r`
      const v = r?.r as Record<string, unknown> | undefined
      const o = String(v?.outcome)
      if (o === 'chose' || o === 'answered' || o === 'conflict') {
        const qv = v?.quote as Record<string, unknown> | null
        return {
          outcome: o,
          created: v?.created === true,
          responseId: String(v?.response_id),
          estimateId: String(v?.estimate_id),
          answer: String(v?.answer),
          optionKey: (v?.option_key as string | null) ?? null,
          message: (v?.message as string | null) ?? null,
          answeredAt: iso(v?.answered_at),
          quote: qv
            ? {
                quoteNumber: Number(qv.quote_number),
                priceCents: Number(qv.price_cents),
                taxLabel: String(qv.tax_label),
                validUntil: String(qv.valid_until),
                option: qv.option as {
                  key: string
                  name: string
                  summary: string
                  points: string[]
                },
                depositPct: qv.deposit_pct == null ? null : Number(qv.deposit_pct),
                depositCents: Number(qv.deposit_cents),
                depositMode: qv.deposit_mode === 'materials' ? 'materials' : 'percent',
              }
            : null,
        }
      }
      if (o === 'not_viewed' || o === 'not_options' || o === 'quote_sent' || o === 'mismatch')
        return { outcome: o }
      return { outcome: 'not_available' }
    },
    async claimResponseEmail(responseId) {
      const [r] = await q`select private.claim_response_email(${responseId}) as r`
      const v = r?.r as Record<string, unknown> | null
      if (!v || typeof v.to !== 'string') return null
      return {
        to: v.to,
        businessName: String(v.business_name ?? ''),
        customerName: (v.customer_name as string | null) ?? null,
        jobTitle: (v.job_title as string | null) ?? null,
        estimateId: String(v.estimate_id),
        answer: String(v.answer),
        message: (v.message as string | null) ?? null,
        optionName: (v.option_name as string | null) ?? null,
        priceCents: v.price_cents == null ? null : Number(v.price_cents),
        taxLabel: (v.tax_label as string | null) ?? null,
        quoteNumber: v.quote_number == null ? null : Number(v.quote_number),
        depositCents: v.deposit_cents == null ? null : Number(v.deposit_cents),
        depositPct: v.deposit_pct == null ? null : Number(v.deposit_pct),
        depositMode: (v.deposit_mode as string | null) ?? null,
      }
    },
    async nextStepForLink(linkId) {
      const [r] = await q`select private.next_step_for_link(${linkId}) as n`
      const n = r?.n as { label?: string; url?: string } | null
      return n?.label && n.url ? { label: n.label, url: n.url } : null
    },
    async outboxClaim(limit, estimateId) {
      const rows = await q`select id, estimate_id, version_id, kind, payload
        from private.outbox_claim(${limit}, ${estimateId})`
      return rows.map((r) => ({
        id: Number(r.id),
        estimateId: r.estimate_id,
        versionId: r.version_id,
        kind: r.kind,
        payload: r.payload,
      }))
    },
    async outboxDelivered(id) {
      await q`select private.outbox_delivered(${id})`
    },
    async outboxFailed(id, error) {
      await q`select private.outbox_failed(${id}, ${error})`
    },
    async outboxGiveUp(id, error) {
      await q`select private.outbox_give_up(${id}, ${error})`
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
      const c = r?.c as {
        outcome: string
        result?: unknown
        free_drafts_remaining?: number
        reason?: string
      }
      if (c.outcome === 'claimed')
        return { outcome: 'claimed', freeDraftsRemaining: c.free_drafts_remaining ?? 0 }
      if (c.outcome === 'replay') return { outcome: 'replay', result: c.result }
      if (c.outcome === 'rate_limited')
        return { outcome: 'rate_limited', reason: c.reason === 'daily' ? 'daily' : 'hourly' }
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
      const [r] = await q`select private.free_drafts_remaining(${owner}) as n`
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
        select ${
          a.options
            ? q`private.publish_estimate_with_options(
          ${a.owner}, ${a.estimateId}, ${a.publishKey}, ${a.tokenHash}, ${a.formulaVersion},
          ${q.json(a.priceInput as postgres.JSONValue)}, ${q.json(a.quote as postgres.JSONValue)},
          ${a.lowerCents}, ${a.centralCents}, ${a.upperCents},
          ${q.json(a.snapshot as postgres.JSONValue)}, ${a.logoPath}, ${a.channel},
          ${q.json(a.options as postgres.JSONValue)})`
            : q`private.publish_estimate(
          ${a.owner}, ${a.estimateId}, ${a.publishKey}, ${a.tokenHash}, ${a.formulaVersion},
          ${q.json(a.priceInput as postgres.JSONValue)}, ${q.json(a.quote as postgres.JSONValue)},
          ${a.lowerCents}, ${a.centralCents}, ${a.upperCents},
          ${q.json(a.snapshot as postgres.JSONValue)}, ${a.logoPath}, ${a.channel})`
        } as p`
      const p = r?.p as {
        outcome: string
        version_id?: string
        version_number?: number
        expires_at?: string
        reserved_micros?: number
        required_micros?: number
        available_micros?: number
        shortfall_micros?: number
      }
      if (p.outcome === 'insufficient_balance')
        return {
          outcome: 'insufficient_balance',
          requiredMicros: Number(p.required_micros),
          availableMicros: Number(p.available_micros),
          shortfallMicros: Number(p.shortfall_micros),
        }
      if (p.outcome === 'rate_limited')
        return { outcome: 'rate_limited', reason: String((p as { reason?: string }).reason ?? '') }
      if (p.outcome !== 'published') return { outcome: 'not_found' }
      return {
        outcome: 'published',
        versionId: p.version_id as string,
        versionNumber: Number(p.version_number),
        expiresAt: iso(p.expires_at),
        reservedMicros: Number(p.reserved_micros ?? 0),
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
    async peekLink(tokenHash) {
      const [r] = await q`select private.peek_link(${tokenHash}) as link`
      return link(r)
    },
    async recordView(tokenHash) {
      const [r] = await q`select private.record_view(${tokenHash}) as link`
      return link(r)
    },
    async createOrder(owner) {
      const [r] = await q`select private.create_order(${owner}) as o`
      const o = r?.o as { outcome: string; order_id?: string; price_cents?: number }
      if (o.outcome !== 'created') return { outcome: 'rate_limited' }
      return { outcome: 'created', orderId: String(o.order_id), priceCents: Number(o.price_cents) }
    },
    async attachCheckoutSession(orderId, sessionId, livemode) {
      await q`select private.attach_checkout_session(${orderId}, ${sessionId}, ${livemode})`
    },
    async creditCheckout(e) {
      const [r] = await q`
        select private.credit_checkout(${e.eventId}, ${e.eventType}, ${e.sessionId},
          ${e.paymentStatus}, ${e.amountTotal}, ${e.currency}, ${e.livemode}) ->> 'outcome' as o`
      return String(r?.o)
    },
    async setSalesFlag(open) {
      await q`select private.set_flag('sales_enabled', ${open})`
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
