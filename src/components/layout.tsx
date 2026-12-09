import { useContext, type ReactNode } from 'react'
import { Link } from 'react-router'
import { UserRound } from 'lucide-react'
import { HouseContext } from '@/house-context'
import { useUpdateWaiting } from '@/pwa'
import { CreditRing } from '@/components/credit-ring'

function Wordmark({ to }: { to: string }) {
  return (
    <Link to={to} className="inline-flex min-h-12 items-center" aria-label="Q3 Estimates home">
      <img src="/brand/q3-full-black.svg" alt="Q3 Interiors" className="h-auto w-36 md:w-40" />
    </Link>
  )
}

function UpdateNote() {
  const waiting = useUpdateWaiting()
  if (!waiting) return null
  return (
    <output className="bg-soft block px-4 py-3 text-sm">
      A new version of Q3 Estimates is ready. It will load as soon as you save.
    </output>
  )
}

/** A quiet mark that this person sends as Q3 Interiors (staff). */
function HouseBadge() {
  const house = useContext(HouseContext)
  if (!house) return null
  return (
    <span className="border-rule text-muted-foreground mr-2 ml-auto rounded-sm border px-2 py-0.5 text-xs font-medium">
      Q3 Interiors
    </span>
  )
}

/** The one header button: the account (credit, pricing, business, sign out). */
function HeaderLinks() {
  return (
    <Link
      to="/account"
      aria-label="Your account"
      className="border-rule inline-flex size-12 items-center justify-center rounded-full border"
    >
      <UserRound aria-hidden="true" className="size-5" />
    </Link>
  )
}

/** The signed-out pages: wordmark, content, and a footer with the legal links. */
export function PublicLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="max-w-page mx-auto w-full px-4 py-3">
        <Wordmark to="/" />
      </header>
      <main className="flex w-full flex-1 flex-col">{children}</main>
      <footer className="bg-panel text-on-panel on-panel">
        <div className="max-w-page mx-auto flex w-full flex-wrap items-center gap-x-6 gap-y-1 px-4 py-6 text-sm">
          <span>Q3 Estimates, from Q3 Interiors</span>
          <Link to="/privacy" className="inline-flex min-h-12 items-center underline">
            Privacy
          </Link>
          <Link to="/terms" className="inline-flex min-h-12 items-center underline">
            Terms
          </Link>
        </div>
      </footer>
    </div>
  )
}

/** The signed-in app: wordmark and the account button on top, one narrow column below. */
export function AppLayout({
  children,
  settings = true,
}: {
  children: ReactNode
  settings?: boolean
}) {
  return (
    <div className="flex min-h-dvh flex-col">
      <UpdateNote />
      <header className="max-w-form mx-auto flex w-full items-center justify-between px-4 py-3">
        <Wordmark to="/home" />
        <HouseBadge />
        {settings && <CreditRing />}
        {settings && <HeaderLinks />}
      </header>
      <main className="max-w-form mx-auto flex w-full flex-1 flex-col gap-6 px-4 pb-12">
        {children}
      </main>
    </div>
  )
}
