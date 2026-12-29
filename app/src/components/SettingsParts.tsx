import { useState } from 'react'
import { C, MONO, EYEBROW } from '../theme'
import { Button } from './controls'

/** Shared controls keep their behavior; these overrides apply only inside Settings. */
export const SETTINGS_STYLES = `
.settings-page, .settings-page * { box-sizing: border-box; }
.settings-page { font-size: 13px; line-height: 20px; }
.settings-page button, .settings-page input, .settings-page select, .settings-page textarea { font-family: inherit; }
.settings-rows > .settings-row:has(~ .settings-row) { border-bottom: 1px solid ${C.hair}; }
.settings-content input[type="checkbox"] { appearance: none; width: 14px; height: 14px; border-radius: 4px; border: 1px solid #F0F0EC33; }
.settings-content input[type="checkbox"]:checked { border-color: ${C.accent}; background: ${C.accent} url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath d='m3 6 2 2 4-4' fill='none' stroke='%231E1830' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") center no-repeat; }
.settings-content input[type="number"] { font-family: ${MONO}; }
.settings-content .settings-admin .settings-row { min-height: 48px; }
`

export const mono = MONO

export const field: React.CSSProperties = {
  height: 32,
  padding: '0 12px',
  borderRadius: 10,
  border: 'none',
  background: C.hair,
  color: C.text,
  fontSize: 13,
  lineHeight: '20px'
}

/** Save, replace, or clear one encrypted provider key. */
export function ApiKeyField({
  configured,
  placeholder,
  busy,
  onSave,
  onClear
}: {
  configured: boolean
  placeholder: string
  busy: boolean
  /** Resolves true once the key is stored, which is when the draft is cleared. */
  onSave: (key: string) => Promise<boolean>
  onClear: () => void
}) {
  const [draft, setDraft] = useState('')
  const [replace, setReplace] = useState(false)

  if (configured && !replace) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 14, flex: 1, minWidth: 0 }}>
        <span style={{ flex: 1, fontFamily: mono, fontSize: 12, lineHeight: '16px', color: C.textMuted }}>••••••••</span>
        <Button size="settings" variant="ghost" onClick={() => setReplace(true)}>
          Replace
        </Button>
        <Button size="settings" variant="danger" disabled={busy} onClick={onClear}>
          Clear
        </Button>
      </div>
    )
  }

  return (
    <form
      style={{ display: 'flex', gap: 8, flex: 1, minWidth: 0 }}
      onSubmit={(e) => {
        e.preventDefault()
        void onSave(draft).then((saved) => {
          if (!saved) return
          setDraft('')
          setReplace(false)
        })
      }}
    >
      <input
        className="bf-input bf-focus"
        type="password"
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        style={{ ...field, flex: 1, minWidth: 0, fontFamily: mono }}
      />
      <Button size="settings" type="submit" variant="primary" disabled={busy || !draft.trim()}>
        Save
      </Button>
      {configured && (
        <Button size="settings" type="button" variant="ghost" onClick={() => setReplace(false)}>
          Cancel
        </Button>
      )}
    </form>
  )
}


export const settingsEyebrow: React.CSSProperties = { ...EYEBROW, fontWeight: 400 }

/** Uppercase eyebrow over one group; `aside` sits on the right of the eyebrow. */
export function Group({
  title,
  count,
  aside,
  foot,
  children
}: {
  title: string
  count?: string
  aside?: React.ReactNode
  foot?: string
  children: React.ReactNode
}) {
  return (
    <section style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, minHeight: 24, paddingBottom: 8 }}>
        <span style={settingsEyebrow}>{title}</span>
        {count && <span style={{ fontSize: 11, lineHeight: '16px', color: C.faint }}>{count}</span>}
        <span style={{ flex: 1 }} />
        {aside}
      </div>
      {children}
      {foot && <span style={{ fontSize: 13, lineHeight: '20px', fontWeight: 300, paddingTop: 8, color: C.faint, textWrap: 'pretty' }}>{foot}</span>}
    </section>
  )
}

/** Unboxed rows; only adjacent setting rows receive a separator. */
export function Rows({ children }: { children: React.ReactNode }) {
  return <div className="settings-rows" style={{ minWidth: 0 }}>{children}</div>
}

export const ROW: React.CSSProperties = {
  display: 'flex', alignItems: 'center', justifyContent: 'space-between',
  gap: 24, minHeight: 56, padding: '6px 0'
}

export function Blurb({ children }: { children: React.ReactNode }) {
  return (
    <div style={{ paddingBottom: 12, fontSize: 13, lineHeight: '20px', fontWeight: 300, color: C.textMuted, textWrap: 'pretty' }}>
      {children}
    </div>
  )
}

/** Title and description on the left, the control on the right. */
export function Setting({
  title,
  hint,
  icon,
  width,
  children
}: {
  title: string
  hint?: string
  icon?: React.ReactNode
  width?: number
  children: React.ReactNode
}) {
  return (
    <div className="settings-row" style={ROW}>
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
          {icon}
          {title}
        </span>
        {hint && <span style={{ fontSize: 13, lineHeight: '20px', fontWeight: 300, color: C.textMuted, textWrap: 'pretty' }}>{hint}</span>}
      </div>
      <div style={{ width, flex: 'none', minWidth: 0 }}>{children}</div>
    </div>
  )
}

/** Fixed-width label with its control or value beside it. */
export function Field({ label, width = 100, children }: { label: string; width?: number; children: React.ReactNode }) {
  return (
    <div className="settings-row" style={ROW}>
      <span style={{ width, flex: 'none', fontSize: 13 }}>{label}</span>
      {children}
    </div>
  )
}

export function Value({ children }: { children: React.ReactNode }) {
  return <span style={{ flex: 1, minWidth: 0, fontFamily: mono, fontSize: 12, lineHeight: '16px', color: C.textMuted }}>{children}</span>
}

export function RefreshButton({ title, disabled, onClick }: { title: string; disabled?: boolean; onClick: () => void }) {
  return (
    <Button size="settings" variant="ghost" aria-label={title} title={title} disabled={disabled} onClick={onClick}>
      Refresh
    </Button>
  )
}

export function StatusText({ busy, ok, error }: { busy: boolean; ok?: string | null; error?: string | null }) {
  if (busy) return <span style={{ fontSize: 12, color: C.faint }}>Working…</span>
  if (error) return <span style={{ fontSize: 12, color: C.red }}>{error}</span>
  if (ok) return <span style={{ fontSize: 12, color: C.green }}>{ok}</span>
  return null
}

export const ActionRow = ({ children }: { children: React.ReactNode }) => (
  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, padding: '12px 0 0' }}>
    {children}
  </div>
)
