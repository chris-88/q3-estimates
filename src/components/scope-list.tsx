import { useId, useState } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { newItemId, type ScopeItem } from '@/lib/estimate'

/*
 * One list of the scope (what's included, not included, assumptions, customer-supplied). Each
 * line has a tick (only ticked lines go to the customer), its text, and Remove. A suggested line
 * from the reading arrives unticked and says so; editing its words counts as checking it.
 */
export function ScopeList({
  title,
  hint,
  items,
  onChange,
  addLabel,
  children,
  hideTitle = false,
  removeOnly = false,
}: {
  title: string
  hint?: string
  items: ScopeItem[]
  onChange: (items: ScopeItem[]) => void
  addLabel: string
  children?: React.ReactNode
  /** Inside a fold whose own line already names it: the title is kept for screen readers only. */
  hideTitle?: boolean
  /** Lines that are all his own (the quote's scope): only the ✕, no tick as well. */
  removeOnly?: boolean
}) {
  const id = useId()
  const [draft, setDraft] = useState('')
  const toCheck = items.filter((item) => !item.confirmed).length

  function update(itemId: string, change: Partial<ScopeItem>) {
    onChange(items.map((item) => (item.id === itemId ? { ...item, ...change } : item)))
  }

  function add() {
    const text = draft.trim()
    if (!text) return
    onChange([
      ...items,
      { id: newItemId(), text: text.slice(0, 300), confirmed: true, source: 'trader' },
    ])
    setDraft('')
  }

  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-2">
        {hideTitle ? (
          // The heading is already outside (a fold or the quote's own): name the list, no repeat.
          <span id={`${id}-title`} className="sr-only">
            {title}
          </span>
        ) : (
          <h3 id={`${id}-title`} className="text-base font-medium">
            {title}
          </h3>
        )}
        {toCheck > 0 && (
          <span className="border-primary rounded-sm border px-1.5 text-sm font-medium">
            {toCheck} to check
          </span>
        )}
      </div>
      {hint && <p className="text-muted-foreground text-sm">{hint}</p>}
      {items.length > 0 && (
        <ul className="flex flex-col gap-2">
          {items.map((item, index) => (
            <li
              key={item.id}
              className={
                item.confirmed
                  ? 'flex items-center gap-2'
                  : 'border-primary bg-soft flex flex-col gap-1 rounded-md border border-dashed p-2'
              }
            >
              {!item.confirmed && (
                <span className="text-sm font-medium">Suggested from your notes: tick to keep</span>
              )}
              <div className="flex w-full items-center gap-2">
                {!removeOnly && (
                  <label className="flex size-12 shrink-0 cursor-pointer items-center justify-center">
                    <input
                      type="checkbox"
                      className="size-5"
                      checked={item.confirmed}
                      onChange={(event) => update(item.id, { confirmed: event.target.checked })}
                    />
                    <span className="sr-only">
                      Keep line {index + 1} of {title}
                    </span>
                  </label>
                )}
                <Input
                  aria-label={`${title}, line ${index + 1}`}
                  value={item.text}
                  maxLength={300}
                  className="h-12 flex-1 text-base"
                  onChange={(event) =>
                    update(item.id, { text: event.target.value, confirmed: true })
                  }
                />
                <Button
                  type="button"
                  variant="ghost"
                  className="size-12 shrink-0"
                  aria-label={`Remove line ${index + 1} of ${title}`}
                  onClick={() => onChange(items.filter((other) => other.id !== item.id))}
                >
                  <X aria-hidden="true" className="size-5" />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-center gap-2">
        <Input
          aria-label={addLabel}
          placeholder={addLabel}
          value={draft}
          maxLength={300}
          className="h-12 flex-1 text-base"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              add()
            }
          }}
        />
        <Button type="button" variant="outline" className="h-12 px-4" onClick={add}>
          Add
        </Button>
      </div>
      {children}
    </section>
  )
}
