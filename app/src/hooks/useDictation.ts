import { useEffect, useRef, useState } from 'react'
import type { VoiceMessage } from '@shared/types'
import { DICTATION_IDLE, dictationStep, type Dictation } from '../dictation'

const BUSY = 'Dictation is already on in another chat, or is not available on this computer.'
const FAILED = 'Dictation could not start.'

/** On-device dictation for one composer; settled text goes to `onText`. Available only on a Mac. */
export function useDictation(onText: (text: string) => void): Dictation & { available: boolean; toggle: () => void } {
  const [state, setState] = useState<Dictation>(DICTATION_IDLE)
  const [available, setAvailable] = useState(false)
  // The id of the session this composer started: it reads and stops only that one.
  const sessionRef = useRef<number | null>(null)
  // Events can beat the reply to start(); they wait here until the session id is known.
  const earlyRef = useRef<VoiceMessage[] | null>(null)
  const mountedRef = useRef(true)
  const stateRef = useRef(state)
  const onTextRef = useRef(onText)
  onTextRef.current = onText

  const update = (next: Dictation): void => {
    stateRef.current = next
    if (mountedRef.current) setState(next)
  }
  const stop = (session: number): void => {
    window.farol.voice.stop(session).catch(() => {})
  }

  const apply = ({ session, event }: VoiceMessage): void => {
    if (session !== sessionRef.current) return
    const next = dictationStep(stateRef.current, event)
    if (next.state.status === 'idle') sessionRef.current = null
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

  const toggle = (): void => {
    const { status } = stateRef.current
    if (status === 'stopping' || status === 'starting') return
    if (status !== 'idle') {
      update({ ...stateRef.current, status: 'stopping' })
      if (sessionRef.current !== null) stop(sessionRef.current)
      return
    }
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

  return { ...state, available, toggle }
}
