import {
  answerExplainer,
  answeredAt,
  cardLine,
  currentAnswer,
  customerAnsweredLine,
  customerNextLine,
  deadAnsweredLine,
  earlierAnswerLine,
  earlierAnswer,
  firstName,
  responseLabel,
  traderAnsweredLine,
  unseen,
} from './responses'

const row = (over: Record<string, unknown> = {}) => ({
  id: 'r1',
  estimate_id: 'e1',
  version_id: 'v2',
  answer: 'wants_quote',
  message: null,
  answered_at: '2026-12-08T14:20:00Z',
  seen_at: null,
  ...over,
})

describe('the customer answer, in words', () => {
  it('reads the time in Dublin', () => {
    // 14:20 UTC in December is 14:20 in Dublin; in June it is an hour later.
    expect(answeredAt('2026-12-08T14:20:00Z')).toBe('8 Dec at 14:20')
    expect(answeredAt('2026-06-08T14:20:00Z')).toBe('8 Jun at 15:20')
  })

  it('tells the customer what they answered, and what happens next only after a yes', () => {
    const at = '2026-12-08T14:20:00Z'
    expect(customerAnsweredLine('wants_quote', 'Pat Sample Plumbing', at)).toBe(
      'You asked for a quote on 8 Dec at 14:20.',
    )
    expect(customerAnsweredLine('declined', 'Pat Sample Plumbing', at)).toBe(
      "On 8 Dec at 14:20 you told Pat Sample Plumbing you won't go ahead.",
    )
    expect(customerAnsweredLine('maybe_later', 'Pat Sample Plumbing', at)).toBe(
      'You answered this estimate on 8 Dec at 14:20.',
    )
    expect(customerNextLine('wants_quote', 'Pat Sample Plumbing')).toMatch(/one exact price/)
    expect(customerNextLine('declined', 'Pat Sample Plumbing')).toBeNull()
    // Two sentences: a range against one exact price, and asking is neither a booking nor a price.
    expect(answerExplainer()).toBe(
      'An estimate is a price range; a quote is one exact price. Asking for a quote is not a booking and does not agree a price.',
    )
  })

  it('never guesses a gender on the tradesman side', () => {
    const at = '2026-12-08T14:20:00Z'
    const lines = [
      traderAnsweredLine('wants_quote', 'Aoife Byrne', at),
      traderAnsweredLine('declined', 'Aoife Byrne', at),
      traderAnsweredLine('other', null, at),
      cardLine('wants_quote', 'Aoife Byrne', 'Bathroom refit'),
      cardLine('declined', '', null),
    ]
    expect(lines).toEqual([
      'Aoife asked for a quote on 8 Dec at 14:20.',
      'Aoife said no on 8 Dec at 14:20.',
      'Your customer answered on 8 Dec at 14:20.',
      'Aoife Byrne wants a quote for Bathroom refit',
      'Your customer said no to your estimate',
    ])
    for (const line of lines) expect(line).not.toMatch(/\b(she|her|he|his|him)\b/i)
    expect(firstName('  ')).toBeNull()
  })

  it('words an earlier answer and a dead answered link, an unknown one as answered', () => {
    const at = '2026-12-08T14:20:00Z'
    expect(earlierAnswerLine('declined', at)).toBe(
      "You said you wouldn't go ahead on 8 Dec. This is an updated estimate, so you can answer again.",
    )
    expect(deadAnsweredLine('wants_quote', 'Pat Sample Plumbing', at)).toBe(
      'You asked for a quote on 8 Dec. Pat Sample Plumbing has your answer.',
    )
    expect(deadAnsweredLine('x', 'Pat Sample Plumbing', at)).toBe(
      'You answered this estimate on 8 Dec. Pat Sample Plumbing has your answer.',
    )
  })

  it('labels an answer this build does not know as Answered', () => {
    expect(responseLabel('wants_quote')).toBe('Wants a quote')
    expect(responseLabel('declined')).toBe('Said no')
    expect(responseLabel('callback_requested')).toBe('Answered')
  })

  it("finds the current version's answer, an earlier one, and the unseen ones", () => {
    const rows = [
      row(),
      row({ id: 'r0', version_id: 'v1', answer: 'declined', answered_at: '2026-12-01T09:00:00Z' }),
      row({ id: 'r9', estimate_id: 'e9', seen_at: '2026-12-08T15:00:00Z' }),
    ]
    expect(currentAnswer(rows, 'e1', 'v2')?.id).toBe('r1')
    expect(currentAnswer(rows, 'e1', null)).toBeNull()
    expect(earlierAnswer(rows, 'e1', 'v3')?.id).toBe('r1')
    expect(earlierAnswer(rows, 'e1', 'v2')?.id).toBe('r0')
    expect(unseen(rows).map((r) => r.id)).toEqual(['r1', 'r0'])
  })
})
