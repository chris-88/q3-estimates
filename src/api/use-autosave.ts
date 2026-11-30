import { useEffect, useState } from 'react'

/*
 * Debounced autosave. Each change bumps a revision; after `delay` the latest value is written.
 * One write at a time; a change during a write is written after it. A failed write keeps the
 * edits on screen and retries with backoff (at once when the phone comes back online). `flush`
 * writes now and resolves true once everything is saved, for leaving the screen. Leaving the
 * screen with something unsaved writes it in the background.
 */

export type SaveStatus = 'saved' | 'pending' | 'saving' | 'retrying'

type Saver<T> = {
  change: (value: T) => void
  flush: () => Promise<boolean>
  dispose: () => void
  setSave: (save: (value: T) => Promise<void>) => void
}

export function createSaver<T>(
  initialSave: (value: T) => Promise<void>,
  onStatus: (status: SaveStatus) => void,
  delay: number,
): Saver<T> {
  let save = initialSave
  let latest: { value: T; revision: number } | null = null
  let revision = 0
  let savedRevision = 0
  let writing: Promise<boolean> | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let retries = 0

  const clear = () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }

  async function writeOnce(): Promise<boolean> {
    const target = latest
    if (!target || target.revision <= savedRevision) return true
    onStatus('saving')
    try {
      await save(target.value)
      savedRevision = Math.max(savedRevision, target.revision)
      retries = 0
      return true
    } catch {
      retries += 1
      onStatus('retrying')
      clear()
      timer = setTimeout(() => void write(), Math.min(30_000, 2000 * 2 ** Math.min(retries - 1, 4)))
      return false
    }
  }

  async function write(): Promise<boolean> {
    while (writing) await writing
    writing = writeOnce()
    const ok = await writing
    writing = null
    if (!ok) return false
    if (revision > savedRevision) return write()
    onStatus('saved')
    return true
  }

  const online = () => {
    if (revision > savedRevision) {
      clear()
      void write()
    }
  }
  if (typeof window !== 'undefined') window.addEventListener('online', online)

  return {
    change(value) {
      revision += 1
      latest = { value, revision }
      if (retries === 0) onStatus('pending')
      clear()
      timer = setTimeout(() => void write(), delay)
    },
    flush() {
      clear()
      return write()
    },
    dispose() {
      if (typeof window !== 'undefined') window.removeEventListener('online', online)
      clear()
      if (revision > savedRevision) void write()
    },
    setSave(next) {
      save = next
    },
  }
}

export function useAutosave<T>(save: (value: T) => Promise<void>, delay = 800) {
  const [status, setStatus] = useState<SaveStatus>('saved')
  const [saver] = useState(() => createSaver(save, setStatus, delay))
  useEffect(() => saver.setSave(save), [saver, save])
  useEffect(() => () => saver.dispose(), [saver])
  return { status, change: saver.change, flush: saver.flush, dirty: status !== 'saved' }
}
