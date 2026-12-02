import { useEffect } from 'react'
import { Link } from 'react-router'
import { captureOnce } from '@/lib/attribution'
import { PublicLayout } from '@/components/layout'
import { buttonVariants } from '@/components/ui/button'
import { FOUNDING_OFFER } from '@/lib/credits'
import { cn } from '@/lib/utils'

const STEPS = [
  {
    title: 'Talk or type',
    text: "Dictate the job with your phone's keyboard microphone, or type it.",
  },
  {
    title: 'Check',
    text: 'The scope, the exclusions and a price range come back to you to change. The price is always yours.',
  },
  {
    title: 'Send',
    text: 'Send your customer a clear estimate with your name and logo on it, by WhatsApp or email.',
  },
] as const

export function LandingPage() {
  useEffect(() => captureOnce(), [])
  return (
    <PublicLayout>
      <section className="max-w-page mx-auto flex w-full flex-col gap-5 px-4 pt-6 pb-10 md:pt-12">
        <h1 className="text-display max-w-[16ch] font-medium">Do the work. Not the paperwork.</h1>
        <p className="text-body text-muted-foreground max-w-prose">
          An estimating tool for sole traders in any trade. Talk through the job on your phone,
          check the scope and the price, and send your customer a clear estimate with your name on
          it.
        </p>
        <div className="flex flex-col gap-1 sm:self-start">
          <Link
            to="/sign-in?start=1"
            className={cn(buttonVariants(), 'h-12 w-full px-6 text-base sm:w-auto sm:self-start')}
          >
            Start free
          </Link>
          <p className="text-muted-foreground text-sm">Your first 3 estimates are free.</p>
          <p>
            Already registered?{' '}
            <Link to="/sign-in" className="inline-flex min-h-12 items-center underline">
              Sign in
            </Link>
          </p>
        </div>
      </section>

      <section aria-labelledby="how-heading" className="bg-soft">
        <div className="max-w-page mx-auto flex w-full flex-col gap-5 px-4 py-10">
          <h2 id="how-heading" className="text-section font-medium">
            How it works
          </h2>
          <ol className="grid gap-4 md:grid-cols-3">
            {STEPS.map((step, index) => (
              <li key={step.title} className="flex gap-4 rounded-md bg-white p-4">
                <span
                  aria-hidden="true"
                  className="bg-panel text-on-panel flex size-10 shrink-0 items-center justify-center rounded-full font-medium"
                >
                  {index + 1}
                </span>
                <div className="flex flex-col gap-1">
                  <h3 className="text-title font-medium">{step.title}</h3>
                  <p className="text-muted-foreground">{step.text}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section aria-labelledby="offer-heading">
        <div className="max-w-page mx-auto flex w-full flex-col gap-3 px-4 py-10">
          <h2 id="offer-heading" className="text-section font-medium">
            Founding offer
          </h2>
          <p className="text-body max-w-prose">{FOUNDING_OFFER}</p>
          <p className="text-muted-foreground max-w-prose text-sm">
            Sign in to see your credit. You can write and check estimates before you put any money
            in.
          </p>
        </div>
      </section>
    </PublicLayout>
  )
}
