import { z } from 'zod'

/*
 * What the trader typed or said before the scope existed, kept on this device so a failed or
 * unavailable reading never loses it. The backend has no column for raw notes (see CLAUDE.md,
 * Phase 2 decisions), so typed notes live in localStorage: while typing under `UNSENT_KEY`, then
 * per estimate. Recordings are kept in memory only, for playback in this session.
 */

const UNSENT_KEY = 'q3.estimates.unsentNotes'
const noteKey = (estimateId: string) => `q3.estimates.notes.${estimateId}`

const figuresSchema = z.object({
  materialsCents: z.number().nullable(),
  days: z.number().nullable(),
  labourCents: z.number().nullable(),
  statedTotalCents: z.number().nullable(),
})
export type SuggestedFigureValues = z.infer<typeof figuresSchema>

const savedSchema = z.object({
  notes: z.string().nullable(),
  figures: figuresSchema.nullable(),
})
export type SavedNotes = z.infer<typeof savedSchema>

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, value)
  } catch {
    // Storage blocked: the text stays on screen for this session.
  }
}

export const readUnsentNotes = () => read(UNSENT_KEY) ?? ''
export const saveUnsentNotes = (text: string) => write(UNSENT_KEY, text.trim() ? text : null)

export function readSavedNotes(estimateId: string): SavedNotes | null {
  const raw = read(noteKey(estimateId))
  if (!raw) return null
  try {
    const parsed = savedSchema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export function saveNotes(estimateId: string, saved: SavedNotes) {
  write(noteKey(estimateId), JSON.stringify(saved))
}

export function forgetFigures(estimateId: string) {
  const saved = readSavedNotes(estimateId)
  if (saved) saveNotes(estimateId, { ...saved, figures: null })
}

const recordings = new Map<string, Blob>()

export const keepRecording = (estimateId: string, blob: Blob) => recordings.set(estimateId, blob)
export const recordingFor = (estimateId: string) => recordings.get(estimateId) ?? null
