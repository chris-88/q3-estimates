import { useEffect, useId, useRef, useState } from 'react'
import { emailCopy, type EmailCopyOutcome } from '@/api/email-copy'
import type { QuoteKey } from '@/api/quotes'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

/*
 * "Keep a copy" on the customer's quote (round 18; UX review 10, mock 2 and 3): "Email me a copy"
 * and "Share" side by side, "Save as PDF or print" beneath. Share is the phone's share sheet with
 * this page's link (copied where there is none, and said so); Save is the phone's print sheet on
 * the print layout. "Email me a copy" (round 20) opens one field in place; the address goes with
 * the one request and is kept nowhere. Never printed itself.
 */

export const EMAIL_HELP =
  "We'll email this quote to you once. Your address is used only to send it. It is not kept or passed on."

function emailProblem(outcome: Exclude<EmailCopyOutcome, { kind: 'sent' }>): string {
  switch (outcome.kind) {
    case 'bad_address':
      return 'That email address does not look right. Check it and try again.'
    case 'limit':
      return 'This quote has been emailed as many times as it can be. Use Share or Save as PDF.'
    case 'rate_limited':
      return 'Too many tries from this connection. Wait a few minutes, then try again.'
    case 'offline':
      return 'Could not send the email. Check your connection and try again.'
    case 'not_sent':
      return 'The email could not be sent to that address. Check it, or use Share.'
    case 'unavailable':
      return 'This quote cannot be emailed. Use Share or Save as PDF.'
    default:
      return 'The email could not be sent. Try again in a minute, or use Share.'
  }
}

export function KeepCopy({ title, quoteKey }: { title: string; quoteKey?: QuoteKey }) {
  const id = useId()
  const [said, setSaid] = useState<string | null>(null)
  const [showLink, setShowLink] = useState(false)
  const [emailing, setEmailing] = useState(false)
  const [address, setAddress] = useState('')
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [sentTo, setSentTo] = useState<string | null>(null)
  const emailButton = useRef<HTMLButtonElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const [focusTo, setFocusTo] = useState<'field' | 'button' | null>(null)
  const url = typeof window === 'undefined' ? '' : window.location.href

  useEffect(() => {
    if (focusTo === 'field') field.current?.focus()
    if (focusTo === 'button') emailButton.current?.focus()
  }, [focusTo, emailing])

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

  async function send() {
    if (!quoteKey || sending) return
    setSending(true)
    setProblem(null)
    const outcome = await emailCopy(quoteKey, address.trim())
    setSending(false)
    if (outcome.kind === 'sent') {
      // The address goes no further: cleared from the field, never stored.
      setAddress('')
      setEmailing(false)
      setSentTo(outcome.maskedEmail)
      setFocusTo('button')
      return
    }
    setProblem(emailProblem(outcome))
  }

  return (
    <section aria-labelledby={`${id}-keep`} className="flex flex-col gap-3 print:hidden">
      <h2 id={`${id}-keep`} className="text-title font-medium">
        Keep a copy
      </h2>
      <div className={quoteKey ? 'grid grid-cols-2 gap-2' : 'flex flex-col'}>
        {quoteKey && (
          <Button
            ref={emailButton}
            variant="outline"
            className="h-12 w-full text-base"
            aria-expanded={emailing}
            aria-controls={`${id}-email`}
            onClick={() => {
              setProblem(null)
              setSentTo(null)
              setEmailing(true)
              setFocusTo('field')
            }}
          >
            Email me a copy
          </Button>
        )}
        <Button variant="outline" className="h-12 w-full text-base" onClick={() => void share()}>
          Share
        </Button>
      </div>
      {emailing && (
        <form
          id={`${id}-email`}
          aria-label="Email me a copy"
          className="border-rule flex flex-col gap-2 rounded-md border p-3"
          onSubmit={(event) => {
            event.preventDefault()
            void send()
          }}
        >
          <label htmlFor={`${id}-address`} className="font-medium">
            Your email address
          </label>
          <p id={`${id}-help`} className="text-muted-foreground text-sm">
            {EMAIL_HELP}
          </p>
          <Input
            ref={field}
            id={`${id}-address`}
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            required
            maxLength={254}
            value={address}
            aria-describedby={`${id}-help${problem ? ` ${id}-problem` : ''}`}
            aria-invalid={problem ? true : undefined}
            className="h-12 text-base"
            onChange={(e) => setAddress(e.target.value)}
          />
          {problem && (
            <p id={`${id}-problem`} role="alert" className="text-destructive text-sm">
              {problem}
            </p>
          )}
          <Button type="submit" className="h-12 w-full text-base" disabled={sending}>
            {sending ? 'Sending…' : 'Send me the quote'}
          </Button>
          <button
            type="button"
            className="inline-flex min-h-12 items-center justify-center underline"
            disabled={sending}
            onClick={() => {
              setAddress('')
              setProblem(null)
              setEmailing(false)
              setFocusTo('button')
            }}
          >
            Cancel
          </button>
        </form>
      )}
      <output aria-live="polite" className="block text-sm">
        {sentTo && (
          <>
            <span className="block font-medium">Sent to {sentTo}.</span>
            <span className="block">
              Not there in a few minutes? Check your spam folder, or use Share.
            </span>
          </>
        )}
      </output>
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
