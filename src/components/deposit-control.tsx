import { useId } from 'react'
import { PercentSlider } from '@/components/percent-slider'
import type { EstimateOptionItem } from '@/lib/estimate'
import {
  DEPOSIT_MAX,
  DEPOSIT_STEP,
  effectiveRule,
  formatAmount,
  previewDeposit,
  sliderShown,
  type DepositDraft,
} from '@/lib/deposit'

/*
 * The deposit on a three-options estimate (round 16): "A percentage" (a slider, 0 to 100 in
 * steps of 5, 10 to start) with the deposit in euro for each option as it moves, or "The cost of
 * materials" (offered only when the estimate is priced in detail with materials above zero).
 */
export function DepositControl({
  draft,
  onChange,
  items,
  materialsCents,
}: {
  draft: DepositDraft
  onChange: (draft: DepositDraft) => void
  items: readonly EstimateOptionItem[]
  /** The detailed costing's materials, or null (single price, or none entered). */
  materialsCents: number | null
}) {
  const id = useId()
  const materialsOffered = materialsCents !== null && materialsCents > 0
  const rule = effectiveRule(draft, materialsCents)
  const amounts = items.map((i) => ({
    name: i.name,
    cents: previewDeposit(rule, i.priceCents, materialsCents),
  }))
  const amountsText = amounts.map((a) => `${a.name} ${formatAmount(a.cents)}`).join(' · ')
  return (
    <fieldset className="border-rule mt-3 flex flex-col gap-3 border-t pt-3">
      <legend className="sr-only">Deposit</legend>
      <p aria-hidden="true" className="text-base font-medium">
        Deposit
      </p>
      {materialsOffered && (
        <div className="flex flex-col gap-1">
          {(
            [
              ['percent', 'A percentage'],
              ['materials', 'The cost of materials'],
            ] as const
          ).map(([mode, text]) => (
            <label key={mode} className="flex min-h-12 cursor-pointer items-center gap-3">
              <input
                type="radio"
                name={`${id}-mode`}
                className="size-5"
                checked={rule.mode === mode}
                onChange={() => onChange({ ...draft, mode })}
              />
              <span>{text}</span>
            </label>
          ))}
        </div>
      )}
      {rule.mode === 'percent' ? (
        <>
          <PercentSlider
            label={
              materialsOffered
                ? 'Percentage of the option chosen'
                : 'A percentage of the option chosen'
            }
            value={rule.pct}
            max={DEPOSIT_MAX}
            step={DEPOSIT_STEP}
            shown={sliderShown(rule.pct)}
            valueText={rule.pct === 0 ? 'No deposit' : `${rule.pct} percent: ${amountsText}`}
            onChange={(pct) => onChange({ mode: 'percent', pct })}
          />
          <output aria-live="polite" className="block text-sm">
            {rule.pct === 0
              ? 'No deposit. Your customer is asked only to agree a start date.'
              : `Deposit: ${amountsText}`}
          </output>
        </>
      ) : (
        <p className="text-sm">
          Deposit: {formatAmount(materialsCents ?? 0)} on whichever option is chosen. Your customer
          sees the amount, not the word materials.
        </p>
      )}
    </fieldset>
  )
}
