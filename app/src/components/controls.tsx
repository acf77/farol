import { useEffect, useRef, useState } from 'react'
import type { AppSettings } from '@shared/types'
import {
  AI_LABELS,
  aiModelLabel,
  aiSelectionLabel,
  normalizeAi,
  normalizeModel,
  chatPickerProviders,
  pickerProviders,
  providerModels,
  type AiModel,
  type AiProvider
} from '@shared/ai'
import { filterModels, groupModels } from '@shared/agent-models'
import { C, ELLIPSIS } from '../theme'
import { CaretLeft, CheckIcon, ChevronDown, ChevronRight } from './icons'

/**
 * Shared interactive primitives.
 *
 * DESIGN.md gives the app one button vocabulary, one segmented control and one
 * checkbox; before this file each surface grew its own. Everything here is
 * keyboard reachable and carries a visible focus ring, which inline-styled
 * <div onClick> could not.
 */

/** Heights: `sm` for toolbar chrome, `md` for primary actions (DESIGN.md button-primary). */
export type BtnSize = 'sm' | 'md' | 'settings'
export type BtnVariant = 'primary' | 'secondary' | 'ghost' | 'danger'

const HEIGHT: Record<BtnSize, number> = { sm: 26, md: 32, settings: 32 }

function variantStyle(v: BtnVariant, disabled?: boolean): React.CSSProperties {
  if (v === 'primary') {
    return {
      border: 'none',
      background: disabled ? 'rgba(207, 184, 255, 0.28)' : C.accent,
      color: C.accentInk,
      fontWeight: 500
    }
  }
  if (v === 'secondary') {
    return {
      border: `1px solid ${C.hair}`,
      background: C.sidebar,
      color: C.textSoft
    }
  }
  if (v === 'danger') {
    return { border: 'none', background: 'transparent', color: C.red }
  }
  return { border: 'none', background: 'transparent', color: C.textSoft }
}

function settingsButtonStyle(variant: BtnVariant): React.CSSProperties {
  const textAction = variant === 'ghost' || variant === 'danger'
  return {
    padding: textAction ? 0 : '0 14px', borderRadius: 16,
    ...(variant === 'primary' ? {} : { background: 'transparent' }),
    color: variant === 'danger' ? C.red : variant === 'primary' ? C.accentInk : textAction ? C.textMuted : C.text,
    lineHeight: '20px', fontWeight: textAction ? 400 : 500
  }
}

export function CopyCode({ code }: { code: string }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  return (
    <button
      type="button"
      className="bf-focus bf-hover-fill"
      aria-label="Copy code"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(code)
        } catch {
          return
        }
        setCopied(true)
        clearTimeout(timer.current)
        timer.current = setTimeout(() => setCopied(false), 1400)
      }}
      style={{
        flex: 'none',
        minWidth: 52,
        padding: '4px 9px',
        borderRadius: 7,
        border: `1px solid ${C.hair}`,
        background: C.panel,
        color: C.textSoft,
        fontFamily: 'inherit',
        fontSize: 12,
        cursor: 'pointer'
      }}
    >
      {copied ? 'Copied' : 'Copy'}
    </button>
  )
}

