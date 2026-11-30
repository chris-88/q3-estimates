import type { ComponentProps, ReactNode } from 'react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'

type Props = ComponentProps<'input'> & {
  id: string
  label: string
  hint?: ReactNode
  error?: string
  /** Something after the input on the same line, such as preset buttons. */
  after?: ReactNode
}

/** A labelled text input with its hint and its error written beside it. */
export function FormField({ id, label, hint, error, after, className, ...input }: Props) {
  const hintId = hint ? `${id}-hint` : undefined
  const errorId = error ? `${id}-error` : undefined
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id} className="text-base font-medium">
        {label}
      </Label>
      {hint && (
        <p id={hintId} className="text-muted-foreground text-sm">
          {hint}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Input
          id={id}
          aria-invalid={error ? true : undefined}
          aria-describedby={[hintId, errorId].filter(Boolean).join(' ') || undefined}
          className={cn('h-12 text-base', className)}
          {...input}
        />
        {after}
      </div>
      {error && (
        <p id={errorId} role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
    </div>
  )
}
