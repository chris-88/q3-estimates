import { Check } from 'lucide-react'
import type { Step } from '@/lib/progress'

/** A visible "Done" mark: a tick and the word, so it never rests on colour (round 21). */
export function DoneMark() {
  // The space after it keeps "Done" a word apart for screen readers and copied text.
  return (
    <>
      <span className="border-action mr-1 inline-flex items-center gap-0.5 rounded-sm border px-1 align-[1px] text-xs font-medium">
        <Check aria-hidden className="size-3" />
        Done
      </span>{' '}
    </>
  )
}

/** "What happens next" as a numbered list; steps he has marked show as done. */
export function NextStepsList({ steps }: { steps: readonly Step[] }) {
  return (
    <ol className="flex flex-col gap-1.5 pl-6">
      {steps.map((step) => (
        <li key={step.text} className="list-decimal">
          {step.done && <DoneMark />}
          {step.text}
        </li>
      ))}
    </ol>
  )
}
