import { useEffect, type ReactNode } from 'react'
import { Mail, Phone } from 'lucide-react'
import { FunctionError } from '@/api/functions'

/*
 * What the customer's pages share (`/#/e/<token>` and `/#/q/<token>`): no indexing and no
 * referrer while open, the plain frame with the footer, the sender's contact block, and the words
 * for a page that could not load.
 */

export function useNoIndex() {
  useEffect(() => {
    const meta = document.createElement('meta')
    meta.name = 'robots'
    meta.content = 'noindex, nofollow'
    document.head.appendChild(meta)
    const referrer = document.createElement('meta')
    referrer.name = 'referrer'
    referrer.content = 'no-referrer'
    document.head.appendChild(referrer)
    return () => {
      meta.remove()
      referrer.remove()
    }
  }, [])
}

export function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <main className="max-w-form mx-auto flex w-full flex-1 flex-col gap-6 px-4 pt-6 pb-10">
        {children}
      </main>
      <footer className="text-muted-foreground px-4 pb-6 text-center text-xs">
        Sent with Q3 Estimates
      </footer>
    </div>
  )
}

export function ContactBlock({
  business,
}: {
  business: { name: string; phone: string | null; email: string | null }
}) {
  if (!business.phone && !business.email) return null
  return (
    <section aria-label={`Contact ${business.name}`} className="flex flex-col gap-1">
      <h2 className="text-base font-medium">Contact {business.name}</h2>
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
    </section>
  )
}

export function loadProblemText(error: unknown, what: 'estimate' | 'quote'): string {
  if (error instanceof FunctionError && error.code === 'rate_limited')
    return 'Too many tries from this connection. Wait a few minutes, then try again.'
  if (error instanceof FunctionError && error.code === 'offline')
    return `Could not load the ${what}. Check your connection and try again.`
  return `Something went wrong loading the ${what}. Try again in a minute.`
}
