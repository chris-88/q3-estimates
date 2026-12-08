import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  formatQuoteNumber,
  PublicEstimateResponseSchema,
  PublicQuoteRespondRequestSchema,
  PublicQuoteResponseSchema,
  QuotePublishRequestSchema,
  QuoteSummaryRowSchema,
  quoteStateLabel,
} from './index.ts'

const token = 'A'.repeat(43)

describe('the quote contract', () => {
  it('numbers and labels, with an unknown state tolerated', () => {
    expect(formatQuoteNumber(1)).toBe('Q-0001')
    expect(formatQuoteNumber(12345)).toBe('Q-12345')
    expect(quoteStateLabel('accepted')).toBe('Quote accepted')
    expect(quoteStateLabel('expired')).toBe('Quote expired')
    expect(quoteStateLabel('countered')).toBe('Quote updated')
  })

  it('a publish takes one whole-cent price and a cleaned note of at most 600', () => {
    const base = {
      estimateId: '6f1e2d3c-4b5a-4987-8a6b-5c4d3e2f1a0b',
      estimateVersionId: '6f1e2d3c-4b5a-4987-8a6b-5c4d3e2f1a0c',
      idempotencyKey: '6f1e2d3c-4b5a-4987-8a6b-5c4d3e2f1a0d',
      priceCents: 980_000,
      channel: 'whatsapp',
    }
    expect(QuotePublishRequestSchema.parse({ ...base, note: ' a\r\nb ' }).note).toBe('a\nb')
    expect(QuotePublishRequestSchema.safeParse({ ...base, priceCents: 9.5 }).success).toBe(false)
    expect(QuotePublishRequestSchema.safeParse({ ...base, priceCents: 0 }).success).toBe(false)
    expect(QuotePublishRequestSchema.safeParse({ ...base, note: 'x'.repeat(601) }).success).toBe(
      false,
    )
  })

  it('an answer names exactly one token', () => {
    expect(PublicQuoteRespondRequestSchema.safeParse({ token, answer: 'accepted' }).success).toBe(
      true,
    )
    expect(
      PublicQuoteRespondRequestSchema.safeParse({ estimateToken: token, answer: 'declined' })
        .success,
    ).toBe(true)
    expect(
      PublicQuoteRespondRequestSchema.safeParse({ token, estimateToken: token, answer: 'declined' })
        .success,
    ).toBe(false)
    expect(
      PublicQuoteRespondRequestSchema.safeParse({ token, answer: 'wants_quote' }).success,
    ).toBe(false)
  })

  it('reads summaries and public answers from a newer release', () => {
    const row = QuoteSummaryRowSchema.parse({
      estimate_id: 'e',
      quote_number: 'Q-0001',
      version_number: 1,
      price_cents: '980000',
      tax_label: 'VAT included',
      valid_until: '2027-01-07',
      sent_at: '2026-12-08T12:00:00Z',
      viewed_at: null,
      state: 'countered',
      response_id: null,
      answer: null,
      message: null,
      answered_at: null,
      seen_at: null,
      extra: true,
    })
    expect(row.price_cents).toBe(980_000)
    expect(quoteStateLabel(row.state)).toBe('Quote updated')
    expect(PublicQuoteResponseSchema.safeParse({ status: 'not_available' }).success).toBe(true)
  })

  it('an older bundle ignores the quote notice on the estimate landing', () => {
    const landing = {
      status: 'available',
      business: { name: 'Doyle', logoUrl: null, initials: 'D' },
      response: null,
      quote: { quoteNumber: 'Q-0001', sentAt: '2026-12-08T12:00:00Z' },
    }
    expect(PublicEstimateResponseSchema.parse(landing)).toMatchObject({ quote: landing.quote })
    const older = z.object({ status: z.literal('available'), business: z.unknown() })
    expect(Object.keys(older.parse(landing))).toEqual(['status', 'business'])
  })
})
