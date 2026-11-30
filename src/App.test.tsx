import { render, screen } from '@testing-library/react'
import App from './App'

describe('App', () => {
  it('shows the wordmark, the line and "Coming soon."', () => {
    render(<App />)
    expect(screen.getByAltText('Q3 Interiors')).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Do the work. Not the paperwork.' }),
    ).toBeInTheDocument()
    expect(screen.getByText('Coming soon.')).toBeInTheDocument()
  })
})
