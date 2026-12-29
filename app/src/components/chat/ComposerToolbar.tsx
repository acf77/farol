import type { AgentEffort, AgentMode, AiProvider, ProviderUsage } from '@shared/types'
import { AGENT_EFFORTS, AGENT_EFFORT_LABELS, AI_LABELS, aiModelLabel, aiSelectionLabel, canAskApproval, effortSupported, type AiModel, type OpenRouterAgent } from '@shared/ai'
import {
  contextIsHigh,
  contextLongLabel,
  contextRatio,
  contextShortLabel,
  type ContextUsage
} from '@shared/agent-context'
import { C, MONO, ELLIPSIS } from '../../theme'
import UsageBar from '../UsageBar'
import { type DictationControl } from '../../hooks/useDictation'
import { type Dictation } from '../../dictation'
import {
  ClipIcon,
  MicIcon,
  SendIcon
} from '../icons'

const RING_RADIUS = 5.5
const RING_LENGTH = 2 * Math.PI * RING_RADIUS

/** How full the agent's context is, as a ring. The reading is in the tooltip and the agent menu. */
function ContextRing({ usage }: { usage?: ContextUsage }) {
  if (!usage) return null
  const high = contextIsHigh(usage)
  const ratio = contextRatio(usage)
  const filled = ratio === undefined ? 0 : Math.min(1, ratio) * RING_LENGTH
  const tone = high ? C.yellow : C.textMuted
  return (
    <span
      role="status"
      aria-label={`Context ${contextShortLabel(usage)}`}
      title={`Context: ${contextLongLabel(usage)} at the agent's latest step${high ? ' — consider a fresh start' : ''}`}
      style={{ flex: 'none', width: 16, height: 16, display: 'grid', placeItems: 'center' }}
    >
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
        <circle cx="8" cy="8" r={RING_RADIUS} stroke="#F0F0EC26" strokeWidth="1.5" />
        {filled > 0 && (
          <circle
            cx="8"
            cy="8"
            r={RING_RADIUS}
            stroke={tone}
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeDasharray={`${filled} ${RING_LENGTH}`}
            transform="rotate(-90 8 8)"
          />
        )}
      </svg>
    </span>
  )
}

/** Usage and context for the agent being picked, kept out of the toolbar. */
export function AgentMenuFooter({
  usage,
  provider,
  contextUsage,
  onRefreshUsage,
  effort,
  via,
  onEffortChange
}: {
  usage: ProviderUsage[]
  provider: AiProvider
  contextUsage?: ContextUsage
  onRefreshUsage: () => void
  effort?: AgentEffort
  via?: OpenRouterAgent
  onEffortChange?: (effort: AgentEffort | undefined) => void
}) {
  const row: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    minHeight: 36,
    padding: '0 10px',
    borderTop: `1px solid ${C.hair}`,
    fontSize: 13,
    lineHeight: '20px'
  }
  return (
    <div style={{ flex: 'none', margin: '4px -6px -6px', display: 'flex', flexDirection: 'column' }}>
      {onEffortChange && effortSupported(provider, via) && (
        <div style={row}>
          <span style={{ color: C.textMuted }}>Effort</span>
          <span style={{ display: 'flex', gap: 10 }}>
            {AGENT_EFFORTS.map((value) => (
              <button
                key={value}
                type="button"
                className="bf-focus bf-chat-text-btn"
                aria-pressed={effort === value}
                onClick={() => onEffortChange(value)}
                style={{ padding: 0, border: 'none', background: 'transparent', fontFamily: 'inherit', fontSize: 13, lineHeight: '20px', cursor: 'pointer', color: effort === value ? C.text : C.faint }}
              >
                {AGENT_EFFORT_LABELS[value]}
              </button>
            ))}
          </span>
        </div>
      )}
      <div style={row}>
        <span style={{ color: C.textMuted }}>Usage</span>
        <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
          <UsageBar usage={usage} provider={provider} onRefresh={onRefreshUsage} />
          {contextUsage && (
            <span style={{ fontFamily: MONO, fontSize: 11, lineHeight: '16px', color: contextIsHigh(contextUsage) ? C.yellow : C.faint }}>
              {contextShortLabel(contextUsage)} context · {contextLongLabel(contextUsage)}
            </span>
          )}
        </span>
      </div>
    </div>
  )
}

/** The composer offers the Fresh start link only with a high reading and a handler. */
export function showComposerFreshStartLink(
  usage: ContextUsage | undefined,
  onFreshStart?: () => void
): boolean {
  return !!onFreshStart && !!usage && contextIsHigh(usage)
}

