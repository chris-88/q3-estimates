// The numbers a trader's notes state, as values, so a figure the model proposes can be checked
// against them. Phone dictation writes many numbers as words, so both are read:
//   digits       "1,200", "€1,200.50", "2.5", "1.2k", "4k", "2 grand", "3 hundred"
//   words        "five", "twelve hundred", "four thousand five hundred", "two hundred and fifty",
//                "a grand", "a hundred", "one and a half", "two and a half grand", "half a day",
//                "a day and a half" (1.5)
// Deliberately not read, so the model's guess is dropped for the trader to type:
//   "twelve fifty" (1,250 or €12.50?) yields 12 and 50 only; "a few hundred", "a couple of days".
// Pure: no I/O.

const UNITS: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
}
const TENS: Record<string, number> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
}
const THOUSAND = new Set(['thousand', 'grand', 'k'])

// A sentence or clause break stops a number: "eight hundred. Two days" is 800 and 2.
type Token = { word: string } | { num: number } | { brk: true }

function tokens(notes: string): Token[] {
  const text = notes
    .toLowerCase()
    .replace(/(\d),(?=\d{3}\b)/g, '$1') // 1,200 -> 1200
    .replace(/(\d)\s*k\b/g, '$1 k') // 1.2k -> 1.2 k
    .replace(/-/g, ' ') // twenty-five
  const out: Token[] = []
  for (const m of text.matchAll(/\d+(?:\.\d+)?|[a-z]+|[.,;:!?]/g)) {
    const t = m[0]
    if (/^\d/.test(t)) out.push({ num: Number(t) })
    else if (/^[a-z]/.test(t)) out.push({ word: t })
    else out.push({ brk: true })
  }
  return out
}

const word = (t: Token | undefined) => (t && 'word' in t ? t.word : null)
const isNumberWord = (w: string | null) =>
  w !== null && (w in UNITS || w in TENS || w === 'hundred' || THOUSAND.has(w))

/** Every value the notes state. */
export function numbersInNotes(notes: string): number[] {
  const ts = tokens(notes)
  const values: number[] = []
  let i = 0
  while (i < ts.length) {
    const t = ts[i] as Token
    // "half a/an <unit>" -> 0.5
    if (word(t) === 'half' && (word(ts[i + 1]) === 'a' || word(ts[i + 1]) === 'an')) {
      values.push(0.5)
      i += 2
      continue
    }
    // "a/an <noun> and a half" -> 1.5 ("a day and a half")
    if (
      (word(t) === 'a' || word(t) === 'an') &&
      word(ts[i + 2]) === 'and' &&
      word(ts[i + 3]) === 'a' &&
      word(ts[i + 4]) === 'half' &&
      !isNumberWord(word(ts[i + 1]))
    ) {
      values.push(1.5)
      i += 5
      continue
    }
    const start = i
    let total = 0
    let current = 0
    let seen = false // a real quantity has been read ("hundred" alone is not one)
    // What came last: a quantity word may only follow certain others ("twelve fifty" stops).
    let last: 'none' | 'unit' | 'teen' | 'tens' | 'digit' | 'hundred' | 'thousand' | 'and' = 'none'
    if ('num' in t) {
      current = t.num
      seen = true
      last = 'digit'
      i += 1
    } else if (
      (word(t) === 'a' || word(t) === 'an') &&
      (word(ts[i + 1]) === 'hundred' || THOUSAND.has(word(ts[i + 1]) ?? ''))
    ) {
      current = 1
      seen = true
      last = 'unit'
      i += 1
    }
    for (; i < ts.length; i += 1) {
      const w = word(ts[i])
      if (w === null) break
      const unit = UNITS[w]
      if (unit !== undefined && unit < 10) {
        if (!['none', 'tens', 'hundred', 'thousand', 'and'].includes(last)) break
        current += unit
        last = 'unit'
      } else if (unit !== undefined) {
        if (!['none', 'hundred', 'thousand', 'and'].includes(last)) break
        current += unit
        last = 'teen'
      } else if (TENS[w] !== undefined) {
        if (!['none', 'hundred', 'thousand', 'and'].includes(last)) break
        current += TENS[w]!
        last = 'tens'
      } else if (w === 'hundred') {
        if (!seen || !['unit', 'teen', 'tens', 'digit'].includes(last) || current >= 100) break
        current *= 100
        last = 'hundred'
      } else if (THOUSAND.has(w)) {
        if (!seen || last === 'thousand' || last === 'and') break
        total += current * 1000
        current = 0
        last = 'thousand'
      } else if (w === 'and' && seen && word(ts[i + 1]) === 'a' && word(ts[i + 2]) === 'half') {
        // "one and a half", "two and a half grand"
        if (THOUSAND.has(word(ts[i + 3]) ?? '')) {
          total += (current + 0.5) * 1000
          current = 0
          i += 3
          last = 'thousand'
        } else {
          current += 0.5
          i += 2
          last = 'unit'
        }
      } else if (
        w === 'and' &&
        (last === 'hundred' || last === 'thousand') &&
        isNumberWord(word(ts[i + 1]))
      ) {
        last = 'and' // "two hundred and fifty"
      } else {
        break
      }
      if (unit !== undefined || TENS[w] !== undefined) seen = true
    }
    if (seen) values.push(total + current)
    if (i === start) i += 1
  }
  return values
}

/** Is this figure one the notes state (to the cent)? */
export function statedInNotes(value: number, notes: string): boolean {
  return numbersInNotes(notes).some((n) => Math.abs(n - value) < 0.005)
}
