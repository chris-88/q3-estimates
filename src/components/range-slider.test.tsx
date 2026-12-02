import { useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { RangeSlider, sliderPosition } from './range-slider'

function Harness({ start, onSave }: { start: number | null; onSave?: (v: number) => void }) {
  const [value, setValue] = useState(start)
  return (
    <RangeSlider
      value={value}
      onChange={(v) => {
        setValue(v)
        onSave?.(v)
      }}
    />
  )
}

describe('the price range slider', () => {
  // Arrow keys and dragging are native to the range input; the e2e checks them in a browser.
  it('has a label and a value text with the €4,000 example', () => {
    const saved: number[] = []
    render(<Harness start={10} onSave={(v) => saved.push(v)} />)
    const slider = screen.getByRole('slider', { name: 'Price range' })
    expect(slider).toHaveAttribute('min', '0')
    expect(slider).toHaveAttribute('max', '25')
    expect(slider).toHaveAttribute('step', '1')
    expect(slider).toHaveAttribute(
      'aria-valuetext',
      '10 percent: a €4,000.00 job reads €3,600.00 – €4,400.00',
    )
    fireEvent.change(slider, { target: { value: '11' } })
    expect(saved.at(-1)).toBe(11)
    expect(screen.getByText('€3,560.00 – €4,440.00')).toBeInTheDocument()
  })

  it('keeps a saved value above 25% until moved, and says so', () => {
    const saved: number[] = []
    render(<Harness start={30} onSave={(v) => saved.push(v)} />)
    expect(screen.getByText('± 30%')).toBeInTheDocument()
    expect(screen.getByText(/Your saved range is 30%/)).toBeInTheDocument()
    expect(saved).toEqual([])
    fireEvent.change(screen.getByRole('slider', { name: 'Price range' }), {
      target: { value: '20' },
    })
    expect(saved).toEqual([20])
    expect(screen.queryByText(/Your saved range is/)).not.toBeInTheDocument()
  })

  it('places the thumb within 0 to 25', () => {
    expect(sliderPosition(null)).toBe(10)
    expect(sliderPosition(40)).toBe(25)
    expect(sliderPosition(12.5)).toBe(13)
  })
})
