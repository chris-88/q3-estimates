import { useId, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import type { FieldErrors, UseFormRegister } from 'react-hook-form'
import { FormField } from '@/components/form-field'
import { RangeSlider } from '@/components/range-slider'
import { Stepper } from '@/components/stepper'
import { TAX_MODES, eurosToCents, parsePercent, type BusinessFormValues } from '@/lib/business'
import { formatEuro, formatEuroRange, formatEuroWhole, taxLabel } from '@/lib/pricing'
import { isKnown } from '@/lib/tolerant'
import {
  MAX_DAYS_A_MONTH,
  MAX_WEEKS_OFF,
  MIN_DAYS_A_MONTH,
  MIN_WEEKS_OFF,
  EXAMPLE_JOB_CENTS,
  exampleRange,
  yearFigures,
} from '@/lib/worked-figures'

/*
 * The trader's usual pricing. "Your year" comes first, as the answer, and moves as he types; the
 * inputs below are what he can change, each with its yearly figure beside it. Every figure is
 * worked out on labour alone (src/lib/worked-figures.ts) by the same formula as an estimate. The
 * days a month and weeks off are for planning only and never change an estimate's price.
 */

const TAX_CHOICES = [
  { value: 'none', label: 'None' },
  { value: 'included', label: 'Included' },
  { value: 'plus', label: 'Plus VAT' },
] as const

/** Whole euro for the yearly lines: "€144,000". */
const euro = (cents: number) => formatEuro(Math.round(cents / 100) * 100).replace(/\.00$/, '')

const parseOrNull = (text: string, parse: (t: string) => number | null) =>
  text.trim() === '' ? null : parse(text.trim())

function Yearly({ cents, suffix = 'a year' }: { cents: number | null; suffix?: string }) {
  if (cents === null) return null
  return (
    <span className="text-sm tabular-nums">
      <span className="font-medium">{euro(cents)}</span> {suffix}
    </span>
  )
}

export function PricingSection({
  id,
  register,
  errors,
  taxMode,
  values,
  onRange,
  onPlanDays,
  onPlanWeeks,
}: {
  id: string
  register: UseFormRegister<BusinessFormValues>
  errors: FieldErrors<BusinessFormValues>
  taxMode: string
  values: {
    dailyRate: string
    companyCostPct: string
    profitPct: string
    rangePct: string
    taxRate: string
    includedRate: string
    planDays: number
    planWeeks: number
  }
  onRange: (value: number) => void
  onPlanDays: (value: number) => void
  onPlanWeeks: (value: number) => void
}) {
  const local = useId()
  const [timeOffOpen, setTimeOffOpen] = useState(values.planWeeks > 0)
  const daily = parseOrNull(values.dailyRate, eurosToCents)
  const costs = parseOrNull(values.companyCostPct, parsePercent)
  const profit = parseOrNull(values.profitPct, parsePercent)
  const figures = yearFigures({
    dailyRateCents: daily,
    companyCostPct: costs !== null && costs <= 100 ? costs : null,
    profitPct: profit !== null && profit < 100 ? profit : null,
    plan: { daysPerMonth: values.planDays, weeksOff: values.planWeeks },
  })
  const range = parseOrNull(values.rangePct, parsePercent)
  // With "VAT included" the example shows VAT added, from the library (round 11b).
  const includedRate = parseOrNull(values.includedRate, parsePercent)
  const exampleTax = taxMode === 'included' ? { mode: 'included', ratePct: includedRate } : null
  const example = exampleRange(range ?? 10, exampleTax)
  const label = taxLabel(taxMode, parseOrNull(values.taxRate, parsePercent))
  const weeks = values.planWeeks
  const timeOffText =
    weeks === 0 ? 'Time off: none' : `Time off: ${weeks} ${weeks === 1 ? 'week' : 'weeks'}`
  const basis =
    daily === null
      ? null
      : `At ${euro(daily)} a day, ${values.planDays} ${values.planDays === 1 ? 'day' : 'days'} a month${
          weeks > 0 ? `, ${weeks} ${weeks === 1 ? 'week' : 'weeks'} off` : ''
        }:`

  return (
    <section aria-labelledby={`${id}-defaults`} className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h2 id={`${id}-defaults`} className="text-title font-medium">
          Your usual pricing
        </h2>
        <p className="text-muted-foreground text-sm">
          Fills in each new estimate; customers never see it. Needed to send: your VAT choice, and
          running costs and profit when you work the price out from days.
        </p>
      </div>

      <section
        aria-labelledby={`${id}-year`}
        aria-live="polite"
        className="border-primary flex flex-col gap-1.5 rounded-md border p-4"
      >
        <h3 id={`${id}-year`} className="font-medium">
          Your year
        </h3>
        {figures && basis ? (
          <>
            <p className="text-muted-foreground text-sm">{basis}</p>
            <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 tabular-nums">
              <dt>You pay yourself</dt>
              <dd className="text-right">{euro(figures.yearPayCents)}</dd>
              {figures.runningCostsCents !== null && (
                <>
                  <dt>Set aside to run the business</dt>
                  <dd className="text-right">{euro(figures.runningCostsCents)}</dd>
                </>
              )}
              {figures.profitCents !== null && (
                <>
                  <dt>The business keeps as profit</dt>
                  <dd className="text-right">{euro(figures.profitCents)}</dd>
                </>
              )}
              {figures.chargedCents !== null && (
                <>
                  <dt className="border-rule border-t pt-1 font-medium">Your work brings in</dt>
                  <dd className="border-rule border-t pt-1 text-right font-medium">
                    {euro(figures.chargedCents)}
                  </dd>
                </>
              )}
            </dl>
            <p className="text-muted-foreground text-xs">
              Your labour only, before tax; materials add to it. A guide for planning.
            </p>
          </>
        ) : (
          <p className="text-muted-foreground text-sm">
            Put in your daily pay below to see what your year adds up to.
          </p>
        )}
      </section>

      <div className="flex flex-col gap-2">
        <FormField
          id={`${id}-daily`}
          label="Your daily pay (€)"
          hint="For a day's work, before running costs and profit."
          inputMode="decimal"
          className="w-32"
          error={errors.dailyRate?.message}
          after={<Yearly cents={figures?.yearPayCents ?? null} />}
          {...register('dailyRate')}
        />
        <Stepper
          id={`${local}-days`}
          label="Days a month"
          unit="days a month"
          value={values.planDays}
          min={MIN_DAYS_A_MONTH}
          max={MAX_DAYS_A_MONTH}
          onChange={onPlanDays}
        />
        <button
          type="button"
          aria-expanded={timeOffOpen}
          aria-controls={`${local}-timeoff`}
          onClick={() => setTimeOffOpen(!timeOffOpen)}
          className="text-muted-foreground flex min-h-12 items-center gap-1 self-start underline-offset-4 hover:underline"
        >
          {timeOffText}
          {weeks > 0 && figures ? ` (${euro(figures.timeOffCents)} less pay)` : ''}
          <ChevronDown
            aria-hidden="true"
            className={timeOffOpen ? 'size-4 rotate-180' : 'size-4'}
          />
        </button>
        {timeOffOpen && (
          <div id={`${local}-timeoff`}>
            <Stepper
              id={`${local}-weeks`}
              label="Weeks off a year"
              unit="weeks off a year"
              value={values.planWeeks}
              min={MIN_WEEKS_OFF}
              max={MAX_WEEKS_OFF}
              onChange={onPlanWeeks}
            />
          </div>
        )}
      </div>

      <FormField
        id={`${id}-costs`}
        label="Running costs (%)"
        hint="Van, insurance, phones, tools."
        inputMode="decimal"
        className="w-24"
        error={errors.companyCostPct?.message}
        after={<Yearly cents={figures?.runningCostsCents ?? null} />}
        {...register('companyCostPct')}
      />

      <FormField
        id={`${id}-profit`}
        label="Profit (%)"
        hint="The share of every job's price that is profit: at 20%, €20 in every €100."
        inputMode="decimal"
        className="w-24"
        error={errors.profitPct?.message}
        after={<Yearly cents={figures?.profitCents ?? null} />}
        {...register('profitPct')}
      />

      <RangeSlider value={range} onChange={onRange} tax={exampleTax} />

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-base font-medium">VAT</legend>
        {!isKnown(TAX_MODES, taxMode) && (
          <p className="text-muted-foreground text-sm">
            This was set by a newer version of Q3 Estimates. Reload the app to change it here.
          </p>
        )}
        <div className="grid grid-cols-3 gap-2">
          {TAX_CHOICES.map((choice) => (
            <label
              key={choice.value}
              className="border-input has-checked:border-primary has-checked:bg-soft flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-md border px-2 text-center font-medium"
            >
              <input
                type="radio"
                value={choice.value}
                className="size-5 shrink-0"
                {...register('taxMode')}
              />
              {choice.label}
            </label>
          ))}
        </div>
        {taxMode === 'included' && (
          <FormField
            id={`${id}-vat-included`}
            label="VAT rate (%)"
            hint="VAT at this rate is added to a price the app works out. Check the rate for your work with your accountant."
            inputMode="decimal"
            className="w-24"
            error={errors.includedRate?.message}
            {...register('includedRate')}
          />
        )}
        {taxMode === 'plus' && (
          <FormField
            id={`${id}-vat`}
            label="VAT rate (%)"
            hint="The rate you charge on this work."
            inputMode="decimal"
            className="w-24"
            error={errors.taxRate?.message}
            {...register('taxRate')}
          />
        )}
        {label.ok && example && (
          <p className="bg-soft rounded-md p-3 text-sm">
            {example.vatAdded
              ? `A job that works out at ${formatEuroWhole(EXAMPLE_JOB_CENTS)} before VAT: your customer sees `
              : 'Your customer sees: '}
            <span className="font-medium">
              {formatEuroRange(example.lowerCents, example.upperCents)}, {label.label}
            </span>
          </p>
        )}
      </fieldset>
    </section>
  )
}
