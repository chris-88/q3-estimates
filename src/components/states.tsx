import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'

export function LoadingBlock({ label }: { label: string }) {
  return (
    <output aria-live="polite" className="flex flex-col gap-3 py-6">
      <span className="sr-only">{label}</span>
      <Skeleton className="h-8 w-2/3" />
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-12 w-full" />
    </output>
  )
}

export function ErrorBlock({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="border-destructive flex flex-col gap-3 rounded-md border p-4">
      <p className="text-destructive">{message}</p>
      <Button variant="outline" className="h-12 self-start px-6" onClick={onRetry}>
        Try again
      </Button>
    </div>
  )
}
