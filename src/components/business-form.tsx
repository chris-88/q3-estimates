import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import type { z } from 'zod'
import { useLogoUrl, useSaveBusiness, type LogoChange } from '@/api/business'
import { FormField } from '@/components/form-field'
import { Button } from '@/components/ui/button'
import {
  RANGE_PRESETS,
  TAX_MODES,
  businessFormSchema,
  emptyBusinessForm,
  initialsFrom,
  rowToForm,
  type BusinessFormValues,
  type BusinessRow,
} from '@/lib/business'
import { LogoError, prepareLogo } from '@/lib/logo-image'
import { isKnown } from '@/lib/tolerant'
import { useUnsavedChanges } from '@/pwa'

type Output = z.output<typeof businessFormSchema>
type LogoState =
  | Exclude<LogoChange, { kind: 'new' }>
  | (Extract<LogoChange, { kind: 'new' }> & { previewUrl: string })

const TAX_OPTIONS = [
  { value: 'none', label: 'No VAT', hint: 'You are not registered for VAT.' },
  { value: 'included', label: 'VAT included', hint: 'Your prices already include VAT.' },
  { value: 'plus', label: 'Plus VAT', hint: 'VAT is added on top, at the rate you type.' },
] as const

function LogoPreview({ src, initials }: { src: string | null; initials: string }) {
  if (src) {
    return (
      <img
        src={src}
        alt="Your logo"
        className="border-rule size-20 rounded-md border object-contain p-1"
      />
    )
  }
  return (
    <div
      aria-hidden="true"
      className="bg-panel text-on-panel flex size-20 items-center justify-center rounded-md text-2xl font-medium"
    >
      {initials || '?'}
    </div>
  )
}

