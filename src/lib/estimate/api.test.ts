import { describe, expect, it } from 'vitest'
import {
  CheckoutRequestSchema,
  CheckoutResponseSchema,
  CreditSummarySchema,
  ErrorBodySchema,
  ProcessRequestSchema,
  ProcessResponseSchema,
  PublicEstimateResponseSchema,
  PublicRequestSchema,
  PublishRequestSchema,
  TokenSchema,
} from './index.ts'

const uuid = '6f1e2d3c-4b5a-4987-8a6b-5c4d3e2f1a0b'

describe('function contracts', () => {
  it('process takes text or an uploaded recording of at most 3 minutes', () => {
    expect(
      ProcessRequestSchema.safeParse({
        estimateId: uuid,
        operationId: uuid,
        input: { kind: 'text', text: '  Bathroom job  ' },
      }).success,
    ).toBe(true)
    expect(
      ProcessRequestSchema.safeParse({
        estimateId: uuid,
        operationId: uuid,
        input: { kind: 'audio', path: 'a/b/c.webm', durationSeconds: 181 },
      }).success,
    ).toBe(false)
    expect(
      ProcessRequestSchema.safeParse({
        estimateId: uuid,
        operationId: uuid,
        input: { kind: 'text', text: '   ' },
      }).success,
    ).toBe(false)
  })

  it('process responses include the not-configured result', () => {
    expect(ProcessResponseSchema.parse({ status: 'ai_not_configured' })).toEqual({
      status: 'ai_not_configured',
    })
  })

  it('publish needs the confirmed range and an idempotency key', () => {
    expect(
      PublishRequestSchema.safeParse({
        estimateId: uuid,
        idempotencyKey: uuid,
        confirmedLowerCents: 334_125,
        confirmedUpperCents: 408_375,
        channel: 'whatsapp',
      }).success,
    ).toBe(true)
    expect(
      PublishRequestSchema.safeParse({ estimateId: uuid, idempotencyKey: uuid, channel: 'email' })
        .success,
    ).toBe(false)
  })

  it('tokens are 43 base64url characters', () => {
    expect(TokenSchema.safeParse('A'.repeat(43)).success).toBe(true)
    expect(TokenSchema.safeParse('A'.repeat(42)).success).toBe(false)
    expect(TokenSchema.safeParse(`${'A'.repeat(42)}=`).success).toBe(false)
    expect(PublicRequestSchema.safeParse({ token: 'x' }).success).toBe(false)
  })

  it('the landing before the tap carries the sender only', () => {
    const landing = PublicEstimateResponseSchema.parse({
      status: 'available',
      business: { name: 'Doyle Plumbing', logoUrl: null, initials: 'DP' },
      inclusions: ['should be stripped'],
    })
    expect(landing).not.toHaveProperty('inclusions')
    expect(PublicEstimateResponseSchema.parse({ status: 'not_available' })).toEqual({
      status: 'not_available',
    })
  })

  it('the credit summary reads, tolerating new fields and a bad row', () => {
    const s = CreditSummarySchema.parse({
      balanceMicros: 20_000_000,
      reservedMicros: 44_600,
      availableMicros: 19_955_400,
      freeDraftLimit: 3,
      freeDraftsRemaining: 0,
      freeAllowanceApplies: false,
      tariffVersion: 'v0-placeholder',
      tariffApproved: false,
      futureField: 1,
      estimates: [
        {
          estimateId: uuid,
          free: false,
          usageMicros: 44_600,
          unbilledMicros: 0,
          reservedMicros: 44_600,
          settledMicros: 0,
          operations: 1,
          newThing: 'x',
        },
        { estimateId: 7 },
      ],
    })
    expect(s.estimates).toHaveLength(1)
    const flat = CreditSummarySchema.parse({
      ...s,
      pricePerEstimateMicros: 1_000_000,
      estimatesCovered: 19,
      estimates: [{ ...s.estimates[0], billing: 'paid', charge: 'some_future_state' }],
    })
    expect(flat.estimatesCovered).toBe(19)
    expect(flat.estimates[0]?.charge).toBe('some_future_state')
    // salesEnabled passes through untouched for the app to read.
    expect(CreditSummarySchema.parse({ ...s, salesEnabled: true })).toHaveProperty(
      'salesEnabled',
      true,
    )
    expect(s.estimates[0]?.reservedMicros).toBe(44_600)
    // Round 17: the level at the last top-up, null before any; an older server sends none.
    const topUp = CreditSummarySchema.parse({
      ...s,
      lastTopUp: { at: '2026-12-09T10:00:00Z', estimatesCoveredAfter: 21, freeLeftAfter: 1 },
    })
    expect(topUp.lastTopUp?.estimatesCoveredAfter).toBe(21)
    expect(CreditSummarySchema.parse({ ...s, lastTopUp: null }).lastTopUp).toBeNull()
    expect(s.lastTopUp).toBeUndefined()
  })

  it('checkout answers include payments_not_configured', () => {
    expect(CheckoutResponseSchema.parse({ status: 'payments_not_configured' })).toEqual({
      status: 'payments_not_configured',
    })
    expect(CheckoutRequestSchema.parse({})).toEqual({ product: 'founding_pack' })
    expect(CheckoutRequestSchema.safeParse({ product: 'gold' }).success).toBe(false)
  })

  it('an error code from a newer release is still readable', () => {
    expect(ErrorBodySchema.parse({ error: 'brand_new_code', extra: 1 }).error).toBe(
      'brand_new_code',
    )
  })
})
