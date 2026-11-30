// The estimate lifecycle (the brief's "State transitions"):
//   DRAFT -> READY -> PUBLISHED / RESERVED -> SHARED (unconfirmed) -> EVIDENCED -> SETTLED
//   and EXPIRED or REVOKED, which release any unsettled reservation.
// The database stores the state and changes it only through its functions, which follow this
// table (supabase/migrations/20261130140000_estimates.sql, private.next_state). READY is not
// stored: it is a draft that passes canPublish, worked out on read (`displayState`).

export const ESTIMATE_STATES = [
  'draft',
  'ready',
  'published',
  'reserved',
  'shared',
  'evidenced',
  'settled',
  'expired',
  'revoked',
] as const
export type EstimateState = (typeof ESTIMATE_STATES)[number]

export type EstimateEvent =
  | 'validate'
  | 'invalidate'
  | 'publish'
  | 'reserve'
  | 'share'
  | 'view'
  | 'settle'
  | 'expire'
  | 'revoke'

// Publishing again (a revised version) is allowed from every state after the first publish; it
// starts a new version and link. Revoking after delivery evidence keeps the evidenced or settled
// state: the link closes, but the evidence and any charge stand.
const TRANSITIONS: Record<EstimateState, Partial<Record<EstimateEvent, EstimateState>>> = {
  draft: { validate: 'ready', publish: 'published' },
  ready: { invalidate: 'draft', publish: 'published' },
  published: {
    publish: 'published',
    reserve: 'reserved',
    share: 'shared',
    view: 'evidenced',
    expire: 'expired',
    revoke: 'revoked',
  },
  reserved: {
    publish: 'published',
    share: 'shared',
    view: 'evidenced',
    expire: 'expired',
    revoke: 'revoked',
  },
  shared: {
    publish: 'published',
    share: 'shared',
    view: 'evidenced',
    expire: 'expired',
    revoke: 'revoked',
  },
  evidenced: { publish: 'published', settle: 'settled', view: 'evidenced', revoke: 'evidenced' },
  settled: { publish: 'published', view: 'settled', revoke: 'settled' },
  expired: { publish: 'published', revoke: 'revoked' },
  revoked: { publish: 'published', revoke: 'revoked' },
}

/** The next state, or null when the event is not allowed in this state. */
export function nextState(state: EstimateState, event: EstimateEvent): EstimateState | null {
  return TRANSITIONS[state][event] ?? null
}

export function parseState(value: unknown): EstimateState | 'unknown' {
  return typeof value === 'string' && (ESTIMATE_STATES as readonly string[]).includes(value)
    ? (value as EstimateState)
    : 'unknown'
}

/**
 * What to show in the history list. A stored state from a newer release reads as 'unknown'
 * rather than failing; a draft that passes canPublish shows as ready; a live link past its expiry
 * shows as expired even before anything has marked it.
 */
export function displayState(args: {
  state: unknown
  publishable?: boolean
  linkExpiresAt?: string | null
  now?: Date
}): EstimateState | 'unknown' {
  const state = parseState(args.state)
  if (state === 'draft' && args.publishable) return 'ready'
  if (
    (state === 'published' || state === 'reserved' || state === 'shared') &&
    args.linkExpiresAt &&
    new Date(args.linkExpiresAt).getTime() <= (args.now ?? new Date()).getTime()
  )
    return 'expired'
  return state
}

/** Trader-facing words for each state. */
export const STATE_LABELS: Record<EstimateState | 'unknown', string> = {
  draft: 'Draft',
  ready: 'Ready to send',
  published: 'Link created',
  reserved: 'Link created',
  shared: 'Sent, not yet viewed',
  evidenced: 'Viewed by customer',
  settled: 'Viewed by customer',
  expired: 'Link expired',
  revoked: 'Link withdrawn',
  unknown: 'Updated',
}
