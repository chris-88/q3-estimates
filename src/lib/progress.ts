import { formatAmount } from '@/lib/deposit'
import { quoteDate } from '@/lib/quotes'
import { answeredDay } from '@/lib/responses'

/*
 * Deposit taken and start date (round 21, slice 3; vault `q3-estimates-three-options-brief`
 * v1.7.0). The tradesman marks the deposit taken and sets a start date; his Next line, the Home
 * chip and the customer's "What happens next" follow. Nothing here moves money or says how a
 * deposit was paid. Every date is the server's; the app only words it.
 */

export type JobProgress = {
  /** When he marked the deposit taken (a date or a timestamp), else null. */
  depositTakenOn: string | null
  /** The agreed start date, YYYY-MM-DD, else null. */
  startDate: string | null
}

export const NO_PROGRESS: JobProgress = { depositTakenOn: null, startDate: null }

const DAY = /^\d{4}-\d{2}-\d{2}$/

/** A start date read from the server: a plain day only, anything else reads as not set. */
export function readStartDate(value: unknown): string | null {
  return typeof value === 'string' && DAY.test(value.slice(0, 10)) ? value.slice(0, 10) : null
}

/** A deposit-taken stamp read from the server: a parseable date or timestamp, else null. */
export function readTakenOn(value: unknown): string | null {
  return typeof value === 'string' && !Number.isNaN(new Date(value).getTime()) ? value : null
}

/** "Mon 12 Jan": quoteDate without the year. */
export function shortDay(date: string): string {
  return quoteDate(date).replace(/ \d{4}$/, '')
}

/** "12 Jan". */
export function chipDay(date: string): string {
  return shortDay(date).replace(/^\S+ /, '')
}

/**
 * The tradesman's Next line once the deposit or the date is in (the brief): deposit outstanding
 * keeps the line he had; deposit taken (or none) and no date, "ring to agree a start date"; a
 * date with nothing outstanding, "Starts Mon 12 Jan". A date set while the deposit is still to
 * take says both.
 */
export function progressNextLine(
  before: string,
  hasDeposit: boolean,
  depositCents: number | null,
  progress: JobProgress,
): string {
  const owed = hasDeposit && progress.depositTakenOn === null
  if (progress.startDate === null)
    return hasDeposit && !owed ? 'Next: ring to agree a start date.' : before
  const starts = `Starts ${shortDay(progress.startDate)}`
  if (!owed) return `${starts}.`
  const amount = depositCents === null ? '' : ` (${formatAmount(depositCents)})`
  return `${starts}. Next: ring to take the deposit${amount}.`
}

/** Nothing left for him to ring about: Ring stays, but no longer filled. */
export function nothingOutstanding(hasDeposit: boolean, progress: JobProgress): boolean {
  return progress.startDate !== null && (!hasDeposit || progress.depositTakenOn !== null)
}

/** Home's chip for a chosen or accepted job: the date first, then the deposit, else null. */
export function progressChip(progress: JobProgress): string | null {
  if (progress.startDate !== null) return `Starts ${chipDay(progress.startDate)}`
  if (progress.depositTakenOn !== null) return 'Deposit taken'
  return null
}

/** His done lines on the job screen. */
export function depositTakenLine(depositCents: number | null, takenOn: string): string {
  const amount = depositCents === null ? 'Deposit' : `${formatAmount(depositCents)} deposit`
  return `${amount} taken ${answeredDay(takenOn)}.`
}

export function startDateLine(date: string): string {
  return `Start date: ${quoteDate(date)}.`
}

export function depositConfirm(depositCents: number | null): string {
  const amount = depositCents === null ? 'the deposit' : `the ${formatAmount(depositCents)} deposit`
  return `Mark ${amount} as taken? Your customer will see this.`
}

export const CUSTOMER_SEES = 'Your customer sees this on their quote link.'

/** Said where an updated quote is sent: the marks belong to the quote that was agreed. */
export const UPDATE_CLEARS =
  'An updated quote starts with no deposit taken and no start date. Mark them again once it is accepted.'

// ------------------------------------------------------------------------------------------
// The customer's "What happens next"
// ------------------------------------------------------------------------------------------

export type Step = { text: string; done: boolean }

/** "<Business> has marked your deposit of €1,000 as received on 9 Dec." */
export function depositReceivedStep(
  business: string,
  depositCents: number | null,
  takenOn: string,
): string {
  const amount = depositCents === null ? '' : ` of ${formatAmount(depositCents)}`
  return `${business} has marked your deposit${amount} as received on ${answeredDay(takenOn)}.`
}

/** "Start date: Mon 12 Jan 2027." */
export function startDateStep(date: string): string {
  return `Start date: ${quoteDate(date)}.`
}

/**
 * The steps from `nextSteps` with the deposit and the start date shown as done when he has
 * marked them. The deposit step is the one starting "Pay the" and naming the deposit; the date
 * step is "Agree a start date with them."; the others stay as they are.
 */
export function stepsWithProgress(
  steps: readonly string[],
  business: string,
  depositCents: number | null,
  progress: JobProgress,
): Step[] {
  return steps.map((text) => {
    if (progress.depositTakenOn !== null && /^Pay the (\d+% )?deposit/.test(text))
      return {
        text: depositReceivedStep(business, depositCents, progress.depositTakenOn),
        done: true,
      }
    if (progress.startDate !== null && text === 'Agree a start date with them.')
      return { text: startDateStep(progress.startDate), done: true }
    return { text, done: false }
  })
}
