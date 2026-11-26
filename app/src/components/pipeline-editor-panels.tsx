import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { AppSettings, GitOp, PipelineNode, StepType } from '@shared/types'
import { GIT_HOOK_EVENTS, aiSelectionLabel, normalizeAi } from '@shared/types'
import { GIT_OPS, gitStepError } from '@shared/git-step'
import { defaultGate, sanitizeAs } from '@shared/graph'
import { C, MONO, UI } from '../theme'
import { REMOTE_ENABLED } from '@shared/features'
import { SIGN_IN_REQUIRED } from '@shared/remote'
import { remoteAccount, useRemoteAccount } from '../remote-account'
import { useRemoteBilling } from '../remote-billing'
import { BillingButton } from './BillingButton'
import { Button, CliModelDropdown } from './controls'
import { Field, HAIR, Seg, SettingsGroup, fieldBox } from './editor-ui'
import type { EditorState } from '../types'

/** Where a pipeline's shell steps run; `local` is stored as no target. */
export const RUN_TARGETS = [
  { value: 'local', label: 'This machine' },
  { value: 'remote', label: 'Remote' }
] as const

export const HOOK_COPY: Record<string, { label: string; hint: string }> = {
  'pre-commit': { label: 'Before commit', hint: 'Runs as a pre-commit hook.' },
  'pre-push': { label: 'Before push', hint: 'Runs as a pre-push hook.' }
}

const TYPE_OPTIONS: { value: StepType; label: string }[] = [
  { value: 'shell', label: 'Shell' },
  { value: 'git', label: 'Git' },
  { value: 'ai', label: 'AI' }
]

const GROUP_LABEL: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  letterSpacing: '0.08em',
  color: C.faint,
  textTransform: 'uppercase'
}

const TEXT_BTN: React.CSSProperties = {
  padding: 0,
  border: 'none',
  background: 'transparent',
  color: C.textSoft,
  fontFamily: UI,
  fontSize: 12.5,
  fontWeight: 500,
  cursor: 'pointer'
}

const CHIP_BTN: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: '3px 9px',
  borderRadius: 20,
  border: `1px solid ${HAIR}`,
  background: 'oklch(1 0 0 / 0.04)',
  color: C.textRow,
  fontFamily: UI,
  fontSize: 11.5,
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  flex: 'none'
}

type UpdateEditor = (update: (current: EditorState) => EditorState) => void

export function runsOnLabel(editor: EditorState): string {
  return editor.target === 'remote' ? 'Remote' : 'This machine'
}

export function hooksLabel(editor: EditorState): string {
  const hooks = editor.gitHooks ?? []
  if (!hooks.length) return 'None'
  return hooks.map((e) => HOOK_COPY[e]?.label ?? e).join(', ')
}

export function chatLabel(editor: EditorState): string {
  if (editor.mandatory) return 'Mandatory'
  if (editor.autoSelectable) return 'Auto'
  return 'Manual'
}

export function problemCount(editor: EditorState, asClashSize: number): number {
  return (editor.name.trim() ? 0 : 1) + (editor.nodes.length ? 0 : 1) + asClashSize
}

