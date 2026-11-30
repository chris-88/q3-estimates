import { Link } from 'react-router'
import { FileText, Mic } from 'lucide-react'
import { InstallHint } from '@/components/install-hint'
import { AppLayout } from '@/components/layout'
import { buttonVariants } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useBusinessRow } from '@/session'

/**
 * The credit balance, once payments are live (Phase 4). The slot is kept in the layout so the
 * home screen does not shift when it arrives; for now it renders nothing.
 */
function BalanceSlot() {
  return null
}

function History() {
  // Phase 2 lists drafts and sent estimates here (title, customer, date, range, delivery status).
  return (
    <section aria-labelledby="history-heading" className="flex flex-col gap-3">
      <h2 id="history-heading" className="text-title font-medium">
        Your estimates
      </h2>
      <div className="border-rule flex flex-col items-center gap-2 rounded-md border border-dashed px-4 py-8 text-center">
        <FileText aria-hidden="true" className="text-muted-foreground size-8" />
        <p className="font-medium">No estimates yet</p>
        <p className="text-muted-foreground max-w-[32ch] text-sm">
          Your drafts and the estimates you send will be listed here.
        </p>
      </div>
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

export function ComingNextPage({ what }: { what: 'record' | 'type' }) {
  return (
    <AppLayout>
      <div className="flex flex-col gap-3 pt-2">
        <h1 className="text-section font-medium">Coming next</h1>
        <p className="text-muted-foreground">
          {what === 'record'
            ? 'Recording a site visit is being built now. It will be here shortly.'
            : 'Typing up a job is being built now. It will be here shortly.'}
        </p>
        <Link
          to="/home"
          className={cn(buttonVariants({ variant: 'outline' }), 'h-12 self-start px-6 text-base')}
        >
          Back to home
        </Link>
      </div>
    </AppLayout>
  )
}