export function ChatModeSwitch({
  mode,
  locked,
  onChange
}: {
  mode: AgentMode
  locked: boolean
  onChange: (mode: AgentMode) => void
}) {
  const option = (value: AgentMode, label: string, title: string) => (
    <button
      type="button"
      className="bf-focus bf-chat-text-btn"
      disabled={locked}
      onClick={() => onChange(value)}
      title={title}
      aria-pressed={mode === value}
      style={{
        border: 'none',
        padding: 0,
        background: 'transparent',
        color: mode === value ? C.text : C.faint,
        fontFamily: 'inherit',
        fontSize: 13,
        lineHeight: '20px',
        fontWeight: mode === value ? 500 : 400,
        cursor: locked ? 'default' : 'pointer'
      }}
    >
      {label}
    </button>
  )
  return (
    <div role="group" aria-label="Chat mode" style={{ display: 'flex', gap: 14 }}>
      {option('build', 'Build', 'Build with file changes')}
      {option('plan', 'Plan', 'Plan without making changes')}
    </div>
  )
}

/**
 * Whether tools run without asking, always in view while it is on. Only
 * Claude can stop to ask, so for other CLIs the chip stays on and disabled.
 * Plan is read-only already, so there is nothing to approve and no chip.
 */
export function AutoApproveChip({
  on,
  provider,
  mode,
  onChange
}: {
  on: boolean
  provider: AiProvider
  mode: AgentMode
  onChange: (on: boolean) => void
}) {
  if (mode === 'plan') return null
  const canAsk = canAskApproval(provider)
  const active = on || !canAsk
  const title = !canAsk
    ? `${AI_LABELS[provider]}: Cannot ask for approval`
    : active
      ? `Tools run without asking. Turn off to have ${AI_LABELS[provider]} ask in Chat first (from the next turn).`
      : `${AI_LABELS[provider]} asks in Chat before running tools. Turn on to run them without asking (from the next turn).`
  return (
    <button
      type="button"
      className="bf-focus bf-chat-text-btn"
      disabled={!canAsk}
      aria-pressed={active}
      title={title}
      onClick={() => onChange(!on)}
      aria-label={active ? 'Auto-approve' : 'Ask first'}
      style={{
        flex: 'none',
        padding: 0,
        border: 'none',
        background: 'transparent',
        color: active ? C.yellow : C.textMuted,
        fontFamily: 'inherit',
        fontSize: 13,
        lineHeight: '20px',
        cursor: canAsk ? 'pointer' : 'default',
        opacity: canAsk ? 1 : 0.7
      }}
    >
      {active ? 'Auto-approve' : 'Ask first'}
    </button>
  )
}

/**
 * Thinking level for the next message: a click moves Default → Low → Medium → High → Max → Default.
 * Hidden for CLIs with no effort flag.
 */
export function EffortChip({
  effort,
  provider,
  via,
  onChange
}: {
  effort?: AgentEffort
  provider: AiProvider
  via?: OpenRouterAgent
  onChange?: (effort: AgentEffort | undefined) => void
}) {
  if (!onChange || !effortSupported(provider, via)) return null
  const order: (AgentEffort | undefined)[] = [undefined, ...AGENT_EFFORTS]
  const next = order[(order.indexOf(effort) + 1) % order.length]
  const label = effort ? AGENT_EFFORT_LABELS[effort] : 'Effort'
  return (
    <button
      type="button"
      className="bf-focus bf-chat-text-btn"
      onClick={() => onChange(next)}
      title={`Thinking effort: ${effort ? AGENT_EFFORT_LABELS[effort] : 'CLI default'}. Click for ${next ? AGENT_EFFORT_LABELS[next] : 'the CLI default'} (from the next message).`}
      aria-label={`Effort: ${effort ? AGENT_EFFORT_LABELS[effort] : 'default'}`}
      style={{ flex: 'none', padding: 0, border: 'none', background: 'transparent', color: C.faint, fontFamily: 'inherit', fontSize: 13, lineHeight: '20px', cursor: 'pointer' }}
    >
      · {label}
    </button>
  )
}

