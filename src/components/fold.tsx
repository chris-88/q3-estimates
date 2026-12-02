import { useState, type ReactNode } from 'react'
import { Minus, Plus } from 'lucide-react'

/*
 * An optional part of a long screen folded to one line ("+ Based on (optional)"), as UX review 6
 * proposed for the review screen. Native <details>, so it opens with a tap, Enter or Space and is
 * announced as expanded or collapsed. Open from the start when it already holds something.
 */
export function Fold({
  label,
  startOpen,
  children,
}: {
  label: string
  startOpen: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(startOpen)
  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 font-medium [&::-webkit-details-marker]:hidden">
        {open ? (
          <Minus aria-hidden="true" className="size-5" />
        ) : (
          <Plus aria-hidden="true" className="size-5" />
        )}
        {label}
      </summary>
      <div className="pt-2">{children}</div>
    </details>
  )
}