export function Button({
  variant = 'secondary',
  size = 'sm',
  children,
  className,
  style,
  ...rest
}: {
  variant?: BtnVariant
  size?: BtnSize
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const hoverClass =
    variant === 'primary' ? 'bf-btn-primary' : variant === 'danger' ? 'bf-danger' : 'bf-hover-fill'
  return (
    <button
      {...rest}
      className={`bf-focus ${hoverClass}${className ? ` ${className}` : ''}`}
      style={{
        height: HEIGHT[size],
        padding: size === 'sm' ? '0 11px' : '0 16px',
        borderRadius: size === 'sm' ? 8 : 999,
        fontSize: 13,
        cursor: rest.disabled ? 'default' : 'pointer',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        whiteSpace: 'nowrap',
        ...variantStyle(variant, rest.disabled),
        ...(size === 'settings' ? settingsButtonStyle(variant) : {}),
        ...style
      }}
    >
      {children}
    </button>
  )
}

/**
 * A destructive action that arms on first press and commits on the second.
 *
 * Deleting a pipeline rewrites `.farol/pipelines.json`, a file meant to be
 * committed and shared, and there is no undo — so the button asks once, in
 * place. Escape, blur or six seconds of hesitation disarm it. A modal would be
 * the lazy answer here and DESIGN.md rules it out.
 */
export function ConfirmButton({
  onConfirm,
  label,
  confirmLabel,
  title,
  size = 'sm',
  style
}: {
  onConfirm: () => void
  label: React.ReactNode
  confirmLabel: string
  title?: string
  size?: BtnSize
  style?: React.CSSProperties
}) {
  const [armed, setArmed] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const disarm = (): void => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    setArmed(false)
  }

  useEffect(() => {
    if (!armed) return
    timer.current = setTimeout(() => setArmed(false), 6000)
    return () => {
      if (timer.current) clearTimeout(timer.current)
    }
  }, [armed])

  if (!armed) {
    return (
      <Button variant="danger" size={size} title={title} onClick={() => setArmed(true)} style={style}>
        {label}
      </Button>
    )
  }

  return (
    <span
      style={{ display: 'inline-flex', alignItems: 'center', gap: 6, ...style }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) disarm()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          disarm()
        }
      }}
    >
      <span style={{ fontSize: 11, color: C.textMuted, whiteSpace: 'nowrap' }}>{confirmLabel}</span>
      <Button
        variant="danger"
        size={size}
        autoFocus
        onClick={() => {
          disarm()
          onConfirm()
        }}
        style={{ background: 'rgba(255, 98, 90,0.14)' }}
      >
        Delete
      </Button>
      <Button variant="ghost" size={size} onClick={disarm}>
        Cancel
      </Button>
    </span>
  )
}

/**
 * One segmented control for the whole app. Arrow keys move between options, as
 * a radio group should — the previous native <select> in the sidebar and the
 * div-based segments on the canvas disagreed about both looks and keyboard.
 */
function settingsSegmentStyle(compact: boolean, on: boolean): React.CSSProperties {
  return {
    minWidth: compact ? 56 : 84, height: compact ? 24 : 28, padding: compact ? 0 : '0 12px', borderRadius: 8,
    fontSize: compact ? 12 : 13, lineHeight: compact ? '16px' : '20px', fontWeight: 400, letterSpacing: 'normal',
    background: on ? '#F0F0EC24' : 'transparent', color: on ? C.text : C.textMuted
  }
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  tone = 'neutral',
  size = 'default',
  label,
  style
}: {
  options: readonly { value: T; label: string }[]
  value: T
  onChange: (v: T) => void
  tone?: 'neutral' | 'ai'
  size?: 'default' | 'settings' | 'settings-compact'
  label?: string
  style?: React.CSSProperties
}) {
  const activeBg = tone === 'ai' ? 'rgba(184, 148, 255,0.22)' : 'rgba(255,255,255,0.14)'
  const activeFg = tone === 'ai' ? C.purpleSoft : '#fff'
  const buttons = useRef(new Map<T, HTMLButtonElement>())

  const move = (dir: 1 | -1): T | undefined => {
    const i = options.findIndex((o) => o.value === value)
    const next = options[(i + dir + options.length) % options.length]
    if (!next) return undefined
    onChange(next.value)
    return next.value
  }

  return (
    <div
      role="radiogroup"
      aria-label={label}
      style={{
        display: 'flex',
        border: '1px solid #3E3E3A',
        borderRadius: 6,
        overflow: 'hidden',
        ...(size !== 'default' ? { padding: 2, border: 'none', borderRadius: 10, background: C.hair, ...(size === 'settings-compact' ? { width: 'auto' } : {}) } : {}),
        ...style
      }}
    >
      {options.map((o) => {
        const on = o.value === value
        return (
          <button
            key={o.value}
            ref={(node) => {
              if (node) buttons.current.set(o.value, node)
              else buttons.current.delete(o.value)
            }}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            className="bf-focus"
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                e.preventDefault()
                const next = move(1)
                if (next) buttons.current.get(next)?.focus()
              } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                e.preventDefault()
                const next = move(-1)
                if (next) buttons.current.get(next)?.focus()
              }
            }}
            style={{
              flex: 1,
              border: 'none',
              textAlign: 'center',
              padding: '4px 6px',
              fontSize: 10,
              fontWeight: 700,
              letterSpacing: '0.4px',
              cursor: 'pointer',
              background: on ? activeBg : 'transparent',
              color: on ? activeFg : C.textMuted,
              ...(size !== 'default' ? settingsSegmentStyle(size === 'settings-compact', on) : {})
            }}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

/** The app's one checkbox. Both call sites previously styled their own. */
export function Checkbox({
  checked,
  onChange,
  children,
  title,
  style
}: {
  checked: boolean
  onChange: (v: boolean) => void
  children: React.ReactNode
  title?: string
  style?: React.CSSProperties
}) {
  return (
    <label
      title={title}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        fontSize: 11,
        color: C.textSoft,
        cursor: 'pointer',
        ...style
      }}
    >
      <input
        type="checkbox"
        className="bf-focus"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        style={{ accentColor: C.accent, margin: 0, cursor: 'pointer', flex: 'none' }}
      />
      {children}
    </label>
  )
}