export function ComposerToolbar({
  agentBtnRef,
  provider,
  model,
  listed,
  contextUsage,
  mode,
  isBusy,
  modeLocked,
  canSend,
  buildOff,
  autoApprove,
  onAutoApproveChange,
  openRouterVia,
  effort,
  onEffortChange,
  onOpenAgentMenu,
  onModeChange,
  onFreshStart,
  onAttach,
  dictation,
  onCancel,
  onSend
}: {
  agentBtnRef: React.RefObject<HTMLButtonElement>
  provider: AiProvider
  model?: string
  /** The models the agent menu lists, so the button names the model as the menu does. */
  listed: readonly AiModel[]
  contextUsage?: ContextUsage
  mode: AgentMode
  isBusy: boolean
  modeLocked: boolean
  canSend: boolean
  /** Build has no pipeline to run, so its controls dim. */
  buildOff: boolean
  autoApprove: boolean
  onAutoApproveChange: (on: boolean) => void
  openRouterVia: OpenRouterAgent
  effort?: AgentEffort
  onEffortChange?: (effort: AgentEffort | undefined) => void
  onOpenAgentMenu: () => void
  onModeChange: (mode: AgentMode) => void
  /** Offered beside the context warning; off while the agent works. */
  onFreshStart?: () => void
  onAttach: () => void
  /** Absent where on-device dictation does not exist (not a Mac). */
  dictation?: DictationControl
  onCancel: () => void
  onSend: () => void
}) {
  const freshStartLink = showComposerFreshStartLink(contextUsage, onFreshStart)
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 14, boxSizing: 'border-box', padding: '20px 14px 12px 20px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 20, minHeight: 32, opacity: buildOff ? 0.45 : 1 }}>
        <ChatModeSwitch mode={mode} locked={modeLocked} onChange={onModeChange} />
        {mode !== 'plan' && <span aria-hidden style={{ width: 1, height: 12, flex: 'none', background: C.hair }} />}
        <AutoApproveChip on={autoApprove} provider={provider} mode={mode} onChange={onAutoApproveChange} />
        <button
          type="button"
          className="bf-focus bf-chat-text-btn"
          onClick={onAttach}
          title="Attach files"
          aria-label="Attach files"
          style={{ width: 20, height: 20, flex: 'none', display: 'grid', placeItems: 'center', border: 'none', background: 'transparent', color: C.textMuted, cursor: 'pointer', padding: 0 }}
        >
          <ClipIcon size={16} strokeWidth={1.1} />
        </button>
        {dictation && <DictateButton dictation={dictation} />}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 14, minWidth: 0 }}>
        <ContextRing usage={contextUsage} />
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          {contextUsage && contextIsHigh(contextUsage) && (
            <span style={{ flex: 'none', marginRight: 8, fontSize: 13, lineHeight: '20px', color: C.yellow, whiteSpace: 'nowrap' }}>
              {contextShortLabel(contextUsage)} context
              {freshStartLink && (
                <>
                  {' '}
                  <button
                    type="button"
                    className="bf-focus bf-chat-text-btn"
                    onClick={onFreshStart}
                    disabled={isBusy || modeLocked}
                    title={isBusy || modeLocked ? 'Available when the agent finishes' : 'Write a handoff note and start a new session'}
                    style={{ padding: 0, border: 'none', background: 'transparent', color: C.faint, fontFamily: 'inherit', fontSize: 13, lineHeight: '20px', cursor: isBusy || modeLocked ? 'default' : 'pointer' }}
                  >
                    · Fresh start
                  </button>
                </>
              )}
            </span>
          )}
          <button
            ref={agentBtnRef}
            type="button"
            className="bf-focus bf-chat-text-btn"
            onClick={onOpenAgentMenu}
            title={`Agent: ${aiSelectionLabel(provider, model, listed)}`}
            style={{ minWidth: 0, padding: 0, border: 'none', background: 'transparent', color: C.textMuted, fontFamily: 'inherit', fontSize: 13, lineHeight: '20px', cursor: 'pointer' }}
          >
            <span style={{ display: 'block', ...ELLIPSIS }}>{aiModelLabel(provider, model, listed) ?? 'Default'}</span>
          </button>
          <EffortChip effort={effort} provider={provider} via={openRouterVia} onChange={onEffortChange} />
        </div>
        {dictation?.countdown != null && <AutoSendCountdown seconds={dictation.countdown} onCancel={dictation.cancelAutoSend} />}
        <SendButton isBusy={isBusy} canSend={canSend} onCancel={onCancel} onSend={onSend} />
      </div>
    </div>
  )
}

