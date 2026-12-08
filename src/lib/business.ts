import { z } from 'zod'
import { DEFAULT_VAT_RATE_PCT } from '@/lib/pricing'
import {
  DEFAULT_DAYS_A_MONTH,
  DEFAULT_WEEKS_OFF,
  MAX_DAYS_A_MONTH,
  MAX_WEEKS_OFF,
  MIN_DAYS_A_MONTH,
  MIN_WEEKS_OFF,
} from './worked-figures'
import { isKnown, openEnum, type Open } from './tolerant'

/*
 * The trader's business: what the database holds (`BusinessRow`), what the setup form edits
 * (`BusinessFormValues`, all strings as typed), and the conversions between them. Money is cents
 * in the database and euros on screen; percentages are numbers with at most two decimals.
 */

export const TAX_MODES = ['unset', 'none', 'included', 'plus'] as const
export type TaxMode = (typeof TAX_MODES)[number]

export const RANGE_PRESETS = ['5', '10', '15'] as const

// PostgREST returns numeric columns as JSON numbers, but a string is accepted too.
const numeric = z.union([z.number(), z.string().transform(Number)]).pipe(z.number().finite())

/** A row as read. Tolerant: unknown tax modes and extra columns pass through. */
export const businessRowSchema = z.object({
  owner_id: z.string(),
  name: z.string(),
  logo_path: z.string().nullable(),
  initials: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  daily_rate_cents: z.number().int().nullable(),
  company_cost_pct: numeric.nullable(),
  profit_pct: numeric.nullable(),
  range_pct: numeric.nullable(),
  tax_mode: openEnum(TAX_MODES),
  tax_rate_pct: numeric.nullable(),
  // Planning only (round 8): the year on the pricing screen. Never used to price an estimate.
  plan_days_per_month: z.number().int().nullable().optional(),
  plan_weeks_off: z.number().int().nullable().optional(),
  // Onboarding (round 9): null until the trader reaches Done; existing rows were backfilled.
  // Missing (an older server) reads as done, so nobody is sent back through setup.
  setup_done_at: z.string().nullable().optional(),
  // 'detailed' | 'single'; anything else reads as detailed.
  default_price_mode: z.string().nullable().optional(),
})
export type BusinessRow = z.infer<typeof businessRowSchema>

export const BUSINESS_COLUMNS =
  'owner_id, name, logo_path, initials, phone, email, daily_rate_cents, company_cost_pct, profit_pct, range_pct, tax_mode, tax_rate_pct, plan_days_per_month, plan_weeks_off, setup_done_at, default_price_mode'

/** Euros as typed ("300", "€300.50", "1,200") to whole cents, or null when it is not money. */
export function eurosToCents(input: string): number | null {
  let text = input.replace(/[€\s]/g, '')
  if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(text)) text = text.replace(/,/g, '')
  const match = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(text)
  if (!match) return null
  const whole = Number(match[1])
  const fraction = Number((match[2] ?? '').padEnd(2, '0'))
  return whole * 100 + fraction
}

export function centsToEuros(cents: number): string {
  const whole = Math.floor(cents / 100)
  const fraction = cents % 100
  return fraction === 0 ? String(whole) : `${whole}.${String(fraction).padStart(2, '0')}`
}

/** A percentage as typed ("20", "12.5%") to a number with at most two decimals, or null. */
export function parsePercent(input: string): number | null {
  const text = input.replace(/[%\s]/g, '')
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(text)) return null
  return Number(text)
}

export function initialsFrom(name: string): string {
  return name
    .split(/\s+/)
    .filter((word) => /^[\p{L}\p{N}]/u.test(word))
    .slice(0, 3)
    .map((word) => (word[0] ?? '').toUpperCase())
    .join('')
}

const optional = (check: (value: string) => boolean, message: string) =>
  z.string().refine((value) => value.trim() === '' || check(value.trim()), message)

const percentIn =
  (min: number, max: number, maxInclusive = true) =>
  (value: string) => {
    const n = parsePercent(value)
    return n !== null && n >= min && (maxInclusive ? n <= max : n < max)
  }

export const businessFormSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'Enter your business name.')
      .max(120, 'Keep the name to 120 characters or fewer.'),
    initials: optional(
      (v) => /^[\p{L}\p{N}&]{1,3}$/u.test(v),
      'Use up to three letters, like "JM".',
    ),
    phone: optional(
      (v) => /^\+?[\d\s()-]{6,20}$/.test(v),
      'Enter a phone number, like 087 123 4567.',
    ),
    email: optional(
      (v) => z.email().safeParse(v).success,
      'Enter an email address, like you@example.com.',
    ),
    dailyRate: optional((v) => {
      const cents = eurosToCents(v)
      return cents !== null && cents <= 10_000_000
    }, 'Enter an amount in euro, like 300.'),
    companyCostPct: optional(percentIn(0, 100), 'Enter a percentage from 0 to 100.'),
    profitPct: optional(percentIn(0, 100, false), 'Enter a percentage from 0 to 99.'),
    rangePct: optional(percentIn(0, 100), 'Enter a percentage from 0 to 100.'),
    taxMode: z.string(),
    taxRate: z.string(),
    /** The rate VAT is added at for "VAT included" (round 11b); blank or the default saves null. */
    includedRate: z.string(),
    planDays: z
      .number()
      .int()
      .min(MIN_DAYS_A_MONTH, 'Between 1 and 31 days.')
      .max(MAX_DAYS_A_MONTH, 'Between 1 and 31 days.'),
    planWeeks: z
      .number()
      .int()
      .min(MIN_WEEKS_OFF, 'Between 0 and 51 weeks.')
      .max(MAX_WEEKS_OFF, 'Between 0 and 51 weeks.'),
  })
  .superRefine((values, ctx) => {
    if (values.taxMode === 'included') {
      const text = values.includedRate.trim()
      const rate = parsePercent(text)
      if (text !== '' && (rate === null || rate <= 0 || rate > 100))
        ctx.addIssue({
          code: 'custom',
          path: ['includedRate'],
          message: `Enter a rate like ${DEFAULT_VAT_RATE_PCT}.`,
        })
      return
    }
    if (values.taxMode !== 'plus') return
    const rate = parsePercent(values.taxRate.trim())
    if (rate === null || rate <= 0 || rate > 100) {
      ctx.addIssue({
        code: 'custom',
        path: ['taxRate'],
        message: 'Enter the VAT rate you charge, like 13.5.',
      })
    }
  })

