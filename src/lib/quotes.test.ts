import {
  acceptExplainer,
  confirmCommitment,
  deadQuoteLine,
  defaultValidUntil,
  jobChip,
  outsideRangeLine,
  outsideRangeNote,
  quoteAnsweredLine,
  quoteCardLine,
  quoteDate,
  quoteFigure,
  quoteNextLine,
  quotePriceLabel,
  traderQuoteAnsweredLine,
  validUntilProblem,
} from './quotes'

const at = '2026-12-10T09:12:00Z'

describe('the quote, in words', () => {
  it('labels the price by the tax mode, with no VAT arithmetic', () => {
    expect(quotePriceLabel('included')).toBe('Your price, VAT included (€)')
    expect(quotePriceLabel('plus')).toBe('Your price before VAT (€)')
    expect(quotePriceLabel('none')).toBe('Your price (€)')
    expect(quotePriceLabel(null)).toBe('Your price (€)')
    expect(quoteFigure(980000, 'VAT included')).toBe('€9,800, VAT included')
  })

  it('notes a price outside the estimate, never inside it', () => {
    expect(outsideRangeNote(1120000, 855000, 1045000)).toBe(
      "€11,200 is €750 above your estimate. That's fine if the job changed; say why in the note.",
    )
    expect(outsideRangeNote(800000, 855000, 1045000)).toMatch(/^€8,000 is €550 below your estimate/)
    expect(outsideRangeNote(980000, 855000, 1045000)).toBeNull()
  })

  it('repeats the short outside line in the confirm, so a slipped zero is caught', () => {
    expect(outsideRangeLine(1120000, 855000, 1045000)).toBe('€11,200 is €750 above your estimate.')
    expect(outsideRangeLine(2000000, 855000, 1045000)).toBe(
      '€20,000 is €9,550 above your estimate.',
    )
    expect(outsideRangeLine(800000, 855000, 1045000)).toBe('€8,000 is €550 below your estimate.')
    expect(outsideRangeLine(855000, 855000, 1045000)).toBeNull()
  })

  it('keeps good-until within the server limits, 30 days by default', () => {
    expect(defaultValidUntil('2026-12-08')).toBe('2027-01-07')
    expect(validUntilProblem('2026-12-08', '2026-12-08')).toBe('Pick a date after today.')
    expect(validUntilProblem('2027-12-09', '2026-12-08')).toBe('Pick a date within a year.')
    expect(validUntilProblem('2027-12-08', '2026-12-08')).toBeNull()
    expect(validUntilProblem('', '2026-12-08')).toMatch(/Pick the date/)
    expect(quoteDate('2027-01-07')).toBe('Thu 7 Jan 2027')
  })

  it('states his side, and never a gender', () => {
    expect(confirmCommitment('Aoife Byrne')).toBe(
      "If Aoife accepts, you've agreed to do this work for this price. Check it's right.",
    )
    expect(confirmCommitment(null)).toMatch(/^If your customer accepts/)
    const lines = [
      quoteCardLine('accepted', 'Aoife Byrne', 'Bathroom refit', 980000),
      quoteCardLine('declined', null, 'Bathroom refit', 980000),
      traderQuoteAnsweredLine('accepted', 'Aoife Byrne', at),
      traderQuoteAnsweredLine('maybe', null, at),
      acceptExplainer('Pat Sample Plumbing', '€9,800, VAT included'),
    ]
    expect(lines).toEqual([
      'Aoife Byrne accepted your quote for Bathroom refit: €9,800',
      'Your customer said no to your quote for Bathroom refit',
      'Aoife accepted the quote on 10 Dec at 09:12.',
      'Your customer answered the quote on 10 Dec at 09:12.',
      "Accepting tells Pat Sample Plumbing you'd like them to do this work for €9,800, VAT included. You'll agree a start date with them. The work is agreed between you and Pat Sample Plumbing.",
    ])
    for (const line of lines) expect(line).not.toMatch(/\b(she|her|he|his|him)\b/i)
  })

  it("words the customer's answer so a date never reads as the day of the work", () => {
    expect(quoteAnsweredLine('accepted', 'Pat Sample Plumbing', at)).toBe(
      'You accepted this quote on 10 Dec at 09:12.',
    )
    expect(quoteAnsweredLine('declined', 'Pat Sample Plumbing', at)).toBe(
      "On 10 Dec at 09:12 you told Pat Sample Plumbing you won't go ahead.",
    )
    expect(quoteAnsweredLine('later', 'Pat Sample Plumbing', at)).toBe(
      'You answered this quote on 10 Dec at 09:12.',
    )
    expect(quoteNextLine('accepted', 'Pat Sample Plumbing')).toMatch(/agree a start date/)
    expect(quoteNextLine('declined', 'Pat Sample Plumbing')).toBeNull()
    expect(deadQuoteLine('declined', 'Pat Sample Plumbing', at)).toBe(
      "On 10 Dec you told Pat Sample Plumbing you won't go ahead. Pat Sample Plumbing has your answer.",
    )
    expect(deadQuoteLine('x', 'Pat Sample Plumbing', at)).toBe(
      'You answered this quote on 10 Dec. Pat Sample Plumbing has your answer.',
    )
  })

  it('picks one chip per job: the quote, unless withdrawn; then the answer', () => {
    expect(jobChip('accepted', 'Wants a quote', true)).toEqual({
      label: 'Quote accepted',
      tone: 'filled',
    })
    expect(jobChip('viewed', 'Wants a quote', true)).toEqual({
      label: 'Quote viewed',
      tone: 'muted',
    })
    expect(jobChip('brand_new', null, false)).toEqual({ label: 'Quote updated', tone: 'muted' })
    expect(jobChip('withdrawn', 'Wants a quote', true)).toEqual({
      label: 'Wants a quote',
      tone: 'filled',
    })
    expect(jobChip('withdrawn', null, false)).toBeNull()
    expect(jobChip(null, null, false)).toBeNull()
  })
})
