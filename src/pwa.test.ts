import { act, renderHook } from '@testing-library/react'
import { setReloadForTests, updateArrived, useUnsavedChanges, useUpdateWaiting } from './pwa'

describe('updates and unsaved forms', () => {
  it('reloads at once when nothing is unsaved', () => {
    const reload = vi.fn()
    setReloadForTests(reload)
    updateArrived()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('waits while a form is dirty, then reloads once it is saved', () => {
    const reload = vi.fn()
    setReloadForTests(reload)
    const form = renderHook(({ dirty }) => useUnsavedChanges(dirty), {
      initialProps: { dirty: true },
    })
    const waiting = renderHook(() => useUpdateWaiting())

    act(() => updateArrived())
    expect(reload).not.toHaveBeenCalled()
    expect(waiting.result.current).toBe(true)

    act(() => form.rerender({ dirty: false }))
    expect(reload).toHaveBeenCalledTimes(1)
    expect(waiting.result.current).toBe(false)
  })

  it('treats a form that has gone away as saved', () => {
    const reload = vi.fn()
    setReloadForTests(reload)
    const form = renderHook(() => useUnsavedChanges(true))
    act(() => updateArrived())
    expect(reload).not.toHaveBeenCalled()
    act(() => form.unmount())
    expect(reload).toHaveBeenCalledTimes(1)
  })
})