type MenuPos = { left: number; width: number; maxHeight: number } & ({ top: number } | { bottom: number })

export const CLI_MODEL_MENU_WIDTH = 260

const menuItem: React.CSSProperties = {
  display: 'flex',
  width: '100%',
  justifyContent: 'space-between',
  alignItems: 'center',
  border: 'none',
  background: 'transparent',
  cursor: 'pointer'
}

function menuPosFor(rect: DOMRect): MenuPos {
  const width = Math.min(Math.max(rect.width, CLI_MODEL_MENU_WIDTH), window.innerWidth - 16)
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))
  const below = window.innerHeight - rect.bottom
  const maxHeight = Math.max(220, (below >= 220 ? below : rect.top) - 12)
  return below >= 220
    ? { left, top: rect.bottom + 4, width, maxHeight }
    : { left, bottom: Math.max(8, window.innerHeight - rect.top + 4), width, maxHeight }
}

/** A menu is open exactly while it has a position under its trigger. */
function useMenuAnchor() {
  const [pos, setPos] = useState<MenuPos | null>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const toggle = (): void => {
    const rect = btnRef.current?.getBoundingClientRect()
    setPos(pos || !rect ? null : menuPosFor(rect))
  }
  return { btnRef, pos, toggle, close: () => setPos(null) }
}

function MenuTrigger({
  anchor,
  id,
  label,
  disabled,
  style,
  chevron,
  children
}: {
  anchor: ReturnType<typeof useMenuAnchor>
  id?: string
  label?: string
  disabled?: boolean
  style?: React.CSSProperties
  chevron?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <button
      ref={anchor.btnRef}
      id={id}
      type="button"
      className="bf-focus"
      aria-label={label}
      aria-expanded={!!anchor.pos}
      aria-haspopup="menu"
      disabled={disabled}
      onClick={anchor.toggle}
      style={{
        height: 24,
        padding: '0 8px',
        borderRadius: 4,
        border: '1px solid rgba(255,255,255,0.1)',
        background: 'rgba(255,255,255,0.05)',
        color: C.text,
        fontSize: 12,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        cursor: 'pointer',
        width: '100%',
        textAlign: 'left',
        ...style
      }}
    >
      <span style={{ minWidth: 0, ...ELLIPSIS }}>{children}</span>
      {chevron ?? <ChevronDown size={10} color={C.textMuted} style={{ flex: 'none' }} />}
    </button>
  )
}

/** Click-away backdrop plus the floating panel; Escape closes only the menu. */
function MenuShell({
  pos,
  label,
  onClose,
  footer,
  children
}: {
  pos: MenuPos
  label: string
  onClose: () => void
  /** Pinned under the list, e.g. usage for the agent being picked. */
  footer?: React.ReactNode
  children: React.ReactNode
}) {
  const place: React.CSSProperties =
    'bottom' in pos ? { left: pos.left, bottom: pos.bottom } : { left: pos.left, top: pos.top }
  return (
    <>
      <div
        aria-hidden
        onMouseDown={(e) => {
          e.preventDefault()
          onClose()
        }}
        style={{ position: 'fixed', inset: 0, zIndex: 65 }}
      />
      <div
        role="menu"
        aria-label={label}
        onMouseDown={(e) => {
          if ((e.target as HTMLElement).closest('input')) return
          e.preventDefault()
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return
          e.preventDefault()
          e.stopPropagation()
          onClose()
        }}
        style={{
          position: 'fixed',
          ...place,
          zIndex: 70,
          width: `min(${pos.width}px, calc(100vw - 16px))`,
          maxHeight: pos.maxHeight,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          background: C.panel,
          borderRadius: 8,
          boxShadow: '0 8px 24px #00000059',
          gap: 2,
          padding: 6
        }}
      >
        {children}
        {footer}
      </div>
    </>
  )
}

