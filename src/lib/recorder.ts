import { useCallback, useEffect, useRef, useState } from 'react'
import { MAX_AUDIO_PROCESS_BYTES, MAX_AUDIO_SECONDS } from '@/lib/estimate'

/*
 * Recording on the phone with MediaRecorder. Feature-detected: no MediaRecorder or no
 * getUserMedia is "unsupported"; a refused microphone is "denied". Stops by itself at the
 * 3-minute cap. The recording stays in memory until the trader processes or discards it.
 */

export type RecorderState =
  | { status: 'idle' }
  | { status: 'unsupported' }
  | { status: 'requesting' }
  | { status: 'denied' }
  | { status: 'failed' }
  | { status: 'recording'; seconds: number }
  | { status: 'recorded'; blob: Blob; seconds: number; tooBig: boolean }

const TYPES = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus']

export function recordingSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.MediaRecorder === 'function' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function'
  )
}

function pickType(): string | undefined {
  const isTypeSupported = window.MediaRecorder.isTypeSupported?.bind(window.MediaRecorder)
  return isTypeSupported ? TYPES.find((t) => isTypeSupported(t)) : undefined
}

/** "1:05" */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds))
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}

export function useRecorder(maxSeconds = MAX_AUDIO_SECONDS) {
  const [state, setState] = useState<RecorderState>(() =>
    recordingSupported() ? { status: 'idle' } : { status: 'unsupported' },
  )
  const recorder = useRef<MediaRecorder | null>(null)
  const stream = useRef<MediaStream | null>(null)
  const chunks = useRef<Blob[]>([])
  const startedAt = useRef(0)
  const timer = useRef<number | null>(null)

  const release = useCallback(() => {
    if (timer.current !== null) window.clearInterval(timer.current)
    timer.current = null
    stream.current?.getTracks().forEach((track) => track.stop())
    stream.current = null
  }, [])

  useEffect(() => () => release(), [release])

  const stop = useCallback(() => {
    if (recorder.current?.state === 'recording') recorder.current.stop()
  }, [])

  const start = useCallback(async () => {
    if (!recordingSupported()) {
      setState({ status: 'unsupported' })
      return
    }
    setState({ status: 'requesting' })
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch (error) {
      const name = error instanceof DOMException ? error.name : ''
      setState({
        status:
          name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError'
            ? 'denied'
            : 'failed',
      })
      return
    }
    const type = pickType()
    let media: MediaRecorder
    try {
      // 128 kbit/s or less, so a full 3 minutes stays under what `process` accepts.
      media = new MediaRecorder(stream.current, {
        audioBitsPerSecond: 64_000,
        ...(type ? { mimeType: type } : {}),
      })
    } catch {
      release()
      setState({ status: 'failed' })
      return
    }
    chunks.current = []
    media.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.current.push(event.data)
    }
    media.onstop = () => {
      const seconds = Math.min(maxSeconds, (Date.now() - startedAt.current) / 1000)
      const blob = new Blob(chunks.current, { type: media.mimeType || type || 'audio/webm' })
      release()
      setState({ status: 'recorded', blob, seconds, tooBig: blob.size > MAX_AUDIO_PROCESS_BYTES })
    }
    recorder.current = media
    startedAt.current = Date.now()
    media.start(1000)
    setState({ status: 'recording', seconds: 0 })
    timer.current = window.setInterval(() => {
      const seconds = (Date.now() - startedAt.current) / 1000
      if (seconds >= maxSeconds) {
        stop()
        return
      }
      setState({ status: 'recording', seconds })
    }, 250)
  }, [maxSeconds, release, stop])

  const discard = useCallback(() => {
    chunks.current = []
    setState({ status: 'idle' })
  }, [])

  return { state, start, stop, discard }
}