export function TitleBar({
  editor,
  settingsOpen,
  onOpenSettings,
  onToggleSettings,
  onNameChange
}: {
  editor: EditorState
  settingsOpen: boolean
  onOpenSettings: () => void
  onToggleSettings: () => void
  onNameChange: (name: string) => void
}) {
  return (
    <div
      style={{
        flex: 'none',
        height: 52,
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '0 16px 0 18px',
        borderBottom: `1px solid ${HAIR}`,
        position: 'relative'
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
        <input
          className="bf-input"
          value={editor.name}
          onChange={(e) => onNameChange(e.target.value)}
          placeholder="Untitled pipeline"
          aria-label="Pipeline name"
          spellCheck={false}
          style={{
            ...fieldBox,
            width: 'auto',
            minWidth: 120,
            maxWidth: 280,
            padding: '4px 8px',
            fontWeight: 600,
            fontSize: 13.5,
            background: 'transparent',
            border: '1px solid transparent'
          }}
        />
        <PipelineChips editor={editor} onOpenSettings={onOpenSettings} />
      </div>
      <button
        type="button"
        className="bf-focus"
        aria-expanded={settingsOpen}
        onClick={onToggleSettings}
        style={{ ...TEXT_BTN, flex: 'none' }}
      >
        Pipeline settings
      </button>
    </div>
  )
}

function PipelineChips({
  editor,
  onOpenSettings
}: {
  editor: EditorState
  onOpenSettings: () => void
}) {
  const showRunsOn = REMOTE_ENABLED || editor.target === 'remote'
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flexWrap: 'wrap' }}>
      {showRunsOn ? (
        <button type="button" className="bf-focus" onClick={onOpenSettings} style={CHIP_BTN}>
          Runs on {runsOnLabel(editor)}
        </button>
      ) : null}
      <button type="button" className="bf-focus" onClick={onOpenSettings} style={CHIP_BTN}>
        Hooks {hooksLabel(editor)}
      </button>
      <button type="button" className="bf-focus" onClick={onOpenSettings} style={CHIP_BTN}>
        Chat {chatLabel(editor)}
      </button>
    </div>
  )
}

export function SettingsPopover({
  open,
  editor,
  updateEditor,
  onClose,
  anchorRef
}: {
  open: boolean
  editor: EditorState
  updateEditor: UpdateEditor
  onClose: () => void
  anchorRef: RefObject<HTMLElement | null>
}) {
  const panelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      const t = e.target as Node
      if (panelRef.current?.contains(t)) return
      if (anchorRef.current?.contains(t)) return
      onClose()
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open, onClose, anchorRef])

  if (!open) return null
  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label="Pipeline settings"
      style={{
        position: 'absolute',
        left: 20,
        top: 52,
        width: 400,
        zIndex: 20,
        boxSizing: 'border-box',
        padding: 20,
        borderRadius: 14,
        background: '#2D2D2B',
        boxShadow: '0 12px 32px #00000080',
        maxHeight: 'calc(100% - 72px)',
        overflow: 'auto'
      }}
    >
      <PipelineSettingsBody editor={editor} updateEditor={updateEditor} />
    </div>
  )
}

function PipelineSettingsBody({
  editor,
  updateEditor
}: {
  editor: EditorState
  updateEditor: UpdateEditor
}) {
  const { account } = useRemoteAccount()
  const { paymentRequired } = useRemoteBilling()
  const rowPad = '12px 13px'
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
      {(REMOTE_ENABLED || editor.target === 'remote') && (
        <Field label="Runs on">
          <Seg
            label="Run shell steps on"
            options={RUN_TARGETS}
            value={editor.target ?? 'local'}
            onChange={(v) =>
              updateEditor((current) =>
                v === 'remote'
                  ? { ...current, target: 'remote' }
                  : { ...current, target: undefined, fallbackLocal: undefined }
              )
            }
          />
          {editor.target === 'remote' && account?.state === 'signedOut' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: C.textSoft }}>
              <span style={{ flex: 1 }}>{SIGN_IN_REQUIRED}</span>
              <Button variant="primary" onClick={() => void remoteAccount.signIn()}>
                Sign in
              </Button>
            </div>
          )}
          {editor.target === 'remote' && paymentRequired && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: C.textSoft }}>
              <span style={{ flex: 1 }}>Your free remote runs are used up. Upgrade to keep running.</span>
              <BillingButton />
            </div>
          )}
          {editor.target === 'remote' && (
            <SettingsGroup title="">
              <SwitchRow
                checked={editor.fallbackLocal === true}
                onChange={(v) => updateEditor((current) => ({ ...current, fallbackLocal: v }))}
                label="Fall back to this machine"
                hint="If remote fails, run locally without sandbox isolation."
                padding={rowPad}
              />
            </SettingsGroup>
          )}
        </Field>
      )}
      <SettingsGroup title="GIT HOOKS">
        {GIT_HOOK_EVENTS.map((event, i) => (
          <SwitchRow
            key={event}
            checked={editor.gitHooks?.includes(event) === true}
            onChange={(v) =>
              updateEditor((current) => {
                const rest = (current.gitHooks ?? []).filter((e) => e !== event)
                const gitHooks = v ? [...rest, event] : rest
                return gitHooks.length ? { ...current, gitHooks } : { ...current, gitHooks: undefined }
              })
            }
            label={HOOK_COPY[event]?.label ?? `Run on ${event}`}
            hint={HOOK_COPY[event]?.hint ?? `Runs as a ${event} hook.`}
            padding={rowPad}
            last={i === GIT_HOOK_EVENTS.length - 1}
          />
        ))}
      </SettingsGroup>
      <SettingsGroup title="CHAT">
        <SwitchRow
          checked={editor.mandatory === true}
          onChange={(v) => updateEditor((current) => ({ ...current, mandatory: v }))}
          label="Mandatory in Chat"
          hint="Chat runs this after every change it makes."
          padding={rowPad}
          last={false}
        />
        <SwitchRow
          checked={editor.autoSelectable === true}
          onChange={(v) => updateEditor((current) => ({ ...current, autoSelectable: v }))}
          label="Allow Chat to auto-select"
          hint="Chat may run this when it judges it relevant."
          padding={rowPad}
        />
      </SettingsGroup>
    </div>
  )
}

