import { describe, expect, it } from 'vitest'
import {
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

  it('an error code from a newer release is still readable', () => {
    expect(ErrorBodySchema.parse({ error: 'brand_new_code', extra: 1 }).error).toBe(
      'brand_new_code',
    )
  })
})
