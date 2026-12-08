import { Link } from 'react-router'
import { useCreditSummary } from '@/api/credits'
import { buttonVariants } from '@/components/ui/button'
import { newEstimateGate, type NewEstimateGate } from '@/lib/credits'
import type { Sender } from '@/lib/sender'
import { cn } from '@/lib/utils'

/*
 * Round 11a (Chris, 2026-12-08): a trader with no free estimates and not enough credit for one gets
 * "Add credit" where "New estimate" was. The summary is the same query as the balance chip and
 * Credits, refetched on focus and polled after a top-up, so the button comes back on its own.
 * House members are never stopped; neither is anyone while the summary is loading or failed.
 */
export function useNewEstimateGate(sender: Sender): NewEstimateGate {
  const business = sender.kind === 'business'
  const summary = useCreditSummary({ enabled: business })
  return business ? newEstimateGate(summary.data) : { kind: 'open' }
}

/** The one filled action in place of "New estimate", with why. */
export function AddCreditAction({ reason }: { reason: string }) {
  return (
    <div className="flex flex-col gap-2">
      <Link to="/credits" className={cn(buttonVariants(), 'h-16 w-full text-lg')}>
        Add credit
      </Link>
      <p className="text-muted-foreground text-sm">{reason}</p>
    </div>
  )
}
