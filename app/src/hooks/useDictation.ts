import { useEffect, useRef, useState } from 'react'
import type { VoiceMessage } from '@shared/types'
import { AUTO_SEND_MS, DICTATION_IDLE, dictationStep, type Dictation } from '../dictation'

const BUSY = 'Dictation is not available on this computer.'
const FAILED = 'Dictation could not start.'

export interface DictationControl extends Dictation {
  available: boolean
  /** Whole seconds left before the message is sent, while silence follows recognized words. */
  countdown: number | null
  toggle: () => void
  /** Keeps listening but does not send on its own until new words arrive. */
  cancelAutoSend: () => void
}

/**
 * On-device dictation for one composer. Settled text goes to `onText`; after AUTO_SEND_MS of silence
 * following recognized words, dictation stops, its last words settle, and `onAutoSend` runs.
 */
export function useDictation(onText: (text: string) => void, onAutoSend: () => void): DictationControl {
  const [state, setState] = useState<Dictation>(DICTATION_IDLE)
  const [available, setAvailable] = useState(false)
  // When words were last recognized in this session; null when nothing waits to be sent.
  const [heardAt, setHeardAt] = useState<number | null>(null)
  const [countdown, setCountdown] = useState<number | null>(null)
  const [sendDue, setSendDue] = useState(false)
  const autoSendingRef = useRef(false)
  // The id of the session this composer started: it reads and stops only that one.
  const sessionRef = useRef<number | null>(null)
  // Events can beat the reply to start(); they wait here until the session id is known.
  const earlyRef = useRef<VoiceMessage[] | null>(null)
  const mountedRef = useRef(true)
  const stateRef = useRef(state)
  const onTextRef = useRef(onText)
  const onAutoSendRef = useRef(onAutoSend)
  onTextRef.current = onText
  onAutoSendRef.current = onAutoSend

  const update = (next: Dictation): void => {
    stateRef.current = next
    if (mountedRef.current) setState(next)
  }
  const stop = (session: number): void => {
    window.farol.voice.stop(session).catch(() => {})
  }
  const stopOwn = (): void => {
    update({ ...stateRef.current, status: 'stopping' })
    setHeardAt(null)
    if (sessionRef.current !== null) stop(sessionRef.current)
  }

  const apply = ({ session, event }: VoiceMessage): void => {
    if (session !== sessionRef.current) return
    const next = dictationStep(stateRef.current, event)
    if (next.state.status === 'idle') {
      sessionRef.current = null
      setHeardAt(null)
      if (autoSendingRef.current && event.type === 'end') setSendDue(true)
      autoSendingRef.current = false
    } else if ((event.type === 'partial' || event.type === 'final') && next.state.status === 'listening') {
      setHeardAt(Date.now())
    }
    update(next.state)
    if (next.text) onTextRef.current(next.text)
  }

  useEffect(() => {
    mountedRef.current = true
    setAvailable(window.farol.platform === 'darwin')
    const off = window.farol.voice.onEvent((message) => {
      if (earlyRef.current) earlyRef.current.push(message)
      else apply(message)
    })
    return () => {
      off()
      mountedRef.current = false
      if (sessionRef.current !== null) stop(sessionRef.current)
      sessionRef.current = null
    }
  }, [])

  // Counts the silence down; at zero, stop so the last words settle, then send on `end`.
  useEffect(() => {
    if (heardAt === null) return setCountdown(null)
    const tick = (): void => {
      const left = AUTO_SEND_MS - (Date.now() - heardAt)
      if (left > 0) return setCountdown(Math.ceil(left / 1000))
      setCountdown(null)
      autoSendingRef.current = true
      stopOwn()
    }
    tick()
    const timer = setInterval(tick, 200)
    return () => clearInterval(timer)
  }, [heardAt])

  // Runs after the render that put the final words in the draft.
  useEffect(() => {
    if (!sendDue) return
    setSendDue(false)
    onAutoSendRef.current()
  }, [sendDue])

  const toggle = (): void => {
    const { status } = stateRef.current
    if (status === 'stopping' || status === 'starting') return
    if (status !== 'idle') return stopOwn()
    update({ ...DICTATION_IDLE, status: 'starting' })
    earlyRef.current = []
    const takeEarly = (): VoiceMessage[] => {
      const early = earlyRef.current ?? []
      earlyRef.current = null
      return early
    }
    window.farol.voice.start().then(
      (session) => {
        const early = takeEarly()
        if (session === null) return update({ ...DICTATION_IDLE, error: BUSY })
        // Unmounted while starting: the session is nobody's, so end it.
        if (!mountedRef.current) return stop(session)
        sessionRef.current = session
        for (const message of early) apply(message)
      },
      () => {
        takeEarly()
        update({ ...DICTATION_IDLE, error: FAILED })
      }
    )
  }

  return { ...state, available, countdown, toggle, cancelAutoSend: () => setHeardAt(null) }
}
