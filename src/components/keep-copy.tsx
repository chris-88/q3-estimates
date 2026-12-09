import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

/*
 * "Keep a copy" on the customer's quote (round 18; UX review 10, mock 2): the phone's share sheet
 * with this page's link, and the phone's print sheet on the print layout (Save as PDF there).
 * Where the share sheet is missing the link is copied, and said so; where copying fails too the
 * link shows to copy by hand. Never printed itself.
 */
export function KeepCopy({ title }: { title: string }) {
  const id = useId()
  const [said, setSaid] = useState<string | null>(null)
  const [showLink, setShowLink] = useState(false)
  const url = typeof window === 'undefined' ? '' : window.location.href

  async function share() {
    setSaid(null)
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title, url })
        return
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return
      }
    }
    try {
      await navigator.clipboard.writeText(url)
      setSaid('Link copied. Paste it into a message or a note to keep it.')
    } catch {
      setShowLink(true)
      setSaid('Copy this link to keep it.')
    }
  }

  return (
    <section aria-labelledby={`${id}-keep`} className="flex flex-col gap-3 print:hidden">
      <h2 id={`${id}-keep`} className="text-title font-medium">
        Keep a copy
      </h2>
      <Button variant="outline" className="h-12 w-full text-base" onClick={() => void share()}>
        Share
      </Button>
      <button
        type="button"
        className="inline-flex min-h-12 items-center justify-center underline"
        onClick={() => window.print()}
      >
        Save as PDF or print
      </button>
      <output aria-live="polite" className="block text-sm">
        {said}
      </output>
      {showLink && (
        <Input
          aria-label="This quote's link"
          readOnly
          value={url}
          className="h-12 text-base"
          onFocus={(event) => event.target.select()}
        />
      )}
    </section>
  )
}
