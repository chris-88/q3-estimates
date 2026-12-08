import { useEffect, useId, useRef, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import type { z } from 'zod'
import { useLogoUrl, useSaveBusiness, type LogoChange } from '@/api/business'
import { FormField } from '@/components/form-field'
import { Button } from '@/components/ui/button'
import { PricingSection } from '@/components/pricing-section'
import { RANGE_DEFAULT } from '@/components/range-slider'
import {
  businessFormSchema,
  emptyBusinessForm,
  initialsFrom,
  rowToForm,
  type BusinessFormValues,
  type BusinessRow,
} from '@/lib/business'
import { LogoError, prepareLogo } from '@/lib/logo-image'
import { useUnsavedChanges } from '@/pwa'

type Output = z.output<typeof businessFormSchema>
type LogoState =
  | Exclude<LogoChange, { kind: 'new' }>
  | (Extract<LogoChange, { kind: 'new' }> & { previewUrl: string })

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
  sections = { identity: true, logo: true, pricing: true },
  signInEmail = null,
}: {
  userId: string
  business: BusinessRow | null
  submitLabel: string
  onSaved: (row: BusinessRow) => void
  /**
   * The email he signs in with. An account with no business email sees it in the Email box, not
   * yet saved: it reaches his customers, so it is written only when he taps Save (round 10).
   */
  signInEmail?: string | null
  /** Which parts to show. Hidden parts keep their saved values and are written back unchanged. */
  sections?: { identity: boolean; logo: boolean; pricing: boolean }
}) {
  const id = useId()
  const save = useSaveBusiness(userId)
  const prefillEmail = business !== null && business.email === null && !!signInEmail
  const form = useForm<BusinessFormValues, unknown, Output>({
    resolver: zodResolver(businessFormSchema),
    // No range saved yet: start at the slider's 10%, which the screen shows and a save keeps.
    defaultValues: (() => {
      const values = business ? rowToForm(business) : emptyBusinessForm()
      if (prefillEmail) values.email = signInEmail ?? ''
      return values.rangePct.trim() === '' ? { ...values, rangePct: String(RANGE_DEFAULT) } : values
    })(),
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

  const [
    name,
    initials,
    taxMode,
    rangePct,
    dailyRate,
    companyCostPct,
    profitPct,
    taxRate,
    planDays,
    planWeeks,
    email,
    includedRate,
  ] = useWatch({
    control,
    name: [
      'name',
      'initials',
      'taxMode',
      'rangePct',
      'dailyRate',
      'companyCostPct',
      'profitPct',
      'taxRate',
      'planDays',
      'planWeeks',
      'email',
      'includedRate',
    ],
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

  const onSubmit = handleSubmit((values) => {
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
  })

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-8">
      {sections.identity && (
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

          {sections.logo && (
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
          )}

          {sections.logo && (
            <FormField
              id={`${id}-initials`}
              label="Initials"
              hint="Used when there is no logo."
              autoCapitalize="characters"
              maxLength={3}
              placeholder={initialsFrom(name) || undefined}
              className="w-28 uppercase"
              error={errors.initials?.message}
              {...register('initials')}
            />
          )}
          <FormField
            id={`${id}-phone`}
            label="Phone"
            hint="On your estimates. Needed to send: a phone or an email."
            type="tel"
            autoComplete="tel"
            inputMode="tel"
            error={errors.phone?.message}
            {...register('phone')}
          />
          <FormField
            id={`${id}-email`}
            label="Email"
            hint={
              prefillEmail && email === signInEmail
                ? 'The email you sign in with. It will show on your estimates once you tap Save.'
                : 'On your estimates. Needed to send: a phone or an email.'
            }
            type="email"
            autoComplete="email"
            inputMode="email"
            error={errors.email?.message}
            {...register('email')}
          />
        </section>
      )}

      {sections.pricing && (
        <PricingSection
          id={id}
          register={register}
          errors={errors}
          taxMode={taxMode}
          values={{
            dailyRate,
            companyCostPct,
            profitPct,
            rangePct,
            taxRate,
            planDays,
            planWeeks,
            includedRate,
          }}
          onRange={(value) =>
            setValue('rangePct', String(value), { shouldDirty: true, shouldValidate: true })
          }
          onPlanDays={(value) => setValue('planDays', value, { shouldDirty: true })}
          onPlanWeeks={(value) => setValue('planWeeks', value, { shouldDirty: true })}
        />
      )}

      {save.isError && (
        <p role="alert" className="text-destructive">
          Could not save. Check your signal and try again. Nothing you typed has been lost.
        </p>
      )}
      <Button
        type="submit"
        className="h-12 w-full text-base"
        disabled={save.isPending || preparing}
      >
        {save.isPending ? 'Saving…' : submitLabel}
      </Button>
    </form>
  )
}
