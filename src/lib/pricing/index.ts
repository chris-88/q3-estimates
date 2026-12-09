// Public surface of the pricing engine. Pure TypeScript with relative `.ts` imports and no
// platform APIs, so the Deno functions import the same files (see docs/backend.md, "Shared code").
export {
  calculatePrice,
  FORMULA_VERSION,
  MAX_CENTS,
  MAX_COMPANY_COST_PCT,
  MAX_DAYS,
  MAX_OTHER_COSTS,
  RANGE_PRESETS,
  type Breakdown,
  type DetailedInput,
  type FormulaVersion,
  type LabourInput,
  type PriceError,
  type PriceErrorCode,
  type PriceInput,
  type PriceMode,
  type PriceQuote,
  type PriceResult,
  type SingleInput,
} from './price.ts'
export { ROUNDING_VERSION, roundRangeCents, type RoundingVersion } from './round.ts'
export {
  addedVatRate,
  DEFAULT_VAT_RATE_PCT,
  VAT_RULE_VERSION,
  vatOn,
  type PriceTax,
  type VatRuleVersion,
} from './vat.ts'
export { taxLabel, TAX_MODES, type TaxLabelResult, type TaxMode } from './tax.ts'
export { formatEuro, formatEuroRange, formatEuroWhole, formatMicros } from './format.ts'
export {
  DEFAULT_DEPOSIT_RULE,
  DEPOSIT_PCT,
  DEPOSIT_PCT_STEP,
  depositFor,
  PAYMENT_PLAN_VERSION,
  paymentPlan,
  PLAN_HOLD_BACK_PCT,
  PLAN_WEEKS_THRESHOLD,
  type PaymentPlan,
  type PlanLineKey,
  validDepositPct,
  type DepositRule,
  type OptionDeposit,
  OPTION_KEYS,
  OPTION_RULE_VERSION,
  OPTION_UPLIFT_PCT,
  optionPrices,
  type OptionKey,
  type OptionPrice,
  type OptionRuleVersion,
} from './options.ts'
