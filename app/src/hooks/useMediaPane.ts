import { useCallback, useState } from 'react'
import type { useWorkspaceLayout } from './useWorkspaceLayout'

export interface MediaTarget {
  path: string
  /** Where the chat that linked it works, which may be a linked worktree. */
  cwd: string
  /** Goes up on every open, so opening the same file again reads it fresh. */
  nonce: number
}

/** The file in the Media pane, and the pane's place in the workspace. `cwd` is where the chat on screen works. */
export function useMediaPane(
  { reveal, close: closeSurface, show, surfaces }: Pick<ReturnType<typeof useWorkspaceLayout>, 'reveal' | 'close' | 'show' | 'surfaces'>,
  cwd: string
) {
  const [target, setTarget] = useState<MediaTarget | null>(null)
  const open = useCallback(
    (path: string) => {
      setTarget((prev) => ({ path, cwd, nonce: (prev?.nonce ?? 0) + 1 }))
      reveal('media')
    },
    [reveal, cwd]
  )
  const alone = surfaces.length === 1
  const close = useCallback(() => {
    // The last surface cannot close, so the pane gives way to the chat.
    if (alone) show('chat')
    else closeSurface('media')
  }, [alone, show, closeSurface])
  return { target, open, close }
}