/** Enter never submits an enclosing form; `onEnter` lets a list take the first match. */
function MenuFilter({
  value,
  onChange,
  label,
  onEnter
}: {
  value: string
  onChange: (v: string) => void
  label: string
  onEnter?: () => void
}) {
  return (
    <input
      className="bf-input bf-focus"
      autoFocus
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key !== 'Enter') return
        e.preventDefault()
        onEnter?.()
      }}
      placeholder={`${label}…`}
      spellCheck={false}
      aria-label={label}
      style={{
        height: 24,
        margin: '4px 4px 6px',
        padding: '0 8px',
        borderRadius: 6,
        border: `1px solid ${C.border}`,
        background: C.app,
        color: C.text,
        fontSize: 12,
        flex: 'none'
      }}
    />
  )
}

function MenuItem({
  label,
  selected,
  onPick
}: {
  label: string
  selected: boolean
  onPick: () => void
}) {
  return (
    <button
      type="button"
      role="menuitem"
      className="bf-focus bf-menu-item"
      onClick={onPick}
      style={{ ...menuItem, color: selected ? C.text : C.textMuted }}
    >
      <span style={{ ...ELLIPSIS }}>{label}</span>
      {selected && <CheckIcon size={14} color={C.accent} strokeWidth={1.25} />}
    </button>
  )
}

function MenuGroupLabel({ children }: { children: React.ReactNode }) {
  return (
    <div
      style={{
        padding: '6px 10px 2px',
        fontSize: 10,
        fontWeight: 600,
        letterSpacing: '0.04em',
        textTransform: 'uppercase',
        color: C.faint
      }}
    >
      {children}
    </div>
  )
}

function ModelList({
  page,
  current,
  selectedModel,
  query,
  listed,
  onPick
}: {
  page: AiProvider
  current: AiProvider
  selectedModel?: string
  query: string
  listed: readonly AiModel[]
  onPick: (provider: AiProvider, model: string | undefined) => void
}) {
  const selectedId = page === 'cursor' ? (selectedModel ?? 'auto') : selectedModel
  const filtered = filterModels(listed, query)
  const selectedRow = listed.find((m) => m.id === selectedId)
  const visible =
    selectedRow && !filtered.some((m) => m.id === selectedRow.id) ? [selectedRow, ...filtered] : filtered
  const groups = groupModels(visible)
  const showHeaders = groups.length > 1 && groups.some((g) => g.key)
  return (
    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
      {page !== 'cursor' && !query.trim() && (
        <MenuItem
          label="Default"
          selected={page === current && !selectedModel}
          onPick={() => onPick(page, undefined)}
        />
      )}
      {visible.length === 0 && (
        <div style={{ padding: '8px 10px', fontSize: 12, color: C.faint }}>No matching models</div>
      )}
      {groups.map((group) => (
        <div key={group.key || 'models'}>
          {showHeaders && group.label ? <MenuGroupLabel>{group.label}</MenuGroupLabel> : null}
          {group.models.map((m) => (
            <MenuItem
              key={m.id}
              label={m.label}
              selected={page === current && selectedId === m.id}
              onPick={() => onPick(page, m.id)}
            />
          ))}
        </div>
      ))}
    </div>
  )
}

/**
 * One scrollable list of every provider's models as "Provider · Model" rows,
 * for the chat composer. The model rows themselves select a provider and its
 * default state is shown in the trigger instead of a "Provider · Default" row.
 */
