import type { ReactNode } from 'react'
import { Mail, Phone } from 'lucide-react'
import { buttonVariants } from '@/components/ui/button'
import { isNextStepUrl, type PublicSnapshot } from '@/lib/estimate'
import { cn } from '@/lib/utils'
import { formatEuroRange } from '@/lib/pricing'

/*
 * The estimate as the customer sees it. The customer's page and the trader's preview render this
 * same component, so the preview is the page. Scope first, then the price.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "2026-11-30" -> "30 Nov 2026"; anything else as it came. */
export function formatDay(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  const month = match ? MONTHS[Number(match[2]) - 1] : undefined
  return match && month ? `${Number(match[3])} ${month} ${match[1]}` : date
}

export function SenderMark({
  name,
  logoUrl,
  initials,
  house = false,
}: {
  name: string
  logoUrl: string | null
  initials: string | null
  /** Sent by Q3 Interiors staff: the bundled wordmark stands for the sender. */
  house?: boolean
}) {
  if (house) {
    return (
      <div className="flex flex-col gap-2">
        <img src="/brand/q3-full-black.svg" alt={name} className="h-auto w-40" />
      </div>
    )
  }
  return (
    <div className="flex items-center gap-3">
      {logoUrl ? (
        <img
          src={logoUrl}
          alt=""
          className="border-rule size-16 shrink-0 rounded-md border object-contain p-1"
        />
      ) : (
        <div
          aria-hidden="true"
          className="bg-panel text-on-panel flex size-16 shrink-0 items-center justify-center rounded-md text-xl font-medium"
        >
          {initials || '?'}
        </div>
      )}
      <p className="text-title font-medium">{name}</p>
    </div>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-base font-medium">{title}</h2>
      {children}
    </section>
  )
}

function Lines({ lines }: { lines: string[] }) {
  return (
    <ul className="flex flex-col gap-1.5 pl-5">
      {lines.map((line, index) => (
        <li key={index} className="list-disc">
          {line}
        </li>
      ))}
    </ul>
  )
}

export function PublicEstimateView({
  estimate,
  headingLevel = 1,
  answers,
  priceSlot,
}: {
  estimate: PublicSnapshot
  headingLevel?: 1 | 2
  /** The customer's two answers (round 13): straight after the price, before the contact. */
  answers?: ReactNode
  /** In place of the range box (round 15): the three options, or the tradesman's options row. */
  priceSlot?: ReactNode
}) {
  const Heading = headingLevel === 1 ? 'h1' : 'h2'
  const { business } = estimate
  return (
    <article className="flex flex-col gap-6">
      <SenderMark
        name={business.name}
        logoUrl={business.logoUrl}
        initials={business.initials}
        house={estimate.house === true}
      />
      <div className="flex flex-col gap-1">
        <p className="text-muted-foreground text-sm">
          Estimate · {formatDay(estimate.estimateDate)}
        </p>
        <Heading className="text-section font-medium">{estimate.jobTitle}</Heading>
      </div>

      <Section title="What's included">
        <Lines lines={estimate.inclusions} />
      </Section>
      <Section title="Not included">
        {estimate.exclusions.length > 0 ? (
          <Lines lines={estimate.exclusions} />
        ) : (
          <p>{estimate.exclusionsNoneSpecified ? 'None specified.' : 'Nothing listed.'}</p>
        )}
      </Section>
      {estimate.assumptions.length > 0 && (
        <Section title="Based on">
          <Lines lines={estimate.assumptions} />
        </Section>
      )}
      {estimate.customerSupplied.length > 0 && (
        <Section title="You supply">
          <Lines lines={estimate.customerSupplied} />
        </Section>
      )}

      {priceSlot !== undefined ? (
        priceSlot
      ) : (
        <section className="bg-soft flex flex-col gap-1 rounded-md p-4" aria-label="Price">
          <p className="text-muted-foreground text-sm">Estimated price</p>
          <p className="text-section font-medium">
            {formatEuroRange(estimate.range.lowerCents, estimate.range.upperCents)}
          </p>
          <p className="font-medium">{estimate.taxLabel}</p>
          <p className="text-muted-foreground mt-2 text-sm">{estimate.notice}</p>
        </section>
      )}

      {answers}

      {estimate.nextStep && isNextStepUrl(estimate.nextStep.url) && (
        // With the answers on the page, "Yes, I'd like a quote" is the one filled action; Q3's
        // booking link is the outlined alternative under its own line (round 13 grade, defect 1).
        <div className="flex flex-col gap-2">
          {answers && <p>Or book a time with us now</p>}
          <a
            href={estimate.nextStep.url}
            rel="noopener noreferrer"
            className={cn(
              buttonVariants({ variant: answers ? 'outline' : 'default' }),
              'h-12 w-full text-base',
            )}
          >
            {estimate.nextStep.label}
          </a>
        </div>
      )}

      {(business.phone || business.email) && (
        <Section title={`Contact ${business.name}`}>
          <div className="flex flex-col gap-1">
            {business.phone && (
              <a
                href={`tel:${business.phone.replace(/[^\d+]/g, '')}`}
                className="inline-flex min-h-12 items-center gap-2 underline"
              >
                <Phone aria-hidden="true" className="size-5" />
                {business.phone}
              </a>
            )}
            {business.email && (
              <a
                href={`mailto:${business.email}`}
                className="inline-flex min-h-12 items-center gap-2 break-all underline"
              >
                <Mail aria-hidden="true" className="size-5" />
                {business.email}
              </a>
            )}
          </div>
        </Section>
      )}
    </article>
  )
}
