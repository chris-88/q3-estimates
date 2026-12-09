import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import App from '@/App'
import { stubFetch } from '@/test/fake-backend'

const TOKEN = 'a'.repeat(43)

const snapshot = {
  schemaVersion: 1,
  business: {
    name: 'Murphy Plastering',
    logoUrl: null,
    initials: 'MP',
    phone: '087 123 4567',
    email: null,
  },
  jobTitle: 'Bathroom refit',
  inclusions: ['Strip out'],
  exclusions: [],
  exclusionsNoneSpecified: true,
  assumptions: [],
  customerSupplied: ['Tiles'],
  range: { lowerCents: 334125, upperCents: 408375 },
  taxLabel: 'VAT included',
  estimateDate: '2026-11-30',
  notice: 'This is an estimate, not a fixed-price quotation.',
}

function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
  document.head.querySelectorAll('meta[name=robots]').forEach((m) => m.remove())
})

describe('the customer page', () => {
  it('shows only the sender before the tap, then the scope before the price', async () => {
    const calls = stubFetch(({ path }) => {
      if (path.endsWith('/functions/v1/public-estimate'))
        return {
          json: {
            status: 'available',
            business: { name: 'Murphy Plastering', logoUrl: null, initials: 'MP' },
          },
        }
      if (path.endsWith('/functions/v1/public-estimate-view'))
        return { json: { status: 'viewed', estimate: snapshot } }
    })
    const user = userEvent.setup()
    renderAt(`/e/${TOKEN}`)
    expect(
      await screen.findByRole('heading', { name: 'Murphy Plastering has sent you an estimate' }),
    ).toBeInTheDocument()
    expect(screen.queryByText('Bathroom refit')).not.toBeInTheDocument()
    expect(document.head.querySelector('meta[name=robots]')).toHaveAttribute(
      'content',
      'noindex, nofollow',
    )
    expect(document.title).not.toMatch(/Bathroom/)
    expect(calls.filter((c) => c.path.endsWith('-view'))).toHaveLength(0)
    expect(calls[0]?.body).toEqual({ token: TOKEN })

    await user.click(screen.getByRole('button', { name: 'View estimate' }))
    expect(await screen.findByRole('heading', { name: 'Bathroom refit' })).toBeInTheDocument()
    expect(screen.getByText('None specified.')).toBeInTheDocument()
    expect(screen.getByText('€3,341.25 – €4,083.75')).toBeInTheDocument()
    const text = document.body.textContent ?? ''
    expect(text.indexOf('Strip out')).toBeLessThan(text.indexOf('€3,341.25'))
    expect(calls.filter((c) => c.path.endsWith('-view'))).toHaveLength(1)
    expect(window.localStorage.length).toBe(0)
  })

  it('says not available for an invalid, expired or withdrawn link', async () => {
    stubFetch(({ path }) =>
      path.endsWith('/public-estimate') ? { json: { status: 'not_available' } } : undefined,
    )
    renderAt(`/e/${TOKEN}`)
    expect(
      await screen.findByRole('heading', { name: 'This estimate is not available' }),
    ).toBeInTheDocument()
  })

  it('does not call the server for a token that cannot be one', async () => {
    const calls = stubFetch(() => undefined)
    renderAt('/e/short')
    expect(
      await screen.findByRole('heading', { name: 'This estimate is not available' }),
    ).toBeInTheDocument()
    expect(calls.filter((c) => c.path.includes('functions'))).toHaveLength(0)
  })

  it('explains a rate limit with Try again', async () => {
    stubFetch(() => ({ status: 429, json: { error: 'rate_limited' } }))
    renderAt(`/e/${TOKEN}`)
    expect(await screen.findByText(/Too many tries/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })
})

describe('the customer answers (round 13)', () => {
  const landing = {
    status: 'available',
    business: { name: 'Murphy Plastering', logoUrl: null, initials: 'MP' },
  }
  const answeredAt = '2026-12-08T14:20:00Z'

  it('confirms in place, sends once with the message, then shows it as plain text', async () => {
    const calls = stubFetch(({ path, body }) => {
      if (path.endsWith('/functions/v1/public-estimate')) return { json: landing }
      if (path.endsWith('/functions/v1/public-estimate-view'))
        return { json: { status: 'viewed', estimate: snapshot, response: null } }
      if (path.endsWith('/functions/v1/public-estimate-respond')) {
        const b = body as { answer: string; message: string | null }
        return {
          json: {
            status: 'answered',
            response: { answer: b.answer, message: b.message, answeredAt },
          },
        }
      }
    })
    const user = userEvent.setup()
    renderAt(`/e/${TOKEN}`)
    await user.click(await screen.findByRole('button', { name: 'View estimate' }))
    expect(await screen.findByRole('heading', { name: 'What would you like to do?' })).toBeVisible()
    // The first tap sends nothing: a panel opens, focus on its heading.
    await user.click(screen.getByRole('button', { name: "Yes, I'd like a quote" }))
    expect(
      screen.getByRole('heading', { name: 'Ask Murphy Plastering for a quote?' }),
    ).toHaveFocus()
    expect(calls.filter((c) => c.path.endsWith('-respond'))).toHaveLength(0)
    // Go back restores the two answers, focus on the one tapped.
    await user.click(screen.getByRole('button', { name: 'Go back' }))
    expect(screen.getByRole('button', { name: "Yes, I'd like a quote" })).toHaveFocus()
    await user.click(screen.getByRole('button', { name: "Yes, I'd like a quote" }))
    await user.type(
      screen.getByLabelText('Anything to add? (optional)'),
      '<b>please</b>{enter}after 4',
    )
    expect(screen.getByText('21 of 500')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: "Send: yes, I'd like a quote" }))
    expect(await screen.findByText('You asked for a quote on 8 Dec at 14:20.')).toBeInTheDocument()
    // Focus moves to the answer once sent, never left on the page.
    expect(
      screen.getByText('You asked for a quote on 8 Dec at 14:20.').closest('output'),
    ).toHaveFocus()
    expect(calls.filter((c) => c.path.endsWith('-respond'))).toHaveLength(1)
    expect(calls.find((c) => c.path.endsWith('-respond'))?.body).toEqual({
      token: TOKEN,
      answer: 'wants_quote',
      message: '<b>please</b>\nafter 4',
    })
    // Shown as typed, never as markup.
    expect(screen.getByText(/Your message: “<b>please<\/b>/)).toBeInTheDocument()
    expect(document.querySelector('b')).toBeNull()
    expect(screen.queryByRole('button', { name: /I'd like a quote/ })).not.toBeInTheDocument()
  })

  it('reads an answer and fields this build does not know', async () => {
    const stored = { answer: 'callback', message: null, answeredAt, mood: 1 }
    stubFetch(({ path }) => {
      if (path.endsWith('/functions/v1/public-estimate'))
        return { json: { ...landing, response: stored } }
      if (path.endsWith('/functions/v1/public-estimate-view'))
        return { json: { status: 'viewed', estimate: snapshot, response: stored } }
    })
    const user = userEvent.setup()
    renderAt(`/e/${TOKEN}`)
    expect(await screen.findByText('You answered this estimate on 8 Dec.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'View estimate' }))
    expect(
      await screen.findByText('You answered this estimate on 8 Dec at 14:20.'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /I'd like a quote/ })).not.toBeInTheDocument()
  })

  it('on a conflict shows what was answered first', async () => {
    stubFetch(({ path }) => {
      if (path.endsWith('/functions/v1/public-estimate')) return { json: landing }
      if (path.endsWith('/functions/v1/public-estimate-view'))
        return { json: { status: 'viewed', estimate: snapshot } }
      if (path.endsWith('/functions/v1/public-estimate-respond'))
        return {
          status: 409,
          json: {
            error: 'conflict',
            response: { answer: 'declined', message: null, answeredAt: '2026-12-08T09:05:00Z' },
          },
        }
    })
    const user = userEvent.setup()
    renderAt(`/e/${TOKEN}`)
    await user.click(await screen.findByRole('button', { name: 'View estimate' }))
    await user.click(await screen.findByRole('button', { name: "Yes, I'd like a quote" }))
    await user.click(screen.getByRole('button', { name: "Send: yes, I'd like a quote" }))
    expect(
      await screen.findByText("On 8 Dec at 09:05 you told Murphy Plastering you won't go ahead."),
    ).toBeInTheDocument()
    expect(screen.getByText('This estimate was already answered.')).toBeInTheDocument()
  })
})

describe('an earlier answer, and a dead link that was answered (round 13e)', () => {
  const landing = {
    status: 'available',
    business: { name: 'Murphy Plastering', logoUrl: null, initials: 'MP' },
  }
  const at = '2026-12-08T14:20:00Z'

  it('a revised link notes the earlier answer above fresh answers', async () => {
    stubFetch(({ path }) => {
      if (path.endsWith('/functions/v1/public-estimate')) return { json: landing }
      if (path.endsWith('/functions/v1/public-estimate-view'))
        return {
          json: {
            status: 'viewed',
            estimate: snapshot,
            earlierResponse: { answer: 'wants_quote', answeredAt: at, extra: true },
          },
        }
    })
    const user = userEvent.setup()
    renderAt(`/e/${TOKEN}`)
    await user.click(await screen.findByRole('button', { name: 'View estimate' }))
    expect(
      await screen.findByText(
        'You asked for a quote on 8 Dec. This is an updated estimate, so you can answer again.',
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: "Yes, I'd like a quote" })).toBeInTheDocument()
  })

  it('an unknown earlier answer reads as answered', async () => {
    stubFetch(({ path }) => {
      if (path.endsWith('/functions/v1/public-estimate')) return { json: landing }
      if (path.endsWith('/functions/v1/public-estimate-view'))
        return {
          json: {
            status: 'viewed',
            estimate: snapshot,
            earlierResponse: { answer: 'call_me', answeredAt: at },
          },
        }
    })
    const user = userEvent.setup()
    renderAt(`/e/${TOKEN}`)
    await user.click(await screen.findByRole('button', { name: 'View estimate' }))
    expect(
      await screen.findByText(
        'You answered an earlier version on 8 Dec. This is an updated estimate, so you can answer again.',
      ),
    ).toBeInTheDocument()
  })

  it('a dead link that was answered keeps the answer and the contact, nothing else', async () => {
    stubFetch(({ path }) =>
      path.endsWith('/functions/v1/public-estimate')
        ? {
            json: {
              status: 'not_available',
              answered: {
                answer: 'declined',
                answeredAt: at,
                business: { name: 'Murphy Plastering', phone: '087 123 4567', email: null },
                newer: 'field',
              },
            },
          }
        : undefined,
    )
    renderAt(`/e/${TOKEN}`)
    expect(
      await screen.findByRole('heading', { name: 'This estimate is no longer available' }),
    ).toBeInTheDocument()
    // Whose estimate it was: the sender mark (initials, as the contract returns no logo) above.
    expect(screen.getByText('MP')).toBeInTheDocument()
    expect(
      screen.getByText(
        "On 8 Dec you told Murphy Plastering you won't go ahead. Murphy Plastering has your answer.",
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '087 123 4567' })).toHaveAttribute(
      'href',
      'tel:0871234567',
    )
    expect(screen.queryByText(/€/)).not.toBeInTheDocument()
  })

  it('an unknown answer on a dead link reads as answered; without one, as today', async () => {
    const answered = {
      answer: 'maybe',
      answeredAt: at,
      business: { name: 'Murphy Plastering', phone: null, email: null },
    }
    stubFetch(({ path }) =>
      path.endsWith('/functions/v1/public-estimate')
        ? { json: { status: 'not_available', answered } }
        : undefined,
    )
    const first = renderAt(`/e/${TOKEN}`)
    expect(
      await screen.findByText(
        'You answered this estimate on 8 Dec. Murphy Plastering has your answer.',
      ),
    ).toBeInTheDocument()
    first.unmount()
    vi.unstubAllGlobals()
    stubFetch(({ path }) =>
      path.endsWith('/functions/v1/public-estimate')
        ? { json: { status: 'not_available' } }
        : undefined,
    )
    renderAt(`/e/${TOKEN}`)
    expect(
      await screen.findByRole('heading', { name: 'This estimate is not available' }),
    ).toBeInTheDocument()
    expect(screen.queryByText(/has your answer/)).not.toBeInTheDocument()
  })
})

describe('three options (round 15)', () => {
  const options = [
    {
      key: 'basic',
      name: 'Standard',
      summary: 'A sound job',
      points: ['Good fittings'],
      priceCents: 950000,
    },
    {
      key: 'middle',
      name: 'Upgraded',
      summary: 'Better fittings',
      points: ['<b>more</b>'],
      priceCents: 1000000,
      // Round 15c: the server's deposit for a pick of this option.
      deposit: { pct: 10, cents: 100000 },
    },
    { key: 'top', name: 'Premium', summary: 'Our best', points: ['Best'], priceCents: 1045000 },
  ]
  const landing = {
    json: {
      status: 'available',
      business: { name: 'Murphy Plastering', logoUrl: null, initials: 'MP' },
    },
  }

  it('offers three equal choices, cheapest first; the confirm names the price and the deposit', async () => {
    const calls = stubFetch(({ path }) => {
      if (path.endsWith('/functions/v1/public-estimate')) return landing
      if (path.endsWith('/functions/v1/public-estimate-view'))
        return {
          json: {
            status: 'viewed',
            estimate: { ...snapshot, range: { lowerCents: 950000, upperCents: 1045000 } },
            presentation: 'options',
            options: [options[2], options[0], options[1]],
            newer: { field: true },
          },
        }
      if (path.endsWith('/functions/v1/public-estimate-choose'))
        return { status: 429, json: { error: 'rate_limited' } }
    })
    const user = userEvent.setup()
    renderAt(`/e/${TOKEN}`)
    await user.click(await screen.findByRole('button', { name: 'View estimate' }))
    expect(await screen.findByRole('heading', { name: 'Choose an option' })).toBeInTheDocument()
    expect(screen.queryByText('€9,500 – €10,450')).not.toBeInTheDocument()
    expect(
      screen.getByText(/Choosing one gets you a quote at that price\. Prices include VAT\./),
    ).toBeInTheDocument()
    const buttons = screen.getAllByRole('button', { name: /^Choose / })
    expect(buttons.map((b) => b.textContent)).toEqual([
      'Choose Standard',
      'Choose Upgraded',
      'Choose Premium',
    ])
    expect(screen.queryByText(/popular|recommended/i)).not.toBeInTheDocument()
    // Free text is text: the markup shows as typed.
    expect(screen.getByText('<b>more</b>')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Choose Upgraded' }))
    const heading = screen.getByRole('heading', { name: 'Choose Upgraded for €10,000?' })
    expect(heading).toHaveFocus()
    expect(
      screen.getByText('A 10% deposit of €1,000 is required to get a start date.'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('The work is agreed between you and Murphy Plastering.'),
    ).toBeInTheDocument()
    await user.type(screen.getByLabelText('Anything to add? (optional)'), 'Mornings')
    await user.click(screen.getByRole('button', { name: 'Send: I choose Upgraded' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/Too many tries/)
    expect(screen.getByLabelText('Anything to add? (optional)')).toHaveValue('Mornings')
    const sent = calls.filter((c) => c.path.endsWith('-choose'))
    expect(sent).toHaveLength(1)
    expect(sent[0]?.body).toEqual({ token: TOKEN, choice: 'middle', message: 'Mornings' })

    await user.click(screen.getByRole('button', { name: 'Go back' }))
    expect(screen.getByRole('button', { name: 'Choose Upgraded' })).toHaveFocus()
  })

  it('an older server with no deposit: the line says 10% without an amount, never one worked out here', async () => {
    stubFetch(({ path }) => {
      if (path.endsWith('/functions/v1/public-estimate')) return landing
      if (path.endsWith('/functions/v1/public-estimate-view'))
        return {
          json: { status: 'viewed', estimate: snapshot, presentation: 'options', options },
        }
    })
    const user = userEvent.setup()
    renderAt(`/e/${TOKEN}`)
    await user.click(await screen.findByRole('button', { name: 'View estimate' }))
    await user.click(await screen.findByRole('button', { name: 'Choose Premium' }))
    expect(screen.getByText('A 10% deposit is required to get a start date.')).toBeInTheDocument()
  })

  it('an unknown presentation reads as the range the snapshot carries', async () => {
    stubFetch(({ path }) => {
      if (path.endsWith('/functions/v1/public-estimate')) return landing
      if (path.endsWith('/functions/v1/public-estimate-view'))
        return { json: { status: 'viewed', estimate: snapshot, presentation: 'tiers', options } }
    })
    const user = userEvent.setup()
    renderAt(`/e/${TOKEN}`)
    await user.click(await screen.findByRole('button', { name: 'View estimate' }))
    expect(await screen.findByText('€3,341.25 – €4,083.75')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Choose an option' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: "Yes, I'd like a quote" })).toBeInTheDocument()
  })

  it('an old range page whose yes meets an options estimate says so gently', async () => {
    stubFetch(({ path }) => {
      if (path.endsWith('/functions/v1/public-estimate')) return landing
      if (path.endsWith('/functions/v1/public-estimate-view'))
        return { json: { status: 'viewed', estimate: snapshot } }
      if (path.endsWith('/functions/v1/public-estimate-respond'))
        return { status: 409, json: { error: 'options_estimate' } }
    })
    const user = userEvent.setup()
    renderAt(`/e/${TOKEN}`)
    await user.click(await screen.findByRole('button', { name: 'View estimate' }))
    await user.click(await screen.findByRole('button', { name: "Yes, I'd like a quote" }))
    await user.click(screen.getByRole('button', { name: "Send: yes, I'd like a quote" }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This estimate now offers options to choose from. Reload the page to see them.',
    )
  })
})