export type BusinessFormValues = z.input<typeof businessFormSchema>

export function emptyBusinessForm(): BusinessFormValues {
  return {
    name: '',
    initials: '',
    phone: '',
    email: '',
    dailyRate: '',
    companyCostPct: '',
    profitPct: '',
    rangePct: '',
    taxMode: 'unset',
    taxRate: '',
    includedRate: String(DEFAULT_VAT_RATE_PCT),
    planDays: DEFAULT_DAYS_A_MONTH,
    planWeeks: DEFAULT_WEEKS_OFF,
  }
}

export function rowToForm(row: BusinessRow): BusinessFormValues {
  const pct = (n: number | null) => (n === null ? '' : String(n))
  return {
    name: row.name,
    initials: row.initials ?? '',
    phone: row.phone ?? '',
    email: row.email ?? '',
    dailyRate: row.daily_rate_cents === null ? '' : centsToEuros(row.daily_rate_cents),
    companyCostPct: pct(row.company_cost_pct),
    profitPct: pct(row.profit_pct),
    rangePct: pct(row.range_pct),
    taxMode: row.tax_mode,
    // "Plus VAT" keeps its own typed rate (never prefilled); "VAT included" shows its rate, or
    // the default it is added at.
    taxRate: row.tax_mode === 'plus' ? pct(row.tax_rate_pct) : '',
    includedRate:
      row.tax_mode === 'included' && row.tax_rate_pct !== null
        ? String(row.tax_rate_pct)
        : String(DEFAULT_VAT_RATE_PCT),
    planDays: row.plan_days_per_month ?? DEFAULT_DAYS_A_MONTH,
    planWeeks: row.plan_weeks_off ?? DEFAULT_WEEKS_OFF,
  }
}

/** The columns a save writes (owner_id and logo_path are added by the caller). */
export type BusinessWrite = {
  name: string
  initials: string | null
  phone: string | null
  email: string | null
  daily_rate_cents: number | null
  company_cost_pct: number | null
  profit_pct: number | null
  range_pct: number | null
  /** Left out when the stored mode is one this version does not know, so it is kept. */
  tax_mode?: TaxMode
  tax_rate_pct?: number | null
  plan_days_per_month: number
  plan_weeks_off: number
}

/**
 * "VAT included" saves its rate with the mode; the default (or a blank box) saves null, so it
 * follows the library's DEFAULT_VAT_RATE_PCT, as `priceTax` expects.
 */
function includedRateToWrite(text: string): number | null {
  const rate = text.trim() === '' ? null : parsePercent(text.trim())
  return rate === null || rate === DEFAULT_VAT_RATE_PCT ? null : rate
}

/** Validated form values to the columns to write. Blank optional fields become null. */
export function formToWrite(values: BusinessFormValues): BusinessWrite {
  const text = (v: string) => (v.trim() === '' ? null : v.trim())
  const pct = (v: string) => (v.trim() === '' ? null : parsePercent(v.trim()))
  const write: BusinessWrite = {
    name: values.name.trim(),
    initials: text(values.initials)?.toUpperCase() ?? null,
    phone: text(values.phone),
    email: text(values.email),
    daily_rate_cents: values.dailyRate.trim() === '' ? null : eurosToCents(values.dailyRate),
    company_cost_pct: pct(values.companyCostPct),
    profit_pct: pct(values.profitPct),
    range_pct: pct(values.rangePct),
    plan_days_per_month: values.planDays,
    plan_weeks_off: values.planWeeks,
  }
  const mode: Open<TaxMode> = values.taxMode
  if (isKnown(TAX_MODES, mode)) {
    write.tax_mode = mode
    write.tax_rate_pct =
      mode === 'plus'
        ? pct(values.taxRate)
        : mode === 'included'
          ? includedRateToWrite(values.includedRate)
          : null
  }
  return write
}

export function taxLabel(mode: Open<TaxMode>, ratePct: number | null): string | null {
  switch (mode) {
    case 'none':
      return 'No VAT'
    case 'included':
      return 'VAT included'
    case 'plus':
      return ratePct === null ? 'Plus VAT' : `Plus VAT at ${ratePct}%`
    case 'unset':
      return null
    default:
      return null
  }
}
