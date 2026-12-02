import type { FieldErrors, UseFormRegister } from 'react-hook-form'
import { FormField } from '@/components/form-field'
import { RangeSlider } from '@/components/range-slider'
import { TAX_MODES, eurosToCents, parsePercent, type BusinessFormValues } from '@/lib/business'
import { formatEuro, formatEuroRange, taxLabel } from '@/lib/pricing'
import { isKnown } from '@/lib/tolerant'
import { DAYS_A_MONTH, MONTHS_A_YEAR, exampleRange, yearFigures } from '@/lib/worked-figures'

/*
 * The trader's usual pricing, with what each figure adds up to as he types. Every figure is
 * worked out by the pricing library on labour alone (src/lib/worked-figures.ts), so it matches
 * what an estimate would produce. A guide, before tax.
 */

const TAX_CHOICES = [
  { value: 'none', label: 'None' },
  { value: 'included', label: 'Included' },
  { value: 'plus', label: 'Plus VAT' },
] as const

/** Whole euro for the yearly lines: "€144,000". */
const euro = (cents: number) => formatEuro(cents).replace(/\.00$/, '')

const parseOrNull = (text: string, parse: (t: string) => number | null) =>
  text.trim() === '' ? null : parse(text.trim())

export function PricingSection({
  id,
  register,
  errors,
  taxMode,
  values,
  onRange,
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
  }
  onRange: (value: number) => void
}) {
  const daily = parseOrNull(values.dailyRate, eurosToCents)
  const costs = parseOrNull(values.companyCostPct, parsePercent)
  const profit = parseOrNull(values.profitPct, parsePercent)
  const usableProfit = profit !== null && profit < 100 ? profit : null
  const figures = yearFigures({
    dailyRateCents: daily,
    companyCostPct: costs !== null && costs <= 100 ? costs : null,
    profitPct: usableProfit,
  })
  const range = parseOrNull(values.rangePct, parsePercent)
  const example = exampleRange(range ?? 10)
  const label = taxLabel(taxMode, parseOrNull(values.taxRate, parsePercent))

  return (
    <section aria-labelledby={`${id}-defaults`} className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h2 id={`${id}-defaults`} className="text-title font-medium">
          Your usual pricing
        </h2>
        <p className="text-muted-foreground text-sm">
          Optional. Fills in each new estimate; customers never see it.
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <FormField
          id={`${id}-daily`}
          label="Your daily pay (€)"
          hint="What you pay yourself for a day, before running costs and profit."
          inputMode="decimal"
          className="w-40"
          error={errors.dailyRate?.message}
          {...register('dailyRate')}
        />
        {figures && (
          <output htmlFor={`${id}-daily`} className="bg-soft block rounded-md p-3 text-sm">
            {euro(figures.monthPayCents)} a month ({DAYS_A_MONTH} days),{' '}
            <span className="font-medium">{euro(figures.yearPayCents)} a year</span> (
            {MONTHS_A_YEAR} months). Holidays are not taken out: a month off is{' '}
            {euro(figures.monthPayCents)} less.
          </output>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <FormField
          id={`${id}-costs`}
          label="Running costs (%)"
          hint="Van, insurance, phones, tools: added on top of your pay and materials."
          inputMode="decimal"
          className="w-28"
          error={errors.companyCostPct?.message}
          {...register('companyCostPct')}
        />
        {figures?.runningCostsCents != null && (
          <output htmlFor={`${id}-costs`} className="bg-soft block rounded-md p-3 text-sm">
            Gives you <span className="font-medium">{euro(figures.runningCostsCents)} a year</span>{' '}
            for the van, insurance, phones, tools and the rest.
          </output>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <FormField
          id={`${id}-profit`}
          label="Profit (%)"
          hint="The share of every job's price that is profit: at 20%, €20 in every €100."
          inputMode="decimal"
          className="w-28"
          error={errors.profitPct?.message}
          {...register('profitPct')}
        />
        {figures?.profitCents != null && (
          <output htmlFor={`${id}-profit`} className="bg-soft block rounded-md p-3 text-sm">
            <span className="font-medium">{euro(figures.profitCents)} profit a year.</span>
          </output>
        )}
      </div>

      {figures?.chargedCents != null &&
        figures.runningCostsCents != null &&
        figures.profitCents != null && (
          <section
            aria-labelledby={`${id}-year`}
            className="border-primary flex flex-col gap-2 rounded-md border p-4"
          >
            <h3 id={`${id}-year`} className="font-medium">
              Your year
            </h3>
            <p className="text-sm">
              At {euro(daily ?? 0)} a day, {DAYS_A_MONTH} days a month, {MONTHS_A_YEAR} months a
              year:
            </p>
            <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 tabular-nums">
              <dt>You take home in pay</dt>
              <dd className="text-right">{euro(figures.yearPayCents)}</dd>
              <dt>Set aside to run the business</dt>
              <dd className="text-right">{euro(figures.runningCostsCents)}</dd>
              <dt>The business keeps as profit</dt>
              <dd className="text-right">{euro(figures.profitCents)}</dd>
              <dt className="border-rule border-t pt-1 font-medium">Your work brings in</dt>
              <dd className="border-rule border-t pt-1 text-right font-medium">
                {euro(figures.chargedCents)}
              </dd>
            </dl>
            <p className="text-sm">
              Get the day rate and these two numbers right, and a full year of work pays you, runs
              the business and leaves a profit.
            </p>
            <p className="text-muted-foreground text-xs">
              Your labour only, before tax: materials add to it. A guide, not accounts.
            </p>
          </section>
        )}

      <RangeSlider value={range} onChange={onRange} />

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
        {taxMode === 'plus' && (
          <FormField
            id={`${id}-vat`}
            label="VAT rate (%)"
            hint="The rate you charge on this work."
            inputMode="decimal"
            className="w-28"
            error={errors.taxRate?.message}
            {...register('taxRate')}
          />
        )}
        {label.ok && example && (
          <p className="bg-soft rounded-md p-3 text-sm">
            Your customer sees:{' '}
            <span className="font-medium">
              {formatEuroRange(example.lowerCents, example.upperCents)}, {label.label}
            </span>
          </p>
        )}
      </fieldset>
    </section>
  )
}