export function NodeColumn({
  editor,
  selected,
  settings,
  position,
  asClash,
  saveBlocked,
  problems,
  clashTooltip,
  onPatch,
  onDelete,
  onOpenSettings,
  onCancel,
  onSave
}: {
  editor: EditorState
  selected: PipelineNode | null
  settings?: AppSettings
  position: string
  asClash: boolean
  saveBlocked: boolean
  problems: number
  clashTooltip?: string
  onPatch: (p: Partial<PipelineNode>) => void
  onDelete: () => void
  onOpenSettings: () => void
  onCancel: () => void
  onSave: () => void
}) {
  return (
    <div
      style={{
        width: 340,
        flex: 'none',
        display: 'flex',
        flexDirection: 'column',
        background: C.sidebar,
        borderLeft: `1px solid ${HAIR}`
      }}
    >
      <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '20px 16px 24px' }}>
        {selected ? (
          <Inspector
            key={selected.id}
            node={selected}
            settings={settings}
            position={position}
            canDelete={editor.nodes.length > 1}
            asClash={asClash}
            onPatch={onPatch}
            onDelete={onDelete}
          />
        ) : (
          <EmptyNodeColumn editor={editor} onOpenSettings={onOpenSettings} />
        )}
      </div>
      <SaveBar
        saveBlocked={saveBlocked}
        problems={problems}
        clashTooltip={clashTooltip}
        onCancel={onCancel}
        onSave={onSave}
      />
    </div>
  )
}

function EmptyNodeColumn({
  editor,
  onOpenSettings
}: {
  editor: EditorState
  onOpenSettings: () => void
}) {
  const showRunsOn = REMOTE_ENABLED || editor.target === 'remote'
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <p style={{ margin: 0, color: C.faint, fontSize: 12.5, lineHeight: 1.5 }}>
        Select a step to edit it. Drag from a port to connect steps.
      </p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
        <span style={{ ...GROUP_LABEL, marginBottom: 10 }}>This pipeline</span>
        {showRunsOn ? <SummaryRow label="Runs on" value={runsOnLabel(editor)} /> : null}
        <SummaryRow label="Hooks" value={hooksLabel(editor)} />
        <SummaryRow label="Chat" value={chatLabel(editor)} last />
      </div>
      <button
        type="button"
        className="bf-focus"
        onClick={onOpenSettings}
        style={{ ...TEXT_BTN, alignSelf: 'flex-start', color: C.accent }}
      >
        Edit pipeline settings
      </button>
    </div>
  )
}