function FlatModelList({
  providers,
  current,
  selectedModel,
  query,
  settings,
  onPick
}: {
  providers: readonly AiProvider[]
  current: AiProvider
  selectedModel?: string
  query: string
  settings?: AppSettings
  onPick: (provider: AiProvider, model: string | undefined) => void
}) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const rows = providers.flatMap((p) => {
    const listed = providerModels(p, p === current ? selectedModel : undefined, settings)
    const selectedId = p === 'cursor' ? (selectedModel ?? 'auto') : selectedModel
    const matches = (text: string) => terms.every((t) => `${AI_LABELS[p]} ${text}`.toLowerCase().includes(t))
    return listed
      .filter((m) => matches(`${m.label} ${m.id}`))
      .map((m) => ({ key: `${p}:${m.id}`, label: `${AI_LABELS[p]} · ${m.label}`, selected: p === current && selectedId === m.id, model: m.id as string | undefined, provider: p }))
  })
  return (
    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
      {rows.length === 0 && <div style={{ padding: '8px 10px', fontSize: 12, color: C.faint }}>No matching models</div>}
      {rows.map((row) => (
        <MenuItem key={row.key} label={row.label} selected={row.selected} onPick={() => onPick(row.provider, row.model)} />
      ))}
    </div>
  )
}

/**
 * Two-step picker: choose a provider, then one of its supported model ids.
 * `Default` leaves model selection to that provider; Cursor's default is Auto.
 * `locked` skips the provider page — Settings default-model rows stay on one CLI.
 * `flat` lists every provider's models in one filterable list instead (chat composer).
 * `chat` offers only the providers the chat agent runs on.
 */
export function CliModelMenu({
  provider,
  model,
  pos,
  settings,
  locked,
  flat,
  chat,
  footer,
  onPick,
  onClose
}: {
  provider: AiProvider
  model?: string
  pos: MenuPos
  settings?: AppSettings
  locked?: boolean
  flat?: boolean
  chat?: boolean
  footer?: React.ReactNode
  onPick: (provider: AiProvider, model: string | undefined) => void
  onClose: () => void
}) {
  const current = normalizeAi(provider)
  const [page, setPage] = useState<AiProvider | 'cli'>(locked ? current : 'cli')
  const [query, setQuery] = useState('')
  const selectedModel = normalizeModel(model)
  const providers = (chat ? chatPickerProviders : pickerProviders)(settings?.openrouter)

  const listed =
    page === 'cli' || flat ? [] : providerModels(page, page === current ? selectedModel : undefined, settings)

  if (flat) {
    return (
      <MenuShell pos={pos} label="Agent" onClose={onClose} footer={footer}>
        <MenuFilter value={query} onChange={setQuery} label="Filter models" />
        <FlatModelList providers={providers} current={current} selectedModel={selectedModel} query={query} settings={settings} onPick={onPick} />
      </MenuShell>
    )
  }

  return (
    <MenuShell pos={pos} label={page === 'cli' ? 'Provider' : `${AI_LABELS[page]} model`} onClose={onClose} footer={footer}>
      {page === 'cli'
        ? providers.map((p) => (
            <button
              key={p}
              type="button"
              role="menuitem"
              className="bf-focus bf-menu-item"
              onClick={() => {
                setQuery('')
                setPage(p)
              }}
              style={{
                ...menuItem,
                color: p === current ? C.text : C.textMuted
              }}
            >
              <span>{AI_LABELS[p]}</span>
              <ChevronRight size={11} color="currentColor" />
            </button>
          ))
        : (
            <>
              {!locked && (
                <button
                  type="button"
                  role="menuitem"
                  className="bf-focus bf-menu-item"
                  onClick={() => {
                    setQuery('')
                    setPage('cli')
                  }}
                  style={{
                    ...menuItem,
                    justifyContent: 'flex-start',
                    gap: 6,
                    color: C.textMuted,
                    flex: 'none'
                  }}
                >
                  <CaretLeft size={12} />
                  <span>{AI_LABELS[page]}</span>
                </button>
              )}
              <MenuFilter value={query} onChange={setQuery} label="Filter models" />
              <ModelList
                page={page}
                current={current}
                selectedModel={selectedModel}
                query={query}
                listed={listed}
                onPick={onPick}
              />
            </>
          )}
    </MenuShell>
  )
}