export function BusinessForm({
  userId,
  business,
  submitLabel,
  onSaved,
  afterName,
  beforeSave,
  onInvalid,
}: {
  userId: string
  business: BusinessRow | null
  submitLabel: string
  onSaved: (row: BusinessRow) => void
  /** Extra questions shown right after the business name (setup's two quick picks). */
  afterName?: ReactNode
  /** Runs before the business is saved; false stops the save (its own errors are shown). */
  beforeSave?: () => Promise<boolean>
  /** Runs when the form's own fields fail, so extra questions can show their errors too. */
  onInvalid?: () => void
}) {
  const id = useId()
  const save = useSaveBusiness(userId)
  const form = useForm<BusinessFormValues, unknown, Output>({
    resolver: zodResolver(businessFormSchema),
    defaultValues: business ? rowToForm(business) : emptyBusinessForm(),
  })
  const { register, handleSubmit, formState, control, setValue, reset } = form
  const errors = formState.errors

  const [logo, setLogo] = useState<LogoState>({ kind: 'keep' })
  const [logoError, setLogoError] = useState<string | null>(null)
  const [preparing, setPreparing] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const storedLogo = useLogoUrl(logo.kind === 'keep' ? (business?.logo_path ?? null) : null)

  // Each chosen picture gets a preview URL; it is released when the choice changes.
  useEffect(() => {
    if (logo.kind !== 'new') return
    const url = logo.previewUrl
    return () => URL.revokeObjectURL(url)
  }, [logo])

  useUnsavedChanges(formState.isDirty || logo.kind !== 'keep')

  const [name, initials, taxMode, rangePct] = useWatch({
    control,
    name: ['name', 'initials', 'taxMode', 'rangePct'],
  })
  const hasLogo =
    logo.kind === 'new' || (logo.kind === 'keep' && (business?.logo_path ?? null) !== null)
  const logoSrc = logo.kind === 'new' ? logo.previewUrl : hasLogo ? (storedLogo.data ?? null) : null

  async function chooseLogo(file: File | undefined) {
    if (!file) return
    setLogoError(null)
    setPreparing(true)
    try {
      const prepared = await prepareLogo(file)
      setLogo({ kind: 'new', logo: prepared, previewUrl: URL.createObjectURL(prepared.blob) })
    } catch (error) {
      setLogoError(error instanceof LogoError ? error.message : 'That picture could not be used.')
    } finally {
      setPreparing(false)
      if (fileInput.current) fileInput.current.value = ''
    }
  }

  const [checking, setChecking] = useState(false)
  const onSubmit = handleSubmit(async (values) => {
    if (beforeSave) {
      setChecking(true)
      const ok = await beforeSave()
      setChecking(false)
      if (!ok) return
    }
    save.mutate(
      {
        values,
        logo: logo.kind === 'new' ? { kind: 'new', logo: logo.logo } : logo,
        currentLogoPath: business?.logo_path ?? null,
      },
      {
        onSuccess: (row) => {
          reset(rowToForm(row))
          setLogo({ kind: 'keep' })
          onSaved(row)
        },
      },
    )
  }, onInvalid)

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-8">
      <section aria-labelledby={`${id}-who`} className="flex flex-col gap-5">
        <h2 id={`${id}-who`} className="text-title font-medium">
          Your business
        </h2>
        <FormField
          id={`${id}-name`}
          label="Business name"
          autoComplete="organization"
          error={errors.name?.message}
          {...register('name')}
        />
        {afterName}

        <div className="flex flex-col gap-3">
          <p className="text-base font-medium" id={`${id}-logo-label`}>
            Logo
          </p>
          <p className="text-muted-foreground text-sm">
            Shown at the top of every estimate. No logo? Your initials are used instead.
          </p>
          <div className="flex items-center gap-4">
            <LogoPreview src={logoSrc} initials={initials || initialsFrom(name)} />
            <div className="flex flex-col gap-2">
              <label className="border-primary text-primary has-focus-visible:outline-action inline-flex h-12 cursor-pointer items-center rounded-md border px-4 font-medium has-focus-visible:outline-3 has-focus-visible:outline-offset-3">
                {preparing ? 'Preparing…' : hasLogo ? 'Change logo' : 'Add a logo'}
                <input
                  ref={fileInput}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/*"
                  className="sr-only"
                  aria-describedby={logoError ? `${id}-logo-error` : undefined}
                  onChange={(event) => void chooseLogo(event.target.files?.[0])}
                />
              </label>
              {hasLogo && (
                <Button
                  type="button"
                  variant="ghost"
                  className="h-12 justify-start px-4 underline"
                  onClick={() =>
                    setLogo(
                      logo.kind === 'new' && !business?.logo_path
                        ? { kind: 'keep' }
                        : { kind: 'remove' },
                    )
                  }
                >
                  Remove logo
                </Button>
              )}
            </div>
          </div>
          {logoError && (
            <p id={`${id}-logo-error`} role="alert" className="text-destructive text-sm">
              {logoError}
            </p>
          )}
          {hasLogo && logo.kind === 'keep' && storedLogo.isError && (
            <p className="text-muted-foreground text-sm">
              Your logo is saved but could not be shown just now.
            </p>
          )}
        </div>

        <FormField
          id={`${id}-initials`}
          label="Initials"
          hint="Up to three letters, used when there is no logo."
          autoCapitalize="characters"
          maxLength={3}
          placeholder={initialsFrom(name) || undefined}
          className="w-28 uppercase"
          error={errors.initials?.message}
          {...register('initials')}
        />
        <FormField
          id={`${id}-phone`}
          label="Phone"
          hint="Optional. Customers see it on your estimates."
          type="tel"
          autoComplete="tel"
          inputMode="tel"
          error={errors.phone?.message}
          {...register('phone')}
        />
        <FormField
          id={`${id}-email`}
          label="Email"
          hint="Optional. Customers see it on your estimates."
          type="email"
          autoComplete="email"
          inputMode="email"
          error={errors.email?.message}
          {...register('email')}
        />
      </section>

      <section aria-labelledby={`${id}-defaults`} className="flex flex-col gap-5">
        <div className="flex flex-col gap-1">
          <h2 id={`${id}-defaults`} className="text-title font-medium">
            Your usual pricing
          </h2>
          <p className="text-muted-foreground text-sm">
            All optional. Saved here, they fill in each new estimate, and you can change them on any
            job. Customers never see these figures.
          </p>
        </div>
        <FormField
          id={`${id}-daily`}
          label="Your daily pay (€)"
          hint="What you pay yourself for a day's work, before running costs and profit."
          inputMode="decimal"
          className="w-40"
          error={errors.dailyRate?.message}
          {...register('dailyRate')}
        />
        <FormField
          id={`${id}-costs`}
          label="Running costs (%)"
          hint="Van, insurance, phone and tools, added on top of materials and labour."
          inputMode="decimal"
          className="w-28"
          error={errors.companyCostPct?.message}
          {...register('companyCostPct')}
        />
        <FormField
          id={`${id}-profit`}
          label="Profit (%)"
          hint="Your profit as a share of the price: at 20%, €20 of every €100 the customer pays is profit."
          inputMode="decimal"
          className="w-28"
          error={errors.profitPct?.message}
          {...register('profitPct')}
        />
        <FormField
          id={`${id}-range`}
          label="Price range (± %)"
          hint="How far either side of your price the estimate's range runs."
          inputMode="decimal"
          className="w-28"
          error={errors.rangePct?.message}
          after={
            <fieldset className="flex gap-2">
              <legend className="sr-only">Range presets</legend>
              {RANGE_PRESETS.map((preset) => (
                <Button
                  key={preset}
                  type="button"
                  variant="outline"
                  aria-pressed={rangePct.trim() === preset}
                  className="aria-pressed:bg-panel aria-pressed:text-on-panel h-12 min-w-14 px-3"
                  onClick={() =>
                    setValue('rangePct', preset, { shouldDirty: true, shouldValidate: true })
                  }
                >
                  {preset}%
                </Button>
              ))}
            </fieldset>
          }
          {...register('rangePct')}
        />

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-base font-medium">VAT on your estimates</legend>
          {!isKnown(TAX_MODES, taxMode) && (
            <p className="text-muted-foreground text-sm">
              This was set by a newer version of Q3 Estimates. Reload the app to change it here.
            </p>
          )}
          {TAX_OPTIONS.map((option) => (
            <label
              key={option.value}
              className="border-input has-checked:border-primary flex min-h-14 cursor-pointer items-start gap-3 rounded-md border p-3"
            >
              <input
                type="radio"
                value={option.value}
                className="mt-1 size-5 shrink-0"
                {...register('taxMode')}
              />
              <span className="flex flex-col">
                <span className="font-medium">{option.label}</span>
                <span className="text-muted-foreground text-sm">{option.hint}</span>
              </span>
            </label>
          ))}
          {taxMode === 'plus' && (
            <div className="mt-2">
              <FormField
                id={`${id}-vat`}
                label="VAT rate (%)"
                hint="Type the rate you charge on this kind of work."
                inputMode="decimal"
                className="w-28"
                error={errors.taxRate?.message}
                {...register('taxRate')}
              />
            </div>
          )}
        </fieldset>
      </section>

      {save.isError && (
        <p role="alert" className="text-destructive">
          Could not save. Check your signal and try again. Nothing you typed has been lost.
        </p>
      )}
      <Button
        type="submit"
        className="h-12 w-full text-base"
        disabled={save.isPending || preparing || checking}
      >
        {save.isPending ? 'Saving…' : submitLabel}
      </Button>
    </form>
  )
}
