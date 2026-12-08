import { describe, expect, it } from 'vitest'
import {
  cleanResponseMessage,
  EstimateResponseRowSchema,
  PublicRespondRequestSchema,
  PublicViewResponseSchema,
  responseLabel,
} from './index.ts'

const token = 'A'.repeat(43)

describe('the customer answer contract', () => {
  it('cleans the message: line breaks kept, control and direction characters gone, trimmed', () => {
    expect(cleanResponseMessage('  Evenings\r\nare best\u0007 ‮ ')).toBe('Evenings\nare best')
    expect(cleanResponseMessage('a\n\n\n\n\nb')).toBe('a\n\nb')
    expect(cleanResponseMessage(' \u0000 \n ')).toBeNull()
    expect(cleanResponseMessage(undefined)).toBeNull()
  })

  it('accepts the two answers with an optional message of at most 500 characters', () => {
    const ok = PublicRespondRequestSchema.parse({ token, answer: 'wants_quote', message: ' Hi ' })
    expect(ok).toEqual({ token, answer: 'wants_quote', message: 'Hi' })
    expect(PublicRespondRequestSchema.parse({ token, answer: 'declined' }).message).toBeNull()
    expect(
      PublicRespondRequestSchema.safeParse({ token, answer: 'declined', message: 'é'.repeat(500) })
        .success,
    ).toBe(true)
    expect(
      PublicRespondRequestSchema.safeParse({ token, answer: 'declined', message: 'x'.repeat(501) })
        .success,
    ).toBe(false)
    expect(PublicRespondRequestSchema.safeParse({ token, answer: 'accepted' }).success).toBe(false)
    expect(
      PublicRespondRequestSchema.safeParse({ token: 'short', answer: 'declined' }).success,
    ).toBe(false)
  })

  it('labels answers, and one from a newer release reads "Answered"', () => {
    expect(responseLabel('wants_quote')).toBe('Wants a quote')
    expect(responseLabel('declined')).toBe('Said no')
    expect(responseLabel('maybe_later')).toBe('Answered')
  })

  it('reads a stored row with an unknown answer and extra columns', () => {
    const row = EstimateResponseRowSchema.parse({
      id: 'r',
      estimate_id: 'e',
      version_id: 'v',
      answer: 'maybe_later',
      message: null,
      answered_at: '2026-12-08T12:00:00Z',
      seen_at: null,
      new_column: 1,
    })
    expect(row.answer).toBe('maybe_later')
  })

  it('a view answer from an older server (no response) still reads', () => {
    const parsed = PublicViewResponseSchema.safeParse({ status: 'not_available' })
    expect(parsed.success).toBe(true)
  })
})
