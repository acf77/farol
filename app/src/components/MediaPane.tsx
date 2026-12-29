import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { ProjectMedia } from '@shared/media'
import type { ProjectFsResult } from '@shared/types'
import { fileName } from '../code'
import type { MediaTarget } from '../hooks/useMediaPane'
import { C, ELLIPSIS, PANE } from '../theme'

const FIT = { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' } as const

function Note({ role, children }: { role?: 'alert' | 'status'; children: ReactNode }) {
  return (
    <div role={role} style={{ color: C.textMuted, fontSize: 13, textAlign: 'center' }}>
      {children}
    </div>
  )
}

/** A video that stops when its project goes off screen, where nobody could pause it. */
function Video({ url, active, onError }: { url: string; active: boolean; onError: () => void }) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    if (!active) ref.current?.pause()
  }, [active])
  return <video ref={ref} src={url} controls playsInline onError={onError} style={FIT} />
}

function MediaView({ target: { cwd, path }, active }: { target: MediaTarget; active: boolean }) {
  const [media, setMedia] = useState<ProjectFsResult<ProjectMedia> | null>(null)

  useEffect(() => {
    let live = true
    let url: string | undefined
    const release = (): void => {
      if (url) void window.farol.project.releaseMedia(url).catch(() => undefined)
    }
    const settle = (result: ProjectFsResult<ProjectMedia>): void => {
      if (result.ok) url = result.url
      if (live) setMedia(result)
      else release()
    }
    window.farol.project
      .openMedia(cwd, path)
      .then(settle, () => settle({ ok: false, error: 'Could not read this file.' }))
    return () => {
      live = false
      release()
    }
  }, [cwd, path])

  if (!media) return <Note role="status">Opening…</Note>
  if (!media.ok) return <Note role="alert">{media.error}</Note>
  const unreadable = (): void => setMedia({ ok: false, error: `Farol cannot show this ${media.kind}. Its format may not be supported.` })
  return media.kind === 'video' ? (
    <Video url={media.url} active={active} onError={unreadable} />
  ) : (
    <img src={media.url} alt={fileName(path)} onError={unreadable} style={FIT} />
  )
}

/** An image or video of the project, opened from a link in Chat. */
export default function MediaPane({
  target,
  active,
  onClose
}: {
  target: MediaTarget | null
  /** The pane is on screen. */
  active: boolean
  onClose: () => void
}) {
  return (
    <div style={{ ...PANE, flex: '1 1 100%' }}>
      <div
        style={{
          flex: 'none',
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          height: 34,
          padding: '0 8px 0 14px',
          borderBottom: `1px solid ${C.hair}`,
          color: C.textMuted,
          fontSize: 12
        }}
      >
        <span title={target?.path} style={{ flex: 1, minWidth: 0, ...ELLIPSIS }}>
          {target ? fileName(target.path) : 'Media'}
        </span>
        <button
          type="button"
          className="bf-focus bf-icon-btn"
          aria-label="Close media"
          title="Close (⌘W)"
          onClick={onClose}
          style={{ width: 24, height: 24, padding: 0, border: 'none', borderRadius: 6, background: 'transparent', color: C.textMuted, fontSize: 16, lineHeight: 1, cursor: 'pointer' }}
        >
          ×
        </button>
      </div>
      <div style={{ flex: 1, minHeight: 0, boxSizing: 'border-box', padding: 16, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        {target ? (
          <MediaView key={target.nonce} target={target} active={active} />
        ) : (
          <Note>Click an image or video link in Chat to open it here.</Note>
        )}
      </div>
    </div>
  )
}
