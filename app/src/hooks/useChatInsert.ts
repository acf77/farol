import { useCallback, useRef, useState } from 'react'
import type { Surface } from '../workspace-layout'

/** Text waiting to join the chat's draft (an element picked in the Browser), until the composer takes it. */
export function useChatInsert(reveal: (surface: Surface) => void) {
  const [chatInsert, setChatInsert] = useState<{ text: string; nonce: number } | undefined>(undefined)
  const insertSeq = useRef(0)
  const addToChat = useCallback(
    (text: string) => {
      setChatInsert({ text, nonce: ++insertSeq.current })
      reveal('chat')
    },
    [reveal]
  )
  const chatInserted = useCallback((nonce: number) => setChatInsert((prev) => (prev?.nonce === nonce ? undefined : prev)), [])

  return { chatInsert, addToChat, chatInserted }
}