function SummaryRow({ label, value, last }: { label: string; value: string; last?: boolean }) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'baseline',
        justifyContent: 'space-between',
        gap: 12,
        padding: '10px 0',
        borderBottom: last ? 'none' : `1px solid ${HAIR}`,
        fontSize: 12.5
      }}
    >
      <span style={{ color: C.faint }}>{label}</span>
      <span style={{ color: C.textSoft, textAlign: 'right' }}>{value}</span>
    </div>
  )
}

function SaveBar({
  saveBlocked,
  problems,
  clashTooltip,
  onCancel,
  onSave
}: {
  saveBlocked: boolean
  problems: number
  clashTooltip?: string
  onCancel: () => void
  onSave: () => void
}) {
  const status =
    saveBlocked && problems > 0 ? (
      <span
        title={clashTooltip}
        style={{ color: C.red, fontSize: 12.5, fontWeight: 500 }}
      >{`${problems} problem${problems === 1 ? '' : 's'}`}</span>
    ) : (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, color: C.textSoft, fontSize: 12.5 }}>
        <span
          aria-hidden
          style={{ width: 6, height: 6, borderRadius: '50%', background: C.yellow, flex: 'none' }}
        />
        Unsaved
      </span>
    )
  return (
    <div
      style={{
        flex: 'none',
        height: 52,
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '0 14px',
        borderTop: `1px solid ${HAIR}`
      }}
    >
      <div style={{ flex: 1, minWidth: 0 }}>{status}</div>
      <button type="button" className="bf-focus" onClick={onCancel} style={TEXT_BTN}>
        Cancel
      </button>
      <button
        type="button"
        className="bf-btn-primary"
        onClick={onSave}
        disabled={saveBlocked}
        title={clashTooltip}
        style={{
          height: 28,
          padding: '0 14px',
          borderRadius: 14,
          border: 'none',
          background: C.accent,
          color: C.accentInk,
          fontSize: 12.5,
          fontWeight: 600,
          cursor: saveBlocked ? 'default' : 'pointer',
          opacity: saveBlocked ? 0.55 : 1
        }}
      >
        Save
      </button>
    </div>
  )
}

function Inspector({
  node,
  settings,
  position,
  canDelete,
  asClash,
  onPatch,
  onDelete
}: {
  node: PipelineNode
  settings?: AppSettings
  position: string
  canDelete: boolean
  asClash: boolean
  onPatch: (p: Partial<PipelineNode>) => void
  onDelete: () => void
}) {
  const [confirming, setConfirming] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(asClash)
  useEffect(() => {
    if (asClash) setAdvancedOpen(true)
  }, [asClash])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      <InspectorGroup
        title="Basics"
        trailing={<span style={{ fontSize: 11.5, fontWeight: 500, letterSpacing: 0, textTransform: 'none', color: C.faint }}>{position}</span>}
      >
        <Seg
          label="Step type"
          options={TYPE_OPTIONS}
          value={node.type}
          ai
          onChange={(t) =>
            onPatch(
              t === 'ai'
                ? { type: t, ai: node.ai ?? 'claude', gate: false }
                : { type: t, gate: true, ...(t === 'git' ? { op: node.op ?? 'diff' } : {}) }
            )
          }
        />
        <Field label="Name" htmlFor="step-name">
          <input
            id="step-name"
            className="bf-input"
            value={node.name}
            onChange={(e) => onPatch({ name: e.target.value })}
            placeholder="Step name"
            spellCheck={false}
            style={fieldBox}
          />
        </Field>
      </InspectorGroup>

      <InspectorGroup title="Action">
        <ActionFields node={node} settings={settings} onPatch={onPatch} />
      </InspectorGroup>

      <InspectorGroup title="Flow">
        <SwitchRow
          checked={node.gate ?? defaultGate(node.type)}
          onChange={(v) => onPatch({ gate: v })}
          label="Stop on failure"
          hint="Later steps are skipped."
        />
        <AdvancedOutput asClash={asClash} open={advancedOpen} onToggle={() => setAdvancedOpen((o) => !o)} node={node} onPatch={onPatch} />
      </InspectorGroup>

      {canDelete && (
        <button
          type="button"
          className="bf-focus"
          onClick={() => (confirming ? onDelete() : setConfirming(true))}
          onBlur={() => setConfirming(false)}
          style={{
            alignSelf: 'flex-start',
            padding: '6px 0',
            border: 'none',
            background: 'transparent',
            fontSize: 12.5,
            color: confirming ? 'oklch(0.76 0.17 25)' : C.red,
            cursor: 'pointer'
          }}
        >
          {confirming ? 'Delete this step and its connections?' : 'Delete step'}
        </button>
      )}
    </div>
  )
}

