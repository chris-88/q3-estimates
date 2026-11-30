import { describe, expect, it } from 'vitest'
import { numbersInNotes, statedInNotes } from './numbers.ts'

describe('numbers the notes state', () => {
  it.each([
    ['I reckon about twelve hundred in materials and five days.', [1200, 5]],
    ['Two and a half grand all in, maybe three days.', [2500, 3]],
    ['a grand for the lot', [1000]],
    ['call it half a day for prep', [0.5]],
    ['one and a half days', [1.5]],
    ['a day and a half', [1.5]],
    ['about 1.2k on materials', [1200]],
    ['€4,000 all in', [4000]],
    ['materials 1,200.50', [1200.5]],
    ['four thousand five hundred', [4500]],
    ['two hundred and fifty', [250]],
    ['twenty five hundred', [2500]],
    ['2 grand', [2000]],
    ['3 hundred for skips', [300]],
    ['a hundred for the skip', [100]],
    ['twenty-five metres', [25]],
    ['2.5 days', [2.5]],
  ])('%s', (notes, expected) => {
    const values = numbersInNotes(notes)
    for (const v of expected) expect(values).toContain(v)
  })

  it('reads every figure in a dictated note', () => {
    expect(
      numbersInNotes('Labour about four fifty. Materials eight hundred. Two days, maybe three.'),
    ).toEqual(expect.arrayContaining([4, 50, 800, 2, 3]))
  })

  it.each([
    // Ambiguous or vague: the model's figure must be dropped.
    [1250, 'twelve fifty for the lot'],
    [1250, 'materials twelve fifty'],
    [450, 'Labour about four fifty'],
    [300, 'a few hundred in materials'],
    [2, 'a couple of days'],
    [4000, 'no price discussed yet'],
    [3712.5, 'three days, materials unknown'],
    [100, 'hundred percent sure'],
    [1500, 'fifteen days'],
  ])('rejects %s from "%s"', (value, notes) => {
    expect(statedInNotes(value, notes)).toBe(false)
  })

  it.each([
    [1200, 'about twelve hundred'],
    [5, 'five days'],
    [2500, 'two and a half grand'],
    [1000, 'a grand'],
    [0.5, 'half a day'],
    [4000, 'four k'],
    [4000, 'call it 4k'],
  ])('accepts %s from "%s"', (value, notes) => {
    expect(statedInNotes(value, notes)).toBe(true)
  })
})