/** Three bars that follow the microphone's loudness, so the user sees they are heard. */
function LevelMeter({ level }: { level: number }) {
  return (
    <span aria-hidden style={{ display: 'flex', alignItems: 'center', gap: 2, height: 14, flex: 'none' }}>
      {[0.6, 1, 0.75].map((scale, i) => (
        <span key={i} style={{ width: 2, borderRadius: 1, background: C.accent, height: 3 + Math.round(11 * Math.min(1, level * scale * 1.4)), transition: 'height 90ms linear' }} />
      ))}
    </span>
  )
}

/** Seconds until the dictated message sends itself; clicking keeps editing instead. */
function AutoSendCountdown({ seconds, onCancel }: { seconds: number; onCancel: () => void }) {
  return (
    <button
      type="button"
      className="bf-focus bf-chat-text-btn"
      onClick={onCancel}
      title="Sends when the count ends. Click to keep editing."
      aria-label={`Sending in ${seconds} seconds. Cancel`}
      style={{ flex: 'none', padding: 0, border: 'none', background: 'transparent', color: C.textMuted, fontFamily: MONO, fontSize: 13, lineHeight: '20px', cursor: 'pointer', fontVariantNumeric: 'tabular-nums' }}
    >
      {seconds}s
    </button>
  )
}

function DictateButton({ dictation }: { dictation: DictationControl }) {
  const on = dictation.status !== 'idle'
  const label = on ? 'Stop dictation (⌘⇧M)' : 'Dictate (⌘⇧M)'
  return (
    <span style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 'none' }}>
    <button
      type="button"
      className="bf-focus bf-chat-text-btn"
      onClick={dictation.toggle}
      title={label}
      aria-label={on ? 'Stop dictation' : 'Dictate'}
      aria-pressed={on}
      style={{ width: 20, height: 20, flex: 'none', display: 'grid', placeItems: 'center', border: 'none', background: 'transparent', color: on ? C.accent : C.textMuted, cursor: 'pointer', padding: 0 }}
    >
      <MicIcon size={16} strokeWidth={on ? 1.5 : 1.1} />
    </button>
    {dictation.status === 'listening' && <LevelMeter level={dictation.level} />}
    </span>
  )
}

const DICTATION_STATUS: Record<Exclude<Dictation['status'], 'idle'>, string> = {
  starting: 'Starting dictation…',
  installing: 'Downloading the on-device speech model…',
  listening: 'Listening…',
  stopping: 'Finishing…'
}

/** What dictation is doing: the words still being recognized, its state, or why it stopped. */
export function DictationLine({ dictation }: { dictation: Dictation }) {
  if (dictation.error) return <div role="alert" style={{ padding: '0 20px', fontSize: 13, lineHeight: '20px', color: C.red }}>{dictation.error}</div>
  if (dictation.status === 'idle') return null
  return (
    <div role="status" style={{ padding: '0 20px', fontSize: 13, lineHeight: '20px', color: C.faint, ...ELLIPSIS }}>
      {dictation.partial || DICTATION_STATUS[dictation.status]}
    </div>
  )
}

function SendButton({
  isBusy,
  canSend,
  onCancel,
  onSend
}: {
  isBusy: boolean
  canSend: boolean
  onCancel: () => void
  onSend: () => void
}) {
  const round: React.CSSProperties = {
    width: 32,
    height: 32,
    flex: 'none',
    borderRadius: 16,
    border: 'none',
    display: 'grid',
    placeItems: 'center'
  }
  return (
    <>
      {isBusy && canSend && (
        <button
          type="button"
          className="bf-focus"
          onClick={onSend}
          title="Queue — sent when the agent finishes"
          aria-label="Queue message"
          style={{ ...round, background: C.accent, color: C.accentInk, cursor: 'pointer' }}
        >
          <SendIcon size={16} strokeWidth={1.5} />
        </button>
      )}
      <button
        type="button"
        className="bf-focus"
        onClick={() => (isBusy ? onCancel() : onSend())}
        disabled={!isBusy && !canSend}
        title={isBusy ? 'Stop' : 'Send'}
        aria-label={isBusy ? 'Stop the agent' : 'Send message'}
        style={{
          ...round,
          background: isBusy ? '#F0F0EC1F' : canSend ? C.accent : C.hair,
          color: !isBusy && canSend ? C.accentInk : C.faint,
          cursor: isBusy || canSend ? 'pointer' : 'default'
        }}
      >
        {isBusy ? (
          <span style={{ width: 10, height: 10, borderRadius: 2, background: C.text }} />
        ) : (
          <SendIcon size={16} strokeWidth={1.5} />
        )}
      </button>
    </>
  )
}
