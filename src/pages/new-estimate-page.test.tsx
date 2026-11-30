import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import App from '@/App'
import { businessRow, seedSession, stubFetch } from '@/test/fake-backend'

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

beforeEach(() => {
  seedSession()
  stubFetch(({ path }) =>
    path.startsWith('/rest/v1/businesses') ? { json: [businessRow()] } : undefined,
  )
})

afterEach(() => {
  window.localStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('the notes box', () => {
  it('is set up for dictation: tall, sentence case, spellcheck, no cap below what can be read', async () => {
    renderAt('/new')
    const box = await screen.findByLabelText('The job')
    expect(box.tagName).toBe('TEXTAREA')
    expect(box).toHaveAttribute('autocapitalize', 'sentences')
    expect(box).toHaveAttribute('spellcheck', 'true')
    expect(box).toHaveAttribute('maxlength', '20000')
    expect(
      screen.getByText('Tap the microphone on your keyboard and talk through the job, or type it.'),
    ).toBeInTheDocument()
  })

  it('never writes into the box while it is focused: the caret and text survive the autosave', async () => {
    const user = userEvent.setup()
    renderAt('/new')
    const box = (await screen.findByLabelText('The job')) as HTMLTextAreaElement
    await user.click(box)
    await user.keyboard('Strip out the bathroom')

    // From here on, any write to the field's value by the app would be a dictation-breaking reset.
    const setter = vi.spyOn(HTMLTextAreaElement.prototype, 'value', 'set')
    box.setSelectionRange(5, 5)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 700))
    })
    expect(setter).not.toHaveBeenCalled()
    expect(box).toHaveFocus()
    expect(box.value).toBe('Strip out the bathroom')
    expect(box.selectionStart).toBe(5)
    expect(window.localStorage.getItem('q3.estimates.unsentNotes')).toBe('Strip out the bathroom')
  })

  it('brings back what was in the box when the app is opened again', async () => {
    window.localStorage.setItem('q3.estimates.unsentNotes', 'Half-dictated kitchen job')
    renderAt('/new')
    expect(await screen.findByLabelText('The job')).toHaveValue('Half-dictated kitchen job')
  })

  it('asks for a few words before reading an empty box', async () => {
    const user = userEvent.setup()
    renderAt('/new')
    await user.click(await screen.findByRole('button', { name: 'Read my notes' }))
    expect(
      await screen.findByText('Say or type a few words about the job first.'),
    ).toBeInTheDocument()
  })

  it('says so gently near the limit', async () => {
    window.localStorage.setItem('q3.estimates.unsentNotes', 'x'.repeat(19_000))
    renderAt('/new')
    expect(await screen.findByText(/close to the most one estimate can read/)).toBeInTheDocument()
  })
})