function InspectorGroup({
  title,
  trailing,
  children
}: {
  title: string
  trailing?: ReactNode
  children: ReactNode
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span style={GROUP_LABEL}>{title}</span>
        {trailing}
      </div>
      {children}
    </div>
  )
}

function ActionFields({
  node,
  settings,
  onPatch
}: {
  node: PipelineNode
  settings?: AppSettings
  onPatch: (p: Partial<PipelineNode>) => void
}) {
  if (node.type === 'ai') {
    return (
      <>
        <Field label="Model">
          <CliModelDropdown
            label="Provider and model"
            provider={normalizeAi(node.ai)}
            model={node.model}
            settings={settings}
            onChange={(p, m) => onPatch({ ai: p, model: m })}
          />
        </Field>
        <Field label="Prompt" htmlFor="step-prompt">
          <textarea
            id="step-prompt"
            className="bf-input bf-input-ai"
            value={node.cmd}
            onChange={(e) => onPatch({ cmd: e.target.value })}
            placeholder={`Prompt for ${aiSelectionLabel(normalizeAi(node.ai), node.model)}`}
            rows={5}
            style={{ ...fieldBox, padding: '9px 10px', fontSize: 12.5, lineHeight: 1.55, resize: 'vertical' }}
          />
        </Field>
      </>
    )
  }
  if (node.type === 'git') {
    const gitError = gitStepError(node)
    return (
      <>
        <Field label="Operation" htmlFor="step-git-op">
          <select
            id="step-git-op"
            className="bf-input"
            value={node.op ?? 'diff'}
            onChange={(e) => onPatch({ op: e.target.value as GitOp })}
            style={fieldBox}
          >
            {GIT_OPS.map((op) => (
              <option key={op} value={op}>
                {op}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Compare with" htmlFor="step-git-base">
          <input
            id="step-git-base"
            className="bf-input"
            value={node.base ?? ''}
            onChange={(e) => onPatch({ base: e.target.value.trim() || undefined })}
            placeholder="HEAD"
            spellCheck={false}
            style={{ ...fieldBox, fontFamily: MONO, fontSize: 12 }}
          />
        </Field>
        <Field label="Only these paths" htmlFor="step-git-paths">
          <textarea
            id="step-git-paths"
            className="bf-input"
            value={node.paths?.join('\n') ?? ''}
            onChange={(e) => onPatch({ paths: e.target.value ? e.target.value.split('\n') : undefined })}
            placeholder="One path or glob per line, e.g. *.go"
            rows={3}
            spellCheck={false}
            style={{ ...fieldBox, padding: '9px 10px', fontFamily: MONO, fontSize: 12, lineHeight: 1.55, resize: 'vertical' }}
          />
        </Field>
        {gitError ? <span style={{ fontSize: 11.5, color: C.red, lineHeight: 1.45 }}>{gitError}</span> : null}
      </>
    )
  }
  return (
    <Field label="Command" htmlFor="step-command">
      <textarea
        id="step-command"
        className="bf-input"
        value={node.cmd}
        onChange={(e) => onPatch({ cmd: e.target.value })}
        placeholder="Shell command"
        rows={4}
        spellCheck={false}
        style={{ ...fieldBox, padding: '9px 10px', fontFamily: MONO, fontSize: 12, lineHeight: 1.55, resize: 'vertical' }}
      />
    </Field>
  )
}

function AdvancedOutput({
  asClash,
  open,
  onToggle,
  node,
  onPatch
}: {
  asClash: boolean
  open: boolean
  onToggle: () => void
  node: PipelineNode
  onPatch: (p: Partial<PipelineNode>) => void
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <button
        type="button"
        className="bf-focus"
        aria-expanded={open}
        onClick={onToggle}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: 0,
          border: 'none',
          background: 'transparent',
          color: C.textMuted,
          fontFamily: UI,
          fontSize: 12,
          fontWeight: 500,
          cursor: 'pointer',
          alignSelf: 'flex-start'
        }}
      >
        <svg
          width="8"
          height="8"
          viewBox="0 0 8 8"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          aria-hidden
          style={{ transform: open ? 'rotate(90deg)' : 'none', transition: 'transform 120ms' }}
        >
          <path d="M2.5 1.5 5.5 4 2.5 6.5" />
        </svg>
        Advanced
      </button>
      {open ? (
        <Field label="Save output as" htmlFor="step-output">
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              padding: '0 10px',
              borderRadius: 7,
              background: C.app,
              border: `1px solid ${asClash ? C.red : C.border}`,
              fontFamily: MONO,
              fontSize: 12
            }}
          >
            <span style={{ color: C.faint }}>{'${'}</span>
            <input
              id="step-output"
              value={node.as ?? ''}
              onChange={(e) => {
                const as = sanitizeAs(e.target.value)
                if (as !== undefined || !e.target.value.trim()) onPatch({ as })
              }}
              placeholder="name"
              spellCheck={false}
              style={{
                flex: 1,
                minWidth: 0,
                padding: '8px 2px',
                border: 'none',
                outline: 'none',
                background: 'transparent',
                color: C.text,
                fontFamily: 'inherit',
                fontSize: 12,
                userSelect: 'text'
              }}
            />
            <span style={{ color: C.faint }}>{'}'}</span>
          </div>
          <span style={{ fontSize: 11.5, color: asClash ? C.red : C.faint, lineHeight: 1.45 }}>
            {asClash
              ? 'Parallel step already uses this name — rename or sequence them.'
              : "Later steps can read this step's output by that name."}
          </span>
        </Field>
      ) : null}
    </div>
  )
}

