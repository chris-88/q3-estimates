import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import {
  estimateKey,
  saveEstimateDraft,
  saveServerNotes,
  useEstimate,
  useEstimateWriting,
  useServerNotes,
} from '@/api/estimates'
import { useAutosave, type SaveStatus } from '@/api/use-autosave'
import { FormField } from '@/components/form-field'
import { AppLayout } from '@/components/layout'
import { DaysField, MoneyField, PercentField } from '@/components/number-fields'
import { Fold } from '@/components/fold'
import { ScopeList } from '@/components/scope-list'
import { ErrorBlock, LoadingBlock } from '@/components/states'
import { Button } from '@/components/ui/button'
import {
  activePriceInput,
  buildEstimateOptions,
  defaultOptionWords,
  canPublish,
  effectiveTax,
  priceTax,
  type Channel,
  type PricingState,
} from '@/lib/estimate'
import {
  editorForPublish,
  editorFromRow,
  editorToPatch,
  type EditorState,
} from '@/lib/editor-state'
import { missingText, priceErrorText } from '@/lib/estimate-row'
import { forgetFigures, readSavedNotes } from '@/lib/notes-store'
import type { Reading } from '@/lib/new-estimate'
import {
  DEFAULT_VAT_RATE_PCT,
  calculatePrice,
  formatEuro,
  formatEuroRange,
  taxLabel,
  type PriceTax,
} from '@/lib/pricing'
import { RangeSlider } from '@/components/range-slider'
import { OptionRows } from '@/components/option-words'
import { fittingsPrompt, withOptionsRange } from '@/lib/options'
import { DepositControl } from '@/components/deposit-control'
import { useEstimateOptions } from '@/api/options'
import { effectiveRule, keepDeposit, startingDeposit, type DepositDraft } from '@/lib/deposit'
import { JobLength } from '@/components/plan-view'
import { keepWeeks, keptWeeks, startingWeeks } from '@/lib/plan'
import { useUnsavedChanges } from '@/pwa'
import { asSent, senderIdentity } from '@/lib/sender'
import { useSender } from '@/session'

const READING_TEXT: Record<Reading, string> = {
  processed:
    'Here is what we read from your notes. Check each suggested line: tick it to keep it, change it, or remove it.',
  not_configured:
    'We could not read this automatically. Your notes are saved; fill in the scope below.',
  failed: 'We could not read this automatically. Your notes are saved; fill in the scope below.',
  allowance:
    'You have used your free automatic readings. Your notes are saved; fill in the scope below.',
}

function readingFrom(state: unknown): Reading | null {
  const reading = (state as { reading?: unknown } | null)?.reading
  return reading === 'processed' ||
    reading === 'not_configured' ||
    reading === 'failed' ||
    reading === 'allowance'
    ? reading
    : null
}

const CHANNELS = [
  { value: 'whatsapp', text: 'WhatsApp', hint: 'Opens WhatsApp with the link ready to send.' },
  { value: 'email', text: 'Email', hint: 'Opens your email app with the link ready to send.' },
  { value: 'share', text: 'Another way', hint: 'Text, Messenger or anything else on your phone.' },
] as const

const SAVE_TEXT: Record<SaveStatus, string> = {
  saved: 'Saved',
  pending: 'Saving soon…',
  saving: 'Saving…',
  retrying:
    'Not saved yet: no connection. Your changes are kept and will save when you are back online.',
}

/** "Based on (optional)", or "Based on (2)" once it holds lines. */
const foldLabel = (name: string, count: number) => `${name} (${count > 0 ? count : 'optional'})`

export function EstimateEditorPage() {
  const { id = '' } = useParams()
  const estimate = useEstimate(id)
  // Changes made just before leaving may still be on their way: open on them, not before them.
  // Only the opening waits. Once the editor is up its own saves must never take it off the screen:
  // that dropped the focus and the scroll position at every pause in typing.
  const writing = useEstimateWriting(id)
  const [openedId, setOpenedId] = useState(writing ? null : id)
  if (!writing && openedId !== id) setOpenedId(id)
  if (openedId !== id) {
    return (
      <AppLayout>
        <LoadingBlock label="Saving your last changes" />
      </AppLayout>
    )
  }
  if (estimate.isPending) {
    return (
      <AppLayout>
        <LoadingBlock label="Loading the estimate" />
      </AppLayout>
    )
  }
  if (estimate.isError) {
    return (
      <AppLayout>
        <ErrorBlock
          message="Could not load this estimate. Check your signal and try again."
          onRetry={() => void estimate.refetch()}
        />
      </AppLayout>
    )
  }
  if (estimate.data === null) {
    return (
      <AppLayout>
        <h1 className="text-section font-medium">Estimate not found</h1>
        <p className="text-muted-foreground">It may have been deleted.</p>
        <Link to="/home" className="inline-flex min-h-12 items-center underline">
          Back to home
        </Link>
      </AppLayout>
    )
  }
  return (
    <Editor
      key={estimate.data.id}
      initial={editorFromRow(estimate.data)}
      id={id}
      versionId={estimate.data.current_version_id}
    />
  )
}

