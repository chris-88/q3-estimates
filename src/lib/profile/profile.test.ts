import { describe, expect, it } from 'vitest'
import {
  ADMIN_SORTS,
  captureAttribution,
  COUNTIES,
  HEARD_FROM,
  JOB_KINDS,
  JOB_SIZE_BANDS,
  labelFor,
  profileComplete,
  readAdminTraders,
  TRADES,
  TraderProfileWriteSchema,
} from './index.ts'

const KEY = /^[a-z0-9_]{1,40}$/

describe('fixed lists', () => {
  it('have database-safe keys and no duplicates', () => {
    for (const list of [TRADES, COUNTIES, HEARD_FROM, JOB_KINDS, JOB_SIZE_BANDS]) {
      const keys = list.map((o) => o.key)
      expect(new Set(keys).size).toBe(keys.length)
      for (const k of keys) expect(k).toMatch(KEY)
    }
  })

  it('counties are the 26 of Ireland and the 6 of Northern Ireland', () => {
    expect(COUNTIES).toHaveLength(32)
    for (const ni of ['antrim', 'armagh', 'derry', 'down', 'fermanagh', 'tyrone'])
      expect(COUNTIES.map((c) => c.key)).toContain(ni)
  })

  it('about 20 trades plus other', () => {
    expect(TRADES.length).toBe(21)
    expect(TRADES.at(-1)?.key).toBe('other')
  })

  it('an unknown key from a newer release shows as itself', () => {
    expect(labelFor('trade', 'carpenter')).toBe('Carpenter / joiner')
    expect(labelFor('trade', 'stair_fitter')).toBe('stair_fitter')
    expect(labelFor('county', null)).toBeNull()
  })
})

describe('the profile the app writes', () => {
  it('needs at least one trade and one county', () => {
    expect(TraderProfileWriteSchema.safeParse({ trades: [], counties: ['dublin'] }).success).toBe(
      false,
    )
    expect(TraderProfileWriteSchema.safeParse({ trades: ['tiler'], counties: [] }).success).toBe(
      false,
    )
    expect(
      TraderProfileWriteSchema.safeParse({ trades: ['tiler'], counties: ['dublin'] }).success,
    ).toBe(true)
    expect(profileComplete({ trades: ['tiler'], counties: ['cork'] })).toBe(true)
    expect(profileComplete({ trades: ['tiler'], counties: null })).toBe(false)
    expect(profileComplete(null)).toBe(false)
  })

  it('takes https websites only', () => {
    const base = { trades: ['tiler'], counties: ['dublin'] }
    expect(
      TraderProfileWriteSchema.safeParse({ ...base, website: 'https://instagram.com/x' }).success,
    ).toBe(true)
    expect(TraderProfileWriteSchema.safeParse({ ...base, website: 'http://x.ie' }).success).toBe(
      false,
    )
    expect(
      TraderProfileWriteSchema.safeParse({ ...base, website: 'https://x.ie/"><b>' }).success,
    ).toBe(false)
  })

  it('never writes the tick timestamps', () => {
    const parsed = TraderProfileWriteSchema.parse({
      trades: ['tiler'],
      counties: ['dublin'],
      q3_work_interest: true,
      q3_work_interest_at: '2020-01-01',
    })
    expect(parsed).not.toHaveProperty('q3_work_interest_at')
  })
})

describe('attribution from the landing page', () => {
  const now = new Date('2026-11-30T12:00:00Z')

  it('keeps campaign tags (before or after the #) and the referrer host only', () => {
    const a = captureAttribution(
      'https://est.q3interiors.ie/?utm_source=facebook&utm_medium=paid_social#/?utm_campaign=launch',
      'https://l.facebook.com/l.php?u=secret-path&h=token',
      now,
    )
    expect(a).toEqual({
      utm_source: 'facebook',
      utm_medium: 'paid_social',
      utm_campaign: 'launch',
      utm_content: null,
      referrer_host: 'l.facebook.com',
      landing_path: '/#/',
      first_seen: '2026-11-30T12:00:00.000Z',
    })
  })

  it('drops values with unsafe characters, its own host, and junk', () => {
    const a = captureAttribution(
      'https://est.q3interiors.ie/?utm_source=%3Cscript%3E&utm_content=ok-value',
      'https://est.q3interiors.ie/#/sign-in',
      now,
    )
    expect(a.utm_source).toBeNull()
    expect(a.utm_content).toBe('ok-value')
    expect(a.referrer_host).toBeNull()
    expect(captureAttribution('not a url', 'also not', now).landing_path).toBeNull()
  })
})

describe('the admin list reader', () => {
  const row = {
    trader_id: 't1',
    business_name: 'One Joinery',
    trades: ['carpenter', 'stair_fitter'],
    trade_other: null,
    counties: ['dublin'],
    years_trading_band: null,
    team_size_band: 'just_me',
    business_type: null,
    vat_registered: null,
    insured: null,
    registrations: null,
    job_size_band: null,
    website: null,
    heard_from: null,
    heard_from_other: null,
    q3_work_interest: true,
    q3_work_interest_at: '2026-11-30T12:00:00Z',
    product_emails: false,
    product_emails_at: null,
    profile_complete: true,
    utm_source: 'facebook',
    utm_medium: null,
    utm_campaign: null,
    utm_content: null,
    referrer_host: null,
    landing_path: '/#/',
    signed_up_at: '2026-11-30T10:00:00Z',
    last_active_at: null,
    estimates_sent: 3,
    opened_pct: 33,
    paying: false,
    topups: 0,
    job_kinds: ['bathroom', 'some_new_kind'],
    usual_size_band: '1k_to_5k',
    contact_email: 'one@example.com',
    contact_phone: null,
    total_count: 1,
    a_newer_column: 'kept',
  }

  it('reads rows, keeps unknown keys, drops malformed rows', () => {
    const rows = readAdminTraders([row, { trader_id: 7 }, null])
    expect(rows).toHaveLength(1)
    expect(rows[0]?.job_kinds).toEqual(['bathroom', 'some_new_kind'])
    expect(readAdminTraders('nope')).toEqual([])
    expect(ADMIN_SORTS).toEqual(['last_active', 'estimates_sent'])
  })
})