function Switch({ on }: { on: boolean }) {
  return (
    <div
      aria-hidden
      style={{
        width: 30,
        height: 18,
        borderRadius: 9,
        flex: 'none',
        position: 'relative',
        marginTop: 1,
        background: on ? C.accent : C.border,
        transition: 'background .15s'
      }}
    >
      <div
        style={{
          position: 'absolute',
          top: 2,
          left: on ? 14 : 2,
          width: 14,
          height: 14,
          borderRadius: '50%',
          background: on ? C.accentInk : C.text,
          transition: 'left .15s'
        }}
      />
    </div>
  )
}

function SwitchRow({
  checked,
  onChange,
  label,
  hint,
  padding,
  last
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label: string
  hint: string
  padding?: string
  last?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      className="bf-focus"
      onClick={() => onChange(!checked)}
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 12,
        width: '100%',
        padding: padding ?? 0,
        border: 'none',
        borderBottom: last === false ? `1px solid oklch(1 0 0 / 0.06)` : 'none',
        background: 'transparent',
        color: 'inherit',
        font: 'inherit',
        textAlign: 'left',
        cursor: 'pointer'
      }}
    >
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13 }}>{label}</div>
        <div style={{ fontSize: 11.5, color: C.faint, marginTop: 3, lineHeight: 1.45 }}>{hint}</div>
      </div>
      <Switch on={checked} />
    </button>
  )
}