function Editor({
  initial: opened,
  id,
  versionId,
}: {
  initial: EditorState
  id: string
  /** The version sent last, whose deposit rule a revision starts from (round 16). */
  versionId: string | null
}) {
  const sender = useSender()
  const house = sender.kind === 'house'
  const navigate = useNavigate()
  const location = useLocation()
  const queryClient = useQueryClient()
  // The row as it was when the editor opened. Each save refreshes the cached row, which would hand
  // down a new `initial`; only the first one counts.
  const [initial] = useState(opened)
  const [state, setState] = useState(initial)
  const [reading] = useState(() => readingFrom(location.state))
  const [figuresKey, setFiguresKey] = useState(0)
  const [localNotes, setLocalNotes] = useState(() => readSavedNotes(id))
  const serverNotes = useServerNotes(id)
  const [figuresHidden, setFiguresHidden] = useState(false)
  // The server's copy wins; the phone's copy covers a server without it or a dropped connection.
  const notes = {
    notes: serverNotes.data?.notes ?? localNotes?.notes ?? null,
    figures: figuresHidden ? null : (serverNotes.data?.figures ?? localNotes?.figures ?? null),
  }
  const missingRef = useRef<HTMLElement>(null)

  const save = useCallback(
    async (value: EditorState) => {
      await saveEstimateDraft(queryClient, id, editorToPatch(value))
      void queryClient.invalidateQueries({ queryKey: ['estimates'] })
    },
    [id, queryClient],
  )
  const autosave = useAutosave(save)
  useUnsavedChanges(autosave.dirty)

  const update = (change: (s: EditorState) => EditorState) => setState(change)
  // Every change after the first render is saved (debounced).
  const { change: queueSave } = autosave
  useEffect(() => {
    if (state !== initial) queueSave(state)
  }, [state, initial, queueSave])
  const setScope = (change: Partial<EditorState['scope']>) =>
    update((s) => ({ ...s, scope: { ...s.scope, ...change } }))
  const setPricing = (change: (p: PricingState) => PricingState) =>
    update((s) => ({ ...s, pricing: change(s.pricing) }))

  const identity = senderIdentity(sender)
  // Priced as publish will: a house member's estimate always as "VAT included" (asSent).
  // Round 15: a tradesman's estimate goes out with three options, so no ± range is needed (it
  // counts as 0 when unset, as publish does); Q3's own keep the range.
  const optionsMode = !house
  const forPublish = withOptionsRange(optionsMode, asSent(sender, editorForPublish(state)))
  const check = canPublish(forPublish, identity)
  const price = calculatePrice({
    ...activePriceInput(forPublish.pricing),
    tax: priceTax(forPublish, identity),
  })
  const tax = effectiveTax(forPublish, identity)
  const label = taxLabel(tax.mode, tax.ratePct)
  // Range and VAT already set (from the saved defaults or this estimate): one line with Change,
  // which opens the slider and the VAT choice in place. Either unset: open, as before.
  const [termsOpen, setTermsOpen] = useState(
    () => !((optionsMode || state.pricing.rangePct !== null) && label.ok),
  )
  // The three options at the worked-out price; the words are chosen on Check and send.
  const options =
    optionsMode && price.ok && price.quote.centralCents > 0
      ? buildEstimateOptions(price.quote.centralCents, defaultOptionWords(null), 'general')
      : null
  const { pricing } = state
  // Round 16: the deposit he sets on this estimate (kept on the phone until sent); a revision
  // starts from the rule the last version went out with, a new estimate from 10%.
  const storedOptions = useEstimateOptions(optionsMode && versionId !== null)
  const previousRule =
    (storedOptions.data ?? []).find((o) => o.versionId === versionId)?.depositRule ?? null
  const [depositDraft, setDepositDraft] = useState<DepositDraft | null>(null)
  const deposit = depositDraft ?? startingDeposit(id, previousRule)
  const materialsCents =
    pricing.mode === 'detailed' ? (pricing.detailed.materialsCents ?? null) : null
  // Round 19: how long the job will take (kept on the phone until sent, as the deposit is: the
  // estimates table has no column for it). A revision starts from the last version's length; a
  // detailed price prefills it from the labour days.
  const labourDays =
    pricing.mode === 'detailed' && pricing.detailed.labour.kind === 'days'
      ? pricing.detailed.labour.days
      : null
  const previousWeeks = (storedOptions.data ?? []).find((o) => o.versionId === versionId)?.jobWeeks
  const [weeksDraft, setWeeksDraft] = useState<{ weeks: number | null } | null>(null)
  const jobWeeks = weeksDraft ? weeksDraft.weeks : startingWeeks(id, previousWeeks, labourDays)
  const planned =
    options && price.ok
      ? buildEstimateOptions(price.quote.centralCents, defaultOptionWords(null), 'general', {
          rule: effectiveRule(deposit, materialsCents),
          materialsCents,
          jobWeeks,
        })
      : null
  const detailed = pricing.detailed
  const labour = detailed.labour

  async function goToSend() {
    if (!check.ok) {
      missingRef.current?.focus()
      missingRef.current?.scrollIntoView({ block: 'center' })
      return
    }
    const saved = await autosave.flush()
    if (!saved) return
    await queryClient.invalidateQueries({ queryKey: estimateKey(id) })
    void navigate(`/estimates/${id}/send`)
  }

  const figures = notes.figures
  const figureOffers = figures
    ? [
        figures.materialsCents !== null && {
          label: `Materials ${formatEuro(figures.materialsCents)}`,
          apply: () =>
            setPricing((p) => ({
              ...p,
              mode: 'detailed',
              detailed: { ...p.detailed, materialsCents: figures.materialsCents },
            })),
        },
        figures.days !== null && {
          label: `${figures.days} days`,
          apply: () =>
            setPricing((p) => ({
              ...p,
              mode: 'detailed',
              detailed: {
                ...p.detailed,
                labour: {
                  kind: 'days',
                  days: figures.days,
                  dailyRateCents:
                    p.detailed.labour.kind === 'days' ? p.detailed.labour.dailyRateCents : null,
                },
              },
            })),
        },
        figures.labourCents !== null && {
          label: `Labour ${formatEuro(figures.labourCents)}`,
          apply: () =>
            setPricing((p) => ({
              ...p,
              mode: 'detailed',
              detailed: {
                ...p.detailed,
                labour: { kind: 'total', totalCents: figures.labourCents },
              },
            })),
        },
        figures.statedTotalCents !== null && {
          label: `Price ${formatEuro(figures.statedTotalCents)}`,
          apply: () =>
            setPricing((p) => ({
              ...p,
              mode: 'single',
              single: { centralCents: figures.statedTotalCents },
            })),
        },
      ].filter((offer): offer is { label: string; apply: () => void } => Boolean(offer))
    : []

  const setChannel = (channel: Channel) => update((s) => ({ ...s, channel }))

  return (
    <AppLayout>
      <div className="flex flex-col gap-1 pt-2">
        <h1 className="text-section font-medium">Check the estimate</h1>
        <output aria-live="polite" className="text-muted-foreground block text-sm">
          {SAVE_TEXT[autosave.status]}
        </output>
      </div>

      {reading && (
        <output
          className={
            reading === 'processed'
              ? 'bg-soft rounded-md p-3'
              : 'border-primary rounded-md border p-3'
          }
        >
          {READING_TEXT[reading]}
        </output>
      )}

      {notes.notes && (
        <details className="border-rule rounded-md border">
          <summary className="flex min-h-12 cursor-pointer items-center px-3 font-medium">
            Your notes
          </summary>
          <div className="flex flex-col gap-2 px-3 pb-3">
            <p className="whitespace-pre-wrap">{notes.notes}</p>
          </div>
        </details>
      )}

      <section aria-labelledby="job-heading" className="flex flex-col gap-4">
        <h2 id="job-heading" className="text-title font-medium">
          The job
        </h2>
        <FormField
          id="job-title"
          label="Job title"
          hint="What the customer sees at the top, like Bathroom refit."
          maxLength={120}
          value={state.scope.title ?? ''}
          onChange={(event) => setScope({ title: event.target.value })}
        />
        <FormField
          id="customer-name"
          label="Customer name"
          hint="For your list only; the customer page does not show it."
          maxLength={120}
          autoComplete="off"
          value={state.customerName}
          onChange={(event) => update((s) => ({ ...s, customerName: event.target.value }))}
        />
        <FormField
          id="job-address"
          label="Where"
          hint="For your list only."
          maxLength={300}
          value={state.scope.jobAddress ?? ''}
          onChange={(event) => setScope({ jobAddress: event.target.value })}
        />
      </section>

      <section aria-labelledby="scope-heading" className="flex flex-col gap-6">
        <h2 id="scope-heading" className="text-title font-medium">
          The work
        </h2>
        <ScopeList
          title="What's included"
          items={state.scope.inclusions}
          addLabel="Add a line, like Strip out the old suite"
          onChange={(inclusions) => setScope({ inclusions })}
        />
        <ScopeList
          title="Not included"
          items={state.scope.exclusions}
          addLabel="Add a line, like Supply of tiles"
          onChange={(exclusions) =>
            setScope({
              exclusions,
              exclusionsNoneSpecified: exclusions.some((i) => i.confirmed)
                ? false
                : state.scope.exclusionsNoneSpecified,
            })
          }
        >
          {!state.scope.exclusions.some((i) => i.confirmed) && (
            <label className="flex min-h-12 cursor-pointer items-center gap-3">
              <input
                type="checkbox"
                className="size-5"
                checked={state.scope.exclusionsNoneSpecified}
                onChange={(event) => setScope({ exclusionsNoneSpecified: event.target.checked })}
              />
              <span>None specified</span>
            </label>
          )}
        </ScopeList>
        {/* The optional lists fold to one line each (UX review 6, finding 3). */}
        <Fold
          label={foldLabel('Based on', state.scope.assumptions.length)}
          startOpen={state.scope.assumptions.length > 0}
        >
          <ScopeList
            title="Based on"
            hideTitle
            hint="Assumptions the price depends on."
            items={state.scope.assumptions}
            addLabel="Add a line, like Walls are sound"
            onChange={(assumptions) => setScope({ assumptions })}
          />
        </Fold>
        <Fold
          label={foldLabel('The customer supplies', state.scope.customerSupplied.length)}
          startOpen={state.scope.customerSupplied.length > 0}
        >
          <ScopeList
            title="The customer supplies"
            hideTitle
            items={state.scope.customerSupplied}
            addLabel="Add a line, like Tiles and grout"
            onChange={(customerSupplied) => setScope({ customerSupplied })}
          />
        </Fold>
        {state.scope.reviewFlags.length > 0 && (
          <section
            aria-labelledby="flags-heading"
            className="bg-soft flex flex-col gap-2 rounded-md p-3"
          >
            <h3 id="flags-heading" className="font-medium">
              Worth checking (only you see these)
            </h3>
            <ul className="flex flex-col gap-1 pl-5">
              {state.scope.reviewFlags.map((flag, index) => (
                <li key={index} className="list-disc">
                  {flag}
                </li>
              ))}
            </ul>
          </section>
        )}
      </section>

      <section aria-labelledby="price-heading" className="flex flex-col gap-5">
        <h2 id="price-heading" className="text-title font-medium">
          The price
        </h2>

        {figureOffers.length > 0 && (
          <div className="bg-soft flex flex-col gap-2 rounded-md p-3">
            <p className="text-sm">Figures from your notes. Use one only if it is right:</p>
            <div className="flex flex-wrap gap-2">
              {figureOffers.map((offer) => (
                <Button
                  key={offer.label}
                  type="button"
                  variant="outline"
                  className="h-12 px-3"
                  onClick={() => {
                    offer.apply()
                    setFiguresKey((k) => k + 1)
                  }}
                >
                  Use {offer.label}
                </Button>
              ))}
              <Button
                type="button"
                variant="ghost"
                className="h-12 px-3 underline"
                onClick={() => {
                  forgetFigures(id)
                  setLocalNotes(readSavedNotes(id))
                  setFiguresHidden(true)
                  void saveServerNotes(id, { suggested_figures: null })
                }}
              >
                Hide these
              </Button>
            </div>
          </div>
        )}

        <fieldset className="grid grid-cols-2 gap-2">
          <legend className="sr-only">How to price it</legend>
          {(
            [
              ['detailed', 'Detailed costing'],
              ['single', 'Single price'],
            ] as const
          ).map(([mode, text]) => (
            <Button
              key={mode}
              type="button"
              variant="outline"
              aria-pressed={pricing.mode === mode}
              className="aria-pressed:bg-panel aria-pressed:text-on-panel h-12 text-base"
              onClick={() => setPricing((p) => ({ ...p, mode }))}
            >
              {text}
            </Button>
          ))}
        </fieldset>

        {pricing.mode === 'detailed' ? (
          <div key={`detailed-${figuresKey}`} className="flex flex-col gap-4">
            <MoneyField
              id="materials"
              label="Materials (€)"
              hint="What the materials cost you, as supplied."
              className="w-40"
              cents={detailed.materialsCents}
              onChange={(materialsCents) =>
                setPricing((p) => ({ ...p, detailed: { ...p.detailed, materialsCents } }))
              }
            />
            <fieldset className="flex flex-col gap-3">
              <legend className="mb-1 text-base font-medium">Labour</legend>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    ['days', 'Days × daily pay'],
                    ['total', 'A total'],
                  ] as const
                ).map(([kind, text]) => (
                  <Button
                    key={kind}
                    type="button"
                    variant="outline"
                    aria-pressed={labour.kind === kind}
                    className="aria-pressed:bg-panel aria-pressed:text-on-panel h-12"
                    onClick={() =>
                      setPricing((p) => ({
                        ...p,
                        detailed: {
                          ...p.detailed,
                          labour:
                            kind === 'days'
                              ? {
                                  kind: 'days',
                                  days: null,
                                  dailyRateCents: sender.business?.daily_rate_cents ?? null,
                                }
                              : { kind: 'total', totalCents: null },
                        },
                      }))
                    }
                  >
                    {text}
                  </Button>
                ))}
              </div>
              {labour.kind === 'days' ? (
                <div className="flex flex-wrap gap-4">
                  <DaysField
                    id="days"
                    label="Days"
                    className="w-28"
                    value={labour.days}
                    onChange={(days) =>
                      setPricing((p) => ({
                        ...p,
                        detailed: {
                          ...p.detailed,
                          labour: {
                            kind: 'days',
                            days,
                            dailyRateCents:
                              p.detailed.labour.kind === 'days'
                                ? p.detailed.labour.dailyRateCents
                                : null,
                          },
                        },
                      }))
                    }
                  />
                  <MoneyField
                    id="daily-pay"
                    label="Daily pay (€)"
                    className="w-36"
                    cents={labour.dailyRateCents}
                    onChange={(dailyRateCents) =>
                      setPricing((p) => ({
                        ...p,
                        detailed: {
                          ...p.detailed,
                          labour: {
                            kind: 'days',
                            days: p.detailed.labour.kind === 'days' ? p.detailed.labour.days : null,
                            dailyRateCents,
                          },
                        },
                      }))
                    }
                  />
                </div>
              ) : (
                <MoneyField
                  id="labour-total"
                  label="Labour total (€)"
                  className="w-40"
                  cents={labour.totalCents}
                  onChange={(totalCents) =>
                    setPricing((p) => ({
                      ...p,
                      detailed: { ...p.detailed, labour: { kind: 'total', totalCents } },
                    }))
                  }
                />
              )}
              <p className="text-muted-foreground text-sm">
                Use what you pay yourself, not a rate that already includes profit, or the profit is
                counted twice.
              </p>
            </fieldset>
            <Fold
              label={foldLabel('Other costs', (detailed.otherCostsCents ?? []).length)}
              startOpen={(detailed.otherCostsCents ?? []).length > 0}
            >
              <OtherCosts
                costs={detailed.otherCostsCents ?? []}
                onChange={(otherCostsCents) =>
                  setPricing((p) => ({ ...p, detailed: { ...p.detailed, otherCostsCents } }))
                }
              />
            </Fold>
            <PercentField
              id="running-costs"
              label="Running costs (%)"
              hint="Van, insurance, phone and tools, on top of materials and labour."
              className="w-28"
              value={detailed.companyCostPct}
              onChange={(companyCostPct) =>
                setPricing((p) => ({ ...p, detailed: { ...p.detailed, companyCostPct } }))
              }
            />
            <PercentField
              id="profit"
              label="Profit (%)"
              hint="Your profit as a share of the price: at 20%, €20 of every €100 is profit."
              className="w-28"
              value={detailed.profitPct}
              onChange={(profitPct) =>
                setPricing((p) => ({ ...p, detailed: { ...p.detailed, profitPct } }))
              }
            />
          </div>
        ) : (
          <div key={`single-${figuresKey}`}>
            <MoneyField
              id="single-price"
              label={tax.mode === 'included' ? 'Your price, including VAT (€)' : 'Your price (€)'}
              hint={
                tax.mode === 'included'
                  ? 'The price as you would quote it, VAT and all. Nothing is added to it.'
                  : 'The price as you would quote it. Nothing is added to it.'
              }
              className="w-44"
              cents={pricing.single.centralCents}
              onChange={(centralCents) => setPricing((p) => ({ ...p, single: { centralCents } }))}
            />
          </div>
        )}

        {optionsMode ? (
          !termsOpen && label.ok ? (
            <div className="border-input flex min-h-12 items-center justify-between gap-3 rounded-md border px-4 py-1">
              <p>{label.label}</p>
              <button
                type="button"
                className="inline-flex min-h-12 items-center underline"
                aria-label="Change the VAT line"
                onClick={() => setTermsOpen(true)}
              >
                Change
              </button>
            </div>
          ) : (
            <TaxChoice
              mode={tax.mode}
              ratePct={tax.ratePct}
              onChange={(taxMode, taxRatePct) => update((s) => ({ ...s, taxMode, taxRatePct }))}
            />
          )
        ) : !termsOpen && pricing.rangePct !== null && label.ok ? (
          <div className="border-input flex min-h-12 items-center justify-between gap-3 rounded-md border px-4 py-1">
            <p>
              <span className="font-medium">± {pricing.rangePct}%</span> · {label.label}
            </p>
            <button
              type="button"
              className="inline-flex min-h-12 items-center underline"
              aria-label="Change the price range and VAT"
              onClick={() => setTermsOpen(true)}
            >
              Change
            </button>
          </div>
        ) : (
          <RangeAndVat
            house={house}
            rangePct={pricing.rangePct}
            onRange={(rangePct) => setPricing((p) => ({ ...p, rangePct }))}
            tax={tax}
            onTax={(taxMode, taxRatePct) => update((s) => ({ ...s, taxMode, taxRatePct }))}
            priceTaxNow={priceTax(forPublish, identity)}
          />
        )}

        <section aria-label="Price result" className="bg-soft flex flex-col gap-1 rounded-md p-4">
          {price.ok ? (
            <>
              <p className="text-muted-foreground text-sm">
                {price.quote.vatRatePct != null || tax.mode === 'included'
                  ? 'Your price, including VAT'
                  : 'Your price'}
              </p>
              <p className="text-title font-medium">{formatEuro(price.quote.centralCents)}</p>
              {options ? (
                <div className="mt-2 flex flex-col gap-1">
                  <p className="text-muted-foreground text-sm">Your customer chooses from</p>
                  <OptionRows items={options.items} />
                  <p className="text-sm">{fittingsPrompt(options.items)}</p>
                  <DepositControl
                    draft={deposit}
                    items={options.items}
                    materialsCents={materialsCents}
                    onChange={(next) => {
                      setDepositDraft(next)
                      keepDeposit(id, next)
                    }}
                  />
                  {planned && (
                    <JobLength
                      weeks={jobWeeks}
                      fromDays={
                        weeksDraft === null &&
                        keptWeeks(id) === undefined &&
                        previousWeeks === undefined
                          ? labourDays
                          : null
                      }
                      items={planned.items}
                      onChange={(weeks) => {
                        setWeeksDraft({ weeks })
                        keepWeeks(id, weeks)
                      }}
                    />
                  )}
                </div>
              ) : (
                <>
                  <p className="text-muted-foreground mt-2 text-sm">The customer sees</p>
                  <p className="text-section font-medium">
                    {formatEuroRange(price.quote.lowerCents, price.quote.upperCents)}
                  </p>
                </>
              )}
              <p>{label.ok ? label.label : 'VAT line not chosen yet'}</p>
              {price.quote.breakdown && (
                <dl className="mt-3 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
                  <dt>Materials, labour and other</dt>
                  <dd className="text-right tabular-nums">
                    {formatEuro(price.quote.breakdown.directCents)}
                  </dd>
                  <dt>Running costs</dt>
                  <dd className="text-right tabular-nums">
                    {formatEuro(price.quote.breakdown.companyCostCents)}
                  </dd>
                  <dt>Profit</dt>
                  <dd className="text-right tabular-nums">
                    {formatEuro(price.quote.breakdown.profitCents)}
                  </dd>
                  {/* VAT added ("VAT included", round 11b): the lines add up to the total above. */}
                  {price.quote.vatRatePct != null && (
                    <>
                      <dt className="border-rule border-t pt-1">Before VAT</dt>
                      <dd className="border-rule border-t pt-1 text-right tabular-nums">
                        {formatEuro(price.quote.beforeVatCents)}
                      </dd>
                      <dt>VAT at {price.quote.vatRatePct}%</dt>
                      <dd className="text-right tabular-nums">
                        {formatEuro(price.quote.vatCents)}
                      </dd>
                      <dt className="font-medium">Total</dt>
                      <dd className="text-right font-medium tabular-nums">
                        {formatEuro(price.quote.centralCents)}
                      </dd>
                    </>
                  )}
                </dl>
              )}
            </>
          ) : (
            <>
              <p className="font-medium">The price is not complete yet</p>
              <ul className="text-muted-foreground flex flex-col gap-0.5 pl-5 text-sm">
                {price.errors.map((error) => (
                  <li key={`${error.field}-${error.code}`} className="list-disc">
                    {priceErrorText(error)}
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      </section>

      <section aria-labelledby="send-heading" className="flex flex-col gap-4">
        <h2 id="send-heading" className="text-title font-medium">
          Sending it
        </h2>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-base font-medium">How will you send it?</legend>
          {CHANNELS.map((option) => (
            <label
              key={option.value}
              className="border-input has-checked:border-primary flex min-h-14 cursor-pointer items-start gap-3 rounded-md border p-3 font-medium"
            >
              <input
                type="radio"
                name="channel"
                value={option.value}
                checked={state.channel === option.value}
                onChange={() => setChannel(option.value)}
                className="mt-1 size-5 shrink-0"
              />
              <span className="flex flex-col">
                {option.text}
                <span className="text-muted-foreground text-sm font-normal">{option.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {state.channel === 'whatsapp' && (
          <FormField
            id="customer-phone"
            label="Customer's mobile"
            type="tel"
            inputMode="tel"
            autoComplete="off"
            maxLength={40}
            value={state.customerPhone}
            onChange={(event) => update((s) => ({ ...s, customerPhone: event.target.value }))}
          />
        )}
        {state.channel === 'email' && (
          <FormField
            id="customer-email"
            label="Customer's email"
            type="email"
            inputMode="email"
            autoComplete="off"
            maxLength={254}
            value={state.customerEmail}
            onChange={(event) => update((s) => ({ ...s, customerEmail: event.target.value }))}
          />
        )}
      </section>

      <section
        ref={missingRef}
        tabIndex={-1}
        aria-labelledby="missing-heading"
        className={
          check.ok ? 'sr-only' : 'border-primary flex flex-col gap-2 rounded-md border p-4'
        }
      >
        <h2 id="missing-heading" className="font-medium">
          {check.ok ? 'Ready to send' : 'Still needed before you send'}
        </h2>
        {!check.ok && (
          <ul className="flex flex-col gap-1 pl-5">
            {check.missing.map((missing) => (
              <li key={missing.code} className="list-disc">
                {missingText(missing, state.channel)}
              </li>
            ))}
          </ul>
        )}
        {!house && !check.ok && check.missing.some((m) => m.code.startsWith('business_')) && (
          <Link
            to="/account/business"
            className="inline-flex min-h-12 items-center underline"
            onClick={(event) => {
              // Write any pending change first, then go (UX review 6, finding 2).
              event.preventDefault()
              void autosave.flush().then((saved) => {
                if (saved) void navigate('/account/business')
              })
            }}
          >
            Open Business details
          </Link>
        )}
      </section>

      <div className="bg-background sticky bottom-0 -mx-4 border-t px-4 py-3">
        <Button className="h-12 w-full text-base" onClick={() => void goToSend()}>
          Check and send
        </Button>
      </div>
    </AppLayout>
  )
}

/** The price range slider and the VAT line, shown open. */
function RangeAndVat({
  house,
  rangePct,
  onRange,
  tax,
  onTax,
  priceTaxNow,
}: {
  house: boolean
  rangePct: number | null
  onRange: (rangePct: number) => void
  tax: { mode: string | null; ratePct: number | null }
  onTax: (mode: string, ratePct: number | null) => void
  /** The tax the price is worked out with, for the slider's example. */
  priceTaxNow: PriceTax
}) {
  return (
    <>
      <RangeSlider value={rangePct} showUnset onChange={onRange} tax={priceTaxNow} />
      {house ? (
        <div className="flex flex-col gap-1">
          <p className="text-base font-medium">VAT line</p>
          <p>VAT included. Q3 Interiors estimates always include VAT.</p>
        </div>
      ) : (
        <TaxChoice mode={tax.mode} ratePct={tax.ratePct} onChange={onTax} />
      )}
    </>
  )
}

function OtherCosts({
  costs,
  onChange,
}: {
  costs: readonly number[]
  onChange: (costs: number[]) => void
}) {
  const [rows, setRows] = useState(() => costs.map((cents, index) => ({ key: index, cents })))
  const [nextKey, setNextKey] = useState(costs.length)
  const emit = (next: { key: number; cents: number | null }[]) => {
    setRows(next.map((r) => ({ key: r.key, cents: r.cents ?? 0 })))
    onChange(next.flatMap((r) => (r.cents === null ? [] : [r.cents])))
  }
  return (
    <div className="flex flex-col gap-2">
      <p className="text-muted-foreground text-sm">Skip hire, hired tools, a subcontractor.</p>
      {rows.map((row, index) => (
        <div key={row.key} className="flex items-end gap-2">
          <MoneyField
            id={`other-${row.key}`}
            label={`Other cost ${index + 1} (€)`}
            className="w-36"
            cents={row.cents}
            onChange={(cents) =>
              emit(rows.map((r) => (r.key === row.key ? { key: r.key, cents } : r)))
            }
          />
          <Button
            type="button"
            variant="ghost"
            className="mb-0 h-12 px-3 underline"
            onClick={() => emit(rows.filter((r) => r.key !== row.key))}
          >
            Remove
          </Button>
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        className="h-12 self-start px-4"
        onClick={() => {
          setRows([...rows, { key: nextKey, cents: 0 }])
          setNextKey(nextKey + 1)
        }}
      >
        Add a cost
      </Button>
    </div>
  )
}

function TaxChoice({
  mode,
  ratePct,
  onChange,
}: {
  mode: string | null
  ratePct: number | null
  onChange: (mode: string, ratePct: number | null) => void
}) {
  const [plusRate, setPlusRate] = useState<number | null>(mode === 'plus' ? ratePct : null)
  // Null means the default rate; an unedited default stays null, so it follows the library.
  const [includedRate, setIncludedRate] = useState<number | null>(
    mode === 'included' ? ratePct : null,
  )
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-base font-medium">VAT line</legend>
      {(
        [
          ['none', 'No VAT'],
          ['included', 'VAT included'],
          ['plus', 'Plus VAT'],
        ] as const
      ).map(([value, text]) => (
        <label
          key={value}
          className="border-input has-checked:border-primary flex min-h-12 cursor-pointer items-center gap-3 rounded-md border px-3"
        >
          <input
            type="radio"
            name="tax"
            value={value}
            checked={mode === value}
            onChange={() =>
              onChange(
                value,
                value === 'plus' ? plusRate : value === 'included' ? includedRate : null,
              )
            }
            className="size-5 shrink-0"
          />
          <span className="font-medium">{text}</span>
        </label>
      ))}
      {mode === 'included' && (
        <PercentField
          id="vat-rate-included"
          label="VAT rate (%)"
          hint={`VAT at this rate is added to a worked-out price; a single price is taken as already including it. Check the rate for your work with your accountant.`}
          className="w-28"
          value={includedRate ?? DEFAULT_VAT_RATE_PCT}
          onChange={(value) => {
            const next = value === DEFAULT_VAT_RATE_PCT ? null : value
            setIncludedRate(next)
            onChange('included', next)
          }}
        />
      )}
      {mode === 'plus' && (
        <PercentField
          id="vat-rate"
          label="VAT rate (%)"
          hint="Type the rate you charge on this job."
          className="w-28"
          value={plusRate}
          onChange={(value) => {
            setPlusRate(value)
            onChange('plus', value)
          }}
        />
      )}
    </fieldset>
  )
}
