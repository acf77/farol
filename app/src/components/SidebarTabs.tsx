import type { KeyboardEvent, ReactNode } from 'react'
import { C, MONO } from '../theme'
import { gitBadge, type GitRailState } from '../git-rail'

export type SidebarTab = 'pipelines' | 'changes' | 'prs'

const TABS: { value: SidebarTab; label: string }[] = [
  { value: 'pipelines', label: 'Pipelines' },
  { value: 'changes', label: 'Changes' },
  {value: 'prs',label: 'PRs'}
]

/** DOM ids carry a per-Sidebar prefix (React `useId`), since every open project keeps its own Sidebar mounted. */
export const tabId = (idPrefix: string, tab: SidebarTab): string => `${idPrefix}-sidebar-tab-${tab}`
export const panelId = (idPrefix: string, tab: SidebarTab): string => `${idPrefix}-sidebar-panel-${tab}`

/** The count beside "Changes": amber for changes, red for conflicts. */
function CountBadge({count,variant}:{count:number;variant:'attention'|'changes'|'conflicts'}) {
  const conflict = variant !== 'changes'
  return (
    <span
      data-variant={variant}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        boxSizing: 'border-box',
        minWidth: 16,
        height: 16,
        padding: '0 5px',
        borderRadius: 8,
        fontFamily: MONO,
        fontSize: 11,
        lineHeight: '16px',
        textAlign: 'center',
        background: conflict ? '#FF625A26' : '#FFBE2E26',
        color: conflict ? C.red : C.yellow
      }}
    >
      {count}
    </span>
  )
}

/** Pipelines | Changes | PRs, at the top of the right column. */
export default function SidebarTabs({ tab, onTab, git, idPrefix, attention, trailing }: { trailing?: ReactNode; attention?: number; tab: SidebarTab; onTab: (tab: SidebarTab) => void; git: GitRailState | null | undefined; idPrefix: string }) {
  const badge = gitBadge(git)
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const index = TABS.findIndex(t => t.value === tab)
    const next = TABS[(index + (event.key === 'ArrowLeft' ? -1 : 1) + TABS.length) % TABS.length].value
    onTab(next)
    const buttons = event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')
    buttons[TABS.findIndex((t) => t.value === next)]?.focus()
  }
  return (
    <div
      role="tablist"
      aria-label="Right column"
      onKeyDown={onKeyDown}
      style={{ display: 'flex', alignItems: 'flex-start', gap: 14, flex: 'none', width: '100%', height: 36, boxSizing: 'border-box', padding: '0 16px', borderBottom: `1px solid ${C.hair}` }}
    >
      {TABS.map(({ value, label }) => {
        const on = value === tab
        return (
          <button
            key={value}
            id={tabId(idPrefix, value)}
            type="button"
            role="tab"
            aria-selected={on}
            aria-controls={panelId(idPrefix, value)}
            tabIndex={on ? 0 : -1}
            className={`bf-focus bf-sidebar-tab${on ? ' is-active' : ''}`}
            onClick={() => onTab(value)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              height: 36,
              boxSizing: 'border-box',
              margin: 0,
              padding: 0,
              border: 0,
              borderBottom: `1px solid ${on ? C.accent : 'transparent'}`,
              background: 'transparent',
              fontFamily: 'inherit',
              fontSize: 13,
              lineHeight: '20px',
              color: on ? C.text : C.textMuted,
              cursor: 'pointer'
            }}
          >
            {label}
            {value === 'prs' && !!attention && <CountBadge count={attention} variant="attention" />}
            {value === 'changes' && badge && <CountBadge count={badge.count} variant={badge.conflict?'conflicts':'changes'} />}
          </button>
        )
      })}
      {trailing && <div style={{ marginLeft: 'auto', height: 36, display: 'flex', alignItems: 'center' }}>{trailing}</div>}
    </div>
  )
}