/** Inspector-style trigger that opens {@link CliModelMenu} under the field. */
export function CliModelDropdown({
  provider,
  model,
  settings,
  locked,
  chat,
  onChange,
  label,
  size = 'default'
}: {
  provider: AiProvider
  model?: string
  settings?: AppSettings
  locked?: boolean
  /** Offer only the providers the chat agent runs on. */
  chat?: boolean
  onChange: (provider: AiProvider, model: string | undefined) => void
  label?: string
  size?: 'default' | 'settings'
}) {
  const anchor = useMenuAnchor()
  const listed = providerModels(provider, model, settings)
  const trigger = locked
    ? (aiModelLabel(provider, model, listed) ?? 'Default — the CLI decides')
    : aiSelectionLabel(provider, model, listed)

  return (
    <>
      <MenuTrigger anchor={anchor} label={label} style={size === 'settings' ? { height: 32, padding: '0 12px', border: 'none', borderRadius: 10, background: C.hair, fontSize: 13, lineHeight: '20px' } : undefined}>
        {trigger}
      </MenuTrigger>
      {anchor.pos && (
        <CliModelMenu
          provider={provider}
          model={model}
          settings={settings}
          locked={locked}
          chat={chat}
          pos={anchor.pos}
          onPick={(p, m) => {
            onChange(p, m)
            anchor.close()
          }}
          onClose={anchor.close}
        />
      )}
    </>
  )
}

type BranchGroup = { label: string; branches: readonly string[] }

function BranchMenu({
  pos,
  value,
  groups,
  onPick,
  onClose
}: {
  pos: MenuPos
  value: string
  groups: readonly BranchGroup[]
  onPick: (branch: string) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const shown = groups
    .map((g) => ({ ...g, branches: g.branches.filter((b) => b.toLowerCase().includes(q)) }))
    .filter((g) => g.branches.length)
  return (
    <MenuShell pos={pos} label="Branch" onClose={onClose}>
      <MenuFilter
        value={query}
        onChange={setQuery}
        label="Filter branches"
        onEnter={() => {
          const first = shown[0]?.branches[0]
          if (first) onPick(first)
        }}
      />
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
        {shown.length === 0 && (
          <div style={{ padding: '8px 10px', fontSize: 12, color: C.faint }}>No matching branches</div>
        )}
        {shown.map((g) => (
          <div key={g.label}>
            <MenuGroupLabel>{g.label}</MenuGroupLabel>
            {g.branches.map((b) => (
              <MenuItem key={b} label={b} selected={b === value} onPick={() => onPick(b)} />
            ))}
          </div>
        ))}
      </div>
    </MenuShell>
  )
}

/**
 * Searchable single-select over grouped branch names, built from the same
 * menu chrome as {@link CliModelMenu}. A native <select> cannot filter.
 */
export function BranchDropdown({
  id,
  value,
  groups,
  disabled,
  onChange,
  style,
  chevron
}: {
  id?: string
  value: string
  groups: readonly BranchGroup[]
  disabled?: boolean
  onChange: (branch: string) => void
  style?: React.CSSProperties
  chevron?: React.ReactNode
}) {
  const anchor = useMenuAnchor()
  return (
    <>
      <MenuTrigger anchor={anchor} id={id} disabled={disabled} style={style} chevron={chevron}>
        {value}
      </MenuTrigger>
      {anchor.pos && (
        <BranchMenu
          pos={anchor.pos}
          value={value}
          groups={groups}
          onPick={(b) => {
            onChange(b)
            anchor.close()
          }}
          onClose={anchor.close}
        />
      )}
    </>
  )
}

/** On/off toggle; `label` is its accessible name. */
export function Switch({ checked, onChange, label, size = 'default' }: { checked: boolean; onChange: (v: boolean) => void; label: string; size?: 'default' | 'settings' }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="bf-focus"
      onClick={() => onChange(!checked)}
      style={{
        width: 32,
        height: size === 'settings' ? 18 : 19,
        padding: 2,
        border: 'none',
        borderRadius: size === 'settings' ? 9 : 10,
        flex: 'none',
        cursor: 'pointer',
        transition: 'background .15s',
        background: checked ? C.accent : size === 'settings' ? '#F0F0EC24' : C.border
      }}
    >
      <div
        style={{
          width: size === 'settings' ? 14 : 15,
          height: size === 'settings' ? 14 : 15,
          borderRadius: '50%',
          background: checked ? C.accentInk : size === 'settings' ? C.textMuted : C.textRow,
          transition: 'transform .15s',
          transform: `translateX(${checked ? (size === 'settings' ? 14 : 13) : 0}px)`
        }}
      />
    </button>
  )
}
