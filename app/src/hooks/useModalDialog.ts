import { useLayoutEffect, useRef, type RefObject } from 'react'

/**
 * Show a `<dialog>` as a modal while `open`, focus `focusRef`, and give focus back to where it
 * was when the dialog closes — unless the user moved it somewhere else in the meantime.
 */
export function useModalDialog(open: boolean, focusRef: RefObject<HTMLElement>): RefObject<HTMLDialogElement> {
  const dialogRef = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (!open || !dialog) return
    const previousFocus = document.activeElement
    dialog.showModal()
    focusRef.current?.focus({ preventScroll: true })
    return () => {
      const restore = dialog.contains(document.activeElement) || document.activeElement === document.body
      dialog.close()
      if (restore && previousFocus instanceof HTMLElement && previousFocus.isConnected) {
        previousFocus.focus({ preventScroll: true })
      }
    }
  }, [open, focusRef])
  return dialogRef
}
