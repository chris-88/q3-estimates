import { Link } from 'react-router'
import { FileText, Mic } from 'lucide-react'
import { InstallHint } from '@/components/install-hint'
import { AppLayout } from '@/components/layout'
import { buttonVariants } from '@/components/ui/button'
import { useEstimateHistory } from '@/api/estimates'
import { ErrorBlock, LoadingBlock } from '@/components/states'
import { businessIdentity } from '@/lib/estimate-row'
import { historyLine } from '@/lib/history'
import { cn } from '@/lib/utils'
import { useBusinessRow, useUser } from '@/session'

/**
 * The credit balance, once payments are live (Phase 4). The slot is kept in the layout so the
 * home screen does not shift when it arrives; for now it renders nothing.
 */
function BalanceSlot() {
  return null
}

function EmptyHistory() {
  return (
    <div className="border-rule flex flex-col items-center gap-2 rounded-md border border-dashed px-4 py-8 text-center">
      <FileText aria-hidden="true" className="text-muted-foreground size-8" />
      <p className="font-medium">No estimates yet</p>
      <p className="text-muted-foreground max-w-[32ch] text-sm">
        Your drafts and the estimates you send will be listed here.
      </p>
    </div>
  )
}

function History() {
  const user = useUser()
  const business = useBusinessRow()
  const history = useEstimateHistory(user.id)
  let body
  if (history.isPending) body = <LoadingBlock label="Loading your estimates" />
  else if (history.isError)
    body = (
      <ErrorBlock
        message="Could not load your estimates. Check your signal and try again."
        onRetry={() => void history.refetch()}
      />
    )
  else if (history.data.length === 0) body = <EmptyHistory />
  else {
    const identity = businessIdentity(business)
    body = (
      <ul className="divide-rule border-rule flex flex-col divide-y rounded-md border">
        {history.data.map((entry) => {
          const line = historyLine(entry, identity)
          return (
            <li key={entry.estimate.id}>
              <Link
                to={`/estimates/${entry.estimate.id}`}
                className="hover:bg-soft flex min-h-16 flex-col gap-0.5 px-4 py-3"
              >
                <span className="flex items-baseline justify-between gap-3">
                  <span className="font-medium">{line.title}</span>
                  <span className="shrink-0 text-sm font-medium">{line.status}</span>
                </span>
                <span className="text-muted-foreground text-sm">
                  {[line.customer, line.date, line.range].filter(Boolean).join(' · ')}
                </span>
              </Link>
            </li>
          )
        })}
      </ul>
    )
  }
  return (
    <section aria-labelledby="history-heading" className="flex flex-col gap-3">
      <h2 id="history-heading" className="text-title font-medium">
        Your estimates
      </h2>
      {body}
    </section>
  )
}

export function HomePage() {
  const business = useBusinessRow()
  return (
    <AppLayout>
      <div className="flex items-start justify-between gap-3 pt-2">
        <div>
          <p className="text-muted-foreground text-sm">Your business</p>
          <h1 className="text-title font-medium">{business.name}</h1>
        </div>
        <BalanceSlot />
      </div>

      <InstallHint />

      <div className="flex flex-col gap-2">
        <Link to="/record" className={cn(buttonVariants(), 'h-16 w-full gap-3 text-lg')}>
          <Mic aria-hidden="true" className="size-6" />
          Record estimate
        </Link>
        <Link
          to="/type"
          className={cn(buttonVariants({ variant: 'outline' }), 'h-12 w-full text-base')}
        >
          Type it instead
        </Link>
      </div>

      <History />
    </AppLayout>
  )
}
