import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import App from './App'
import { businessRow, seedSession, stubFetch } from './test/fake-backend'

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
  window.localStorage.clear()
  vi.unstubAllGlobals()
})

describe('signed out', () => {
  it('shows the landing page with the price, and no claim either way about top-ups', async () => {
    stubFetch(() => undefined)
    renderAt('/')
    expect(
      await screen.findByRole('heading', { name: 'Do the work. Not the paperwork.' }),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'Your first 3 estimates are free. After that, €1 per estimate, charged only when your customer opens it. Put €10 in and we add €10: that is 20 estimates. No subscription.',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByText(/opening soon|open soon/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/usage|token/i)).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Sign in or register' })).toHaveAttribute(
      'href',
      '/sign-in',
    )
    expect(screen.getByRole('link', { name: 'Privacy' })).toHaveAttribute('href', '/privacy')
    expect(screen.getByRole('link', { name: 'Terms' })).toHaveAttribute('href', '/terms')
  })

  it('sends signed-in screens to sign-in', async () => {
    stubFetch(() => undefined)
    renderAt('/home')
    expect(await screen.findByRole('heading', { name: 'Sign in or register' })).toBeInTheDocument()
  })

  it('labels the legal pages as drafts', async () => {
    stubFetch(() => undefined)
    renderAt('/privacy')
    expect(await screen.findByText(/Draft, not yet in force/)).toBeInTheDocument()
    expect(screen.getByText(/\[seller's legal name\]/)).toBeInTheDocument()
  })
})

describe('sign-in', () => {
  async function askForCode() {
    const user = userEvent.setup()
    renderAt('/sign-in')
    await user.type(await screen.findByLabelText('Email'), 'trader@example.com')
    await user.click(screen.getByRole('button', { name: 'Send code' }))
    return user
  }

  it('checks the email before sending', async () => {
    const calls = stubFetch(() => undefined)
    const user = userEvent.setup()
    renderAt('/sign-in')
    await user.type(await screen.findByLabelText('Email'), 'not-an-email')
    await user.click(screen.getByRole('button', { name: 'Send code' }))
    expect(await screen.findByText(/Enter your email address/)).toBeInTheDocument()
    expect(calls.filter((c) => c.path.includes('/otp'))).toHaveLength(0)
  })

  it('sends a code, then says when the code is wrong or out of date', async () => {
    const calls = stubFetch(({ path }) => {
      if (path.startsWith('/auth/v1/otp')) return { json: {} }
      if (path.startsWith('/auth/v1/verify'))
        return {
          status: 403,
          json: { code: 403, error_code: 'otp_expired', msg: 'Token has expired or is invalid' },
        }
    })
    const user = await askForCode()
    expect(await screen.findByRole('heading', { name: 'Enter your code' })).toBeInTheDocument()
    expect(calls.find((c) => c.path.startsWith('/auth/v1/otp'))?.body).toMatchObject({
      email: 'trader@example.com',
      create_user: true,
    })
    expect(screen.getByRole('button', { name: /Send a new code in \d+s/ })).toBeDisabled()

    await user.type(screen.getByLabelText('Six-digit code'), '123456')
    expect(await screen.findByText(/That code did not work/)).toBeInTheDocument()
  })

  it('says when too many codes have been asked for', async () => {
    stubFetch(({ path }) => {
      if (path.startsWith('/auth/v1/otp'))
        return {
          status: 429,
          json: {
            code: 429,
            error_code: 'over_email_send_rate_limit',
            msg: 'For security purposes, you can only request this after 37 seconds.',
          },
        }
    })
    await askForCode()
    expect(
      await screen.findByText('Too many codes asked for. Wait 37 seconds, then try again.'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Enter your code' })).not.toBeInTheDocument()
  })

  it('remembers the code step if the app is closed while the trader checks their mail', async () => {
    window.localStorage.setItem(
      'q3.estimates.pendingSignIn',
      JSON.stringify({ email: 'trader@example.com', sentAt: Date.now() - 120_000 }),
    )
    stubFetch(() => undefined)
    renderAt('/sign-in')
    expect(await screen.findByRole('heading', { name: 'Enter your code' })).toBeInTheDocument()
    expect(screen.getByText('trader@example.com')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send a new code' })).toBeEnabled()
  })
})

describe('signed in', () => {
  it('sends a trader with no business to setup', async () => {
    seedSession()
    stubFetch(({ path }) => (path.startsWith('/rest/v1/businesses') ? { json: [] } : undefined))
    renderAt('/home')
    expect(await screen.findByRole('heading', { name: 'Set up your business' })).toBeInTheDocument()
  })

  it('shows home with one main action and an empty history', async () => {
    seedSession()
    stubFetch(({ path }) =>
      path.startsWith('/rest/v1/businesses')
        ? { json: [businessRow()] }
        : path.startsWith('/rest/v1/estimates')
          ? { json: [] }
          : undefined,
    )
    renderAt('/home')
    expect(await screen.findByRole('heading', { name: 'Murphy Plastering' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'New estimate' })).toHaveAttribute('href', '/new')
    expect(screen.queryByRole('link', { name: /Record|Type it/ })).not.toBeInTheDocument()
    expect(await screen.findByText('No estimates yet')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Your account' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Settings' })).not.toBeInTheDocument()
  })

  it('shows an error with Try again when the business cannot load', async () => {
    seedSession()
    stubFetch(({ path }) =>
      path.startsWith('/rest/v1/businesses')
        ? { status: 500, json: { message: 'down', code: 'XX000' } }
        : undefined,
    )
    renderAt('/home')
    expect(await screen.findByText(/Could not load your business details/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })

  it('opens settings on a VAT setting it does not know, without failing', async () => {
    seedSession()
    stubFetch(({ path }) =>
      path.startsWith('/rest/v1/businesses')
        ? { json: [businessRow({ tax_mode: 'reverse_charge', some_new_column: 1 })] }
        : undefined,
    )
    renderAt('/settings')
    expect(await screen.findByRole('heading', { name: 'Your usual pricing' })).toBeInTheDocument()
    expect(screen.getByText(/set by a newer version of Q3 Estimates/)).toBeInTheDocument()
    expect(screen.queryByLabelText('Business name')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Your daily pay (€)')).toHaveValue('300')
    // €300 a day, worked out by the pricing library: 20 days a month, no time off.
    expect(screen.getByText('At €300 a day, 20 days a month:')).toBeInTheDocument()
    expect(screen.getByText('€72,000', { selector: 'dd' })).toBeInTheDocument()
    // A row from before the plan columns reads as 20 days and no time off.
    expect(screen.getByLabelText('Days a month')).toHaveValue(20)
  })

  it('saves setup, never prefilling a VAT rate', async () => {
    seedSession()
    const calls = stubFetch(({ method, path, body }) => {
      if (path.startsWith('/rest/v1/trader_profiles'))
        return method === 'POST' ? { status: 201, json: body } : { json: [] }
      if (!path.startsWith('/rest/v1/businesses')) return undefined
      if (method === 'GET') return { json: [] }
      return { status: 201, json: { ...businessRow(), ...(body as object) } }
    })
    const user = userEvent.setup()
    renderAt('/setup')
    await user.type(await screen.findByLabelText('Business name'), 'Murphy Plastering')
    await user.click(screen.getByRole('radio', { name: /Plus VAT/ }))
    const rate = screen.getByLabelText('VAT rate (%)')
    expect(rate).toHaveValue('')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Enter the VAT rate you charge, like 13.5.')).toBeInTheDocument()

    // The two quick picks are required too.
    expect(screen.getByText('Pick at least one trade.')).toBeInTheDocument()
    expect(screen.getByText('Pick at least one county.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Plasterer' }))
    await user.click(screen.getByRole('button', { name: 'Dublin' }))

    await user.type(rate, '13.5')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('heading', { name: 'Murphy Plastering' })).toBeInTheDocument()
    expect(
      calls.find((c) => c.method === 'POST' && c.path.startsWith('/rest/v1/trader_profiles'))?.body,
    ).toMatchObject({ trades: ['plasterer'], counties: ['dublin'] })
    expect(
      calls.find((c) => c.method === 'POST' && c.path.startsWith('/rest/v1/businesses'))?.body,
    ).toMatchObject({
      name: 'Murphy Plastering',
      tax_mode: 'plus',
      tax_rate_pct: 13.5,
      range_pct: 10,
      daily_rate_cents: null,
    })
  })
})
