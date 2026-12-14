import type { VoiceErrorCode, VoiceEvent } from '@shared/types'

export type DictationStatus = 'idle' | 'starting' | 'installing' | 'listening' | 'stopping'

export interface Dictation {
  status: DictationStatus
  /** Text still being recognized, shown dimmed and replaced as it settles. */
  partial: string
  /** Microphone loudness from 0 to 1 while listening. */
  level: number
  error: string | null
}

export const DICTATION_IDLE: Dictation = { status: 'idle', partial: '', level: 0, error: null }

/** Silence after the last recognized words before dictation stops and the message is sent. */
export const AUTO_SEND_MS = 4_000

const ERRORS: Record<VoiceErrorCode, string> = {
  denied: 'Dictation needs Microphone and Speech Recognition access for Farol in System Settings › Privacy & Security.',
  unsupported: 'This Mac cannot transcribe your language on-device.',
  'no-model': 'On-device dictation is not set up. Turn on Dictation in System Settings › Keyboard to download it.',
  failed: 'Dictation stopped unexpectedly.'
}

/** The next dictation state, and settled text to put in the draft. */
export function dictationStep(state: Dictation, event: VoiceEvent): { state: Dictation; text?: string } {
  switch (event.type) {
    case 'installing':
      return { state: { ...state, status: 'installing' } }
    case 'ready':
      return { state: { ...state, status: state.status === 'stopping' ? 'stopping' : 'listening' } }
    case 'level':
      return { state: { ...state, level: event.value } }
    case 'partial':
      return { state: { ...state, partial: event.text } }
    case 'final':
      return { state: { ...state, partial: '' }, text: event.text.trim() || undefined }
    case 'end':
      return { state: DICTATION_IDLE }
    case 'error':
      return { state: { ...DICTATION_IDLE, error: ERRORS[event.code] } }
  }
}

/** Appends dictated text to the draft with one space between them. */
export function appendDictated(draft: string, text: string): string {
  if (!draft || /\s$/.test(draft)) return draft + text
  return `${draft} ${text}`
}
