// POST public-estimate-choose (anon key; round 15): the customer picks one of the three options
// on an estimate, or says no. Picking one sends quote version 1 at that option's price in the
// same transaction (private.choose_option), already accepted, with a 10% deposit stated (never
// taken). One final choice per link; no money effect; nothing logged.
import {
  dublinDate,
  EstimateOptionsSchema,
  formatQuoteNumber,
  PublicChooseRequestSchema,
  PublicSnapshotSchema,
  QUOTE_DEFAULT_VALID_DAYS,
  QuoteSnapshotSchema,
  TokenSchema,
} from '../_lib/estimate/index.ts'
import { clientAddress, hmacHex, randomToken, sha256Hex } from './crypto.ts'
import { fail, ok, type HandlerResult } from './http.ts'
import { dublinDatePlus } from './quote.ts'
import type { ChosenQuote, Db } from './types.ts'

export type ChooseDeps = {
  db: Db
  addressSecret: string
  now: () => Date
  afterAnswer?: (answer: { responseId: string; estimateId: string }) => void
}

/** Per address per hour, as the estimate's answers. */
export const CHOOSE_LIMIT = 30
const NOT_AVAILABLE = { status: 'not_available' } as const

const quoteOut = (q: ChosenQuote) => ({
  quoteNumber: formatQuoteNumber(q.quoteNumber),
  priceCents: q.priceCents,
  taxLabel: q.taxLabel,
  validUntil: q.validUntil,
  option: q.option,
  deposit: { pct: q.depositMode === 'materials' ? null : q.depositPct, cents: q.depositCents },
  depositRule: { mode: q.depositMode, pct: q.depositMode === 'materials' ? null : q.depositPct },
})

export async function handlePublicChoose(
  req: Request,
  body: unknown,
  deps: ChooseDeps,
): Promise<HandlerResult> {
  const address = await hmacHex(clientAddress(req.headers), deps.addressSecret)
  if (!(await deps.db.rateLimitTake('public_choose', address, CHOOSE_LIMIT)))
    return fail('rate_limited', 429)
  if (!TokenSchema.safeParse((body as { token?: unknown } | null)?.token).success)
    return ok(NOT_AVAILABLE)
  const parsed = PublicChooseRequestSchema.safeParse(body)
  if (!parsed.success) {
    const tooLong = parsed.error.issues.some((i) => i.message === 'too_long')
    return fail('bad_request', 400, tooLong ? { reason: 'message_too_long' } : {})
  }
  const { token, choice, message } = parsed.data
  const tokenHash = await sha256Hex(token)

  // The quote a pick sends: the estimate as sent, at the option's stored price. Built here, the
  // price checked again in SQL against the stored option.
  let quoteSnapshot: unknown = {}
  // Round 17: the stored options give the chosen option's plan for the answer.
  let storedOptions: { key: string; plan?: unknown }[] = []
  const now = deps.now()
  const validUntil = dublinDatePlus(now, QUOTE_DEFAULT_VALID_DAYS)
  if (choice !== 'declined') {
    const link = await deps.db.linkOptions(tokenHash)
    if (!link) return ok(NOT_AVAILABLE)
    if (link.presentation !== 'options') return fail('not_options', 409)
    const sent = PublicSnapshotSchema.safeParse(link.snapshot)
    const options = EstimateOptionsSchema.safeParse(link.options)
    if (options.success) storedOptions = options.data.items
    const item = options.success ? options.data.items.find((i) => i.key === choice) : undefined
    if (!sent.success || !item) return ok(NOT_AVAILABLE)
    const snapshot = QuoteSnapshotSchema.safeParse({
      schemaVersion: 1,
      business: { ...sent.data.business, logoUrl: null },
      jobTitle: sent.data.jobTitle,
      priceCents: item.priceCents,
      taxLabel: sent.data.taxLabel,
      inclusions: sent.data.inclusions,
      exclusions: sent.data.exclusions,
      exclusionsNoneSpecified: sent.data.exclusionsNoneSpecified,
      note: null,
      validUntil,
      quotedOn: dublinDate(now),
      estimateDate: sent.data.estimateDate,
    })
    if (!snapshot.success) return ok(NOT_AVAILABLE)
    quoteSnapshot = snapshot.data
  }

  const r = await deps.db.chooseOption({
    tokenHash,
    choice,
    message,
    // A token nobody is given: the page reads the quote through the estimate's own token.
    quoteTokenHash: await sha256Hex(randomToken()),
    quoteSnapshot,
    validUntil,
  })
  switch (r.outcome) {
    case 'not_viewed':
      return fail('not_viewed', 409)
    case 'not_options':
      return fail('not_options', 409)
    case 'quote_sent':
      return fail('quote_sent', 409)
    case 'chose':
    case 'answered':
    case 'conflict': {
      const response = {
        answer: r.answer,
        optionKey: r.optionKey,
        message: r.message,
        answeredAt: r.answeredAt,
      }
      if (r.quote && storedOptions.length === 0) {
        const link = await deps.db.linkOptions(tokenHash).catch(() => null)
        const options = EstimateOptionsSchema.safeParse(link?.options)
        if (options.success) storedOptions = options.data.items
      }
      const plan = storedOptions.find((i) => i.key === r.quote?.option.key)?.plan ?? null
      const quote = r.quote ? { quote: { ...quoteOut(r.quote), plan } } : {}
      if (r.outcome === 'conflict') return fail('conflict', 409, { response, ...quote })
      if (r.created) deps.afterAnswer?.({ responseId: r.responseId, estimateId: r.estimateId })
      return ok(
        r.outcome === 'chose'
          ? { status: 'chose', response, ...quote }
          : { status: 'answered', response },
      )
    }
    default:
      return ok(NOT_AVAILABLE)
  }
}
