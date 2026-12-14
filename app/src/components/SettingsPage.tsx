import { RUN_ONBOARDING_EVENT } from '../onboarding-event'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { activePromptCount, type CustomPromptSet } from '@shared/custom-prompts'
import type { ProviderKey } from '@shared/ai'
import type { AgentMode, AppSettings, MergeStrategy, ModelChoice, SettingsResult } from '@shared/types'
import { babysitBudget, MAX_BABYSIT_BUDGET } from '@shared/pr-babysit'
import {
  AI_LABELS,
  normalizeOpenRouterAgent,
  OPENROUTER_AGENT_LABELS,
  OPENROUTER_AGENTS,
  chatPickerProviders,
  pickerProviders,
  type AiProvider
} from '@shared/ai'
import { AI_GATEWAY_API_URL, JEV_MODEL_ID } from '@shared/jev'
import { OPENROUTER_API_URL } from '@shared/openrouter'
import {
  withAgentModel,
  withCommitMessageModel,
  withModeChain,
  withPipelineChain,
  withOpenRouterAgent
} from '@shared/settings'
import {
  SPEND_DAYS,
  SPEND_KEY_HINTS,
  SPEND_LABELS,
  SPEND_PROVIDERS,
  dailyCost,
  daysAgo,
  formatUsd,
  heatCuts,
  heatLevel,
  totalsSince,
  type ProviderSpend,
  type SpendKeyStatus,
  type SpendProvider,
  type SpendReport
} from '@shared/spend'
import { formatTokens } from '@shared/usage'
import { C, MONO, UI, EYEBROW } from '../theme'
import { Button, Checkbox, CliModelDropdown, SegmentedControl, Switch } from './controls'
import { CustomPromptsSection } from './CustomPromptsSection'
import { ChevronDown, ChevronUp } from './icons'
import { CHROME_ROW } from './side-panel'

interface Props {
  settings: AppSettings
  onSettings: (next: AppSettings) => void
  /** Adopt settings the main process already owns — provider keys, catalogs. */
  onAdoptSettings: (next: AppSettings) => void
  onClose: () => void
  /** The open project, whose `.farol/prompts.json` Custom prompts edits. */
  projectPath?: string | null
  projectName?: string
}

type PageKey = 'general' | 'git' | 'prompts' | 'models' | 'fallbacks' | 'openrouter' | 'keys' | 'jev' | 'usage'

const PAGES: readonly { value: PageKey; label: string }[] = [
  { value: 'general', label: 'General' },
  { value: 'git', label: 'Version control' },
  { value: 'prompts', label: 'Custom prompts' },
  { value: 'models', label: 'Models' },
  { value: 'fallbacks', label: 'Fallbacks' },
  { value: 'openrouter', label: 'OpenRouter' },
  { value: 'keys', label: 'API keys' },
  { value: 'jev', label: 'Jev' },
  { value: 'usage', label: 'Usage' }
]

const MERGE_OPTIONS: { value: MergeStrategy; label: string }[] = [
  { value: 'squash', label: 'Squash' },
  { value: 'merge', label: 'Merge' },
  { value: 'rebase', label: 'Rebase' }
]

/** Git for agents, and how chats babysit their branch's pull request. */
function VersionControlSection({ settings, onSettings }: { settings: AppSettings; onSettings: (next: AppSettings) => void }) {
  return (
    <>
      <Group title="Agents">
        <Rows>
          <Setting
            title="Let agents use Git"
            hint="Agents can ask Farol to commit the files they changed, push, and open pull requests; a pipeline bound to the action runs first. Off: Farol refuses every request, in every project on this machine."
          >
            <Switch size="settings"
              label="Let agents use Git"
              checked={settings.gitActions}
              onChange={(gitActions) => onSettings({ ...settings, gitActions })}
            />
          </Setting>
        </Rows>
      </Group>
      <Group title="Babysit pull requests">
        <Rows>
          <Setting
            title="Babysit on its own"
            hint="When a chat's branch has an open pull request, the chat watches it and wakes the agent when a check fails or a reviewer comments. Fixes are pushed while agents can use Git. Off: start it from the pull request view or with /babysit."
          >
            <Switch size="settings"
              label="Babysit on its own"
              checked={settings.autoBabysit}
              onChange={(autoBabysit) => onSettings({ ...settings, autoBabysit })}
            />
          </Setting>
          <Setting
            title="Fixes before it asks you"
            hint={`How many times a watch wakes the agent to fix checks or answer reviewers before it stops and asks you, from 1 to ${MAX_BABYSIT_BUDGET}. Keep going adds as many again.`}
          >
            <input
              type="number"
              min={1}
              max={MAX_BABYSIT_BUDGET}
              step={1}
              aria-label="Fixes before it asks you"
              value={settings.babysitBudget}
              onChange={(e) => {
                const n = Number(e.target.value)
                if (babysitBudget(n) === n) onSettings({ ...settings, babysitBudget: n })
              }}
              style={{ ...field, width: 64, textAlign: 'center', fontFamily: mono, fontSize: 12, lineHeight: '16px' }}
            />
          </Setting>
          <Setting
            title="Merge when every check passes"
            hint="Farol merges the watched pull request once every check passed, no turn runs and nothing new waits for the agent. GitHub's own rules, such as required reviews, still apply, and the agent itself never merges."
          >
            <Switch size="settings"
              label="Merge when every check passes"
              checked={settings.babysitMerge}
              onChange={(babysitMerge) => onSettings({ ...settings, babysitMerge })}
            />
          </Setting>
          {settings.babysitMerge && (
            <Setting title="Merge method" hint="How Farol merges a pull request it babysits.">
              <SegmentedControl size="settings"
                label="Merge method"
                options={MERGE_OPTIONS}
                value={settings.babysitMergeStrategy}
                onChange={(babysitMergeStrategy) => onSettings({ ...settings, babysitMergeStrategy })}
                style={{ width: 220 }}
              />
            </Setting>
          )}
        </Rows>
      </Group>
    </>
  )
}

const OPENROUTER_AGENT_OPTIONS = OPENROUTER_AGENTS.map((value) => ({
  value,
  label: OPENROUTER_AGENT_LABELS[value]
}))

/** Shared controls keep their behavior; these overrides apply only inside Settings. */
const SETTINGS_STYLES = `
.settings-page, .settings-page * { box-sizing: border-box; }
.settings-page { font-size: 13px; line-height: 20px; }
.settings-page button, .settings-page input, .settings-page select, .settings-page textarea { font-family: inherit; }
.settings-rows > .settings-row:has(~ .settings-row) { border-bottom: 1px solid ${C.hair}; }
.settings-content input[type="checkbox"] { appearance: none; width: 14px; height: 14px; border-radius: 4px; border: 1px solid #F0F0EC33; }
.settings-content input[type="checkbox"]:checked { border-color: ${C.accent}; background: ${C.accent} url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath d='m3 6 2 2 4-4' fill='none' stroke='%231E1830' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") center no-repeat; }
.settings-content input[type="number"] { font-family: ${MONO}; }
.settings-content .settings-admin .settings-row { min-height: 48px; }
`

const mono = MONO

const field: React.CSSProperties = {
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
function ApiKeyField({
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


const settingsEyebrow: React.CSSProperties = { ...EYEBROW, fontWeight: 400 }

/** Uppercase eyebrow over one group; `aside` sits on the right of the eyebrow. */
function Group({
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
function Rows({ children }: { children: React.ReactNode }) {
  return <div className="settings-rows" style={{ minWidth: 0 }}>{children}</div>
}

const ROW: React.CSSProperties = {
  display: 'flex', alignItems: 'center', justifyContent: 'space-between',
  gap: 24, minHeight: 56, padding: '6px 0'
}

function Blurb({ children }: { children: React.ReactNode }) {
  return (
    <div style={{ paddingBottom: 12, fontSize: 13, lineHeight: '20px', fontWeight: 300, color: C.textMuted, textWrap: 'pretty' }}>
      {children}
    </div>
  )
}

/** Title and description on the left, the control on the right. */
function Setting({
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
function Field({ label, width = 100, children }: { label: string; width?: number; children: React.ReactNode }) {
  return (
    <div className="settings-row" style={ROW}>
      <span style={{ width, flex: 'none', fontSize: 13 }}>{label}</span>
      {children}
    </div>
  )
}

function Value({ children }: { children: React.ReactNode }) {
  return <span style={{ flex: 1, minWidth: 0, fontFamily: mono, fontSize: 12, lineHeight: '16px', color: C.textMuted }}>{children}</span>
}

function RefreshButton({ title, disabled, onClick }: { title: string; disabled?: boolean; onClick: () => void }) {
  return (
    <Button size="settings" variant="ghost" aria-label={title} title={title} disabled={disabled} onClick={onClick}>
      Refresh
    </Button>
  )
}

function StatusText({ busy, ok, error }: { busy: boolean; ok?: string | null; error?: string | null }) {
  if (busy) return <span style={{ fontSize: 12, color: C.faint }}>Working…</span>
  if (error) return <span style={{ fontSize: 12, color: C.red }}>{error}</span>
  if (ok) return <span style={{ fontSize: 12, color: C.green }}>{ok}</span>
  return null
}

const ActionRow = ({ children }: { children: React.ReactNode }) => (
  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, padding: '12px 0 0' }}>
    {children}
  </div>
)

const PROVIDER_KEY_FIELDS: readonly { name: ProviderKey; label: string; placeholder: string }[] = [
  { name: 'anthropic', label: 'Anthropic (Claude)', placeholder: 'sk-ant-…' },
  { name: 'openai', label: 'OpenAI (Codex)', placeholder: 'sk-…' }
]

/** Direct vendor keys bill API credits instead of the CLI's own login. */
function ProviderKeysSection({
  settings,
  onSettings,
  onAdoptSettings
}: {
  settings: AppSettings
  onSettings: (next: AppSettings) => void
  onAdoptSettings: (next: AppSettings) => void
}) {
  const api = window.farol
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const run = (call: Promise<SettingsResult>): Promise<boolean> => {
    setBusy(true)
    return call
      .then((result) => {
        onAdoptSettings(result.settings)
        setError(result.error ?? null)
        return !result.error
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : String(err))
        return false
      })
      .finally(() => setBusy(false))
  }

  return (
    <Group title="API keys">
      <Rows>
        <Blurb>
          With a key on, API credits pay for that provider's runs. Switch it off to use the CLI login again. The interactive Codex terminal always uses the Codex login.
        </Blurb>
        {PROVIDER_KEY_FIELDS.map(({ name, label, placeholder }) => (
          <Field key={name} label={label}>
            {settings.providerKeys?.[name] && (
              <Switch size="settings"
                label={`Use ${label} key`}
                checked={!settings.providerKeysOff?.includes(name)}
                onChange={(on) => {
                  if (busy) return
                  const rest = (settings.providerKeysOff ?? []).filter((k) => k !== name)
                  onSettings({ ...settings, providerKeysOff: on ? rest : [...rest, name] })
                }}
              />
            )}
            <ApiKeyField
              configured={!!settings.providerKeys?.[name]}
              placeholder={placeholder}
              busy={busy}
              onSave={(key) => run(api.providerKey.save(name, key))}
              onClear={() => void run(api.providerKey.clear(name))}
            />
          </Field>
        ))}
        <ActionRow>
          <StatusText busy={busy} error={error} ok={null} />
        </ActionRow>
      </Rows>
    </Group>
  )
}

/**
 * Jev never reaches a model picker — Farol calls it for its own decisions — so
 * the only thing to configure is the gateway key those calls go out with.
 */
function JevSection({
  settings,
  onAdoptSettings
}: {
  settings: AppSettings
  onAdoptSettings: (next: AppSettings) => void
}) {
  const api = window.farol
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [probed, setProbed] = useState(false)
  const configured = !!settings.jev?.hasKey

  const run = (call: Promise<SettingsResult>): Promise<boolean> => {
    setBusy(true)
    return call.then((result) => {
      onAdoptSettings(result.settings)
      setError(result.error ?? null)
      setProbed(!result.error)
      setBusy(false)
      return !result.error
    })
  }

  return (
    <Group
      title="Jev"
      aside={
        <span
          style={{
            fontSize: 11,
            padding: '1px 6px',
            borderRadius: 4,
            background: '#CFB8FF1F',
            color: C.accent
          }}
        >
          Internal
        </span>
      }
    >
      <Rows>
        <Blurb>
          Farol&apos;s internal decisions only. Jev writes no text, so it is not offered to Chat or to pipeline steps.
        </Blurb>
        <Field label="Model">
          <Value>{JEV_MODEL_ID}</Value>
        </Field>
        <Field label="Gateway">
          <Value>{AI_GATEWAY_API_URL}</Value>
        </Field>
        <Field label="API key">
          <ApiKeyField
            configured={configured}
            placeholder="vck_…"
            busy={busy}
            onSave={(key) => run(api.jev.saveKey(key))}
            onClear={() => void run(api.jev.clearKey())}
          />
        </Field>
        <ActionRow>
          <StatusText
            busy={busy}
            error={error}
            ok={configured && probed ? 'Jev answered the check question.' : null}
          />
          <Button size="settings" variant="secondary" disabled={busy || !configured} onClick={() => void run(api.jev.check())}>
            Test connection
          </Button>
        </ActionRow>
      </Rows>
    </Group>
  )
}

/**
 * One mode's ordered chain. Farol starts a chat on the top rung and walks down
 * whenever a CLI fails for reasons the agent cannot fix (missing binary,
 * non-zero exit, usage or quota limit).
 */
function ModeChain({
  mode,
  settings,
  onSettings
}: {
  mode: AgentMode | 'pipelines'
  settings: AppSettings
  onSettings: (next: AppSettings) => void
}) {
  const chain = mode === 'pipelines' ? settings.pipelineFallbacks : settings.modeDefaults[mode]
  const save = (next: ModelChoice[]): void =>
    onSettings(
      mode === 'pipelines' ? withPipelineChain(settings, next) : withModeChain(settings, mode, next)
    )
  const move = (from: number, to: number): void => {
    const next = [...chain]
    const [rung] = next.splice(from, 1)
    next.splice(to, 0, rung)
    save(next)
  }
  // Plan and Build chains hold the chat agent's fallbacks, so only harnesses it runs on.
  const chat = mode !== 'pipelines'
  const fallback = (chat ? chatPickerProviders : pickerProviders)(settings.openrouter)[0]
  const title = { plan: 'Plan mode', build: 'Build mode', pipelines: 'Pipelines' }[mode]
  const foot = {
    plan: 'Leave empty to keep whichever model the chat is already on.',
    build: undefined,
    pipelines:
      'Tried when an AI pipeline step cannot run on its own model — CLI missing, usage or quota limit. Leave empty for no fallback.'
  }[mode]
  const empty = {
    plan: 'Empty — plan mode keeps whichever model the chat is already on.',
    build: 'Empty — build mode uses the default model only.',
    pipelines: 'Empty — AI pipeline steps do not fall back.'
  }[mode]

  return (
    <Group
      title={title}
      count={String(chain.length)}
      aside={
        <Button size="settings" variant="ghost" style={{ color: C.accent, fontWeight: 500 }} disabled={!fallback} onClick={() => fallback && save([...chain, { agent: fallback }])}>
          + Add fallback
        </Button>
      }
      foot={foot}
    >
      <Rows>
        {chain.length === 0 ? (
          <div style={{ padding: '14px 0', fontSize: 13, lineHeight: '20px', fontWeight: 300, color: C.faint }}>
            {empty}
          </div>
        ) : (
          chain.map((rung, i) => (
            <div
              key={`${rung.agent}:${rung.model ?? ''}`}
              className="settings-row"
              style={{ display: 'flex', alignItems: 'center', gap: 12, minHeight: 48 }}
            >
              <span style={{ width: 20, flex: 'none', fontFamily: mono, fontSize: 12, color: C.faint }}>
                {i + 1}.
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <CliModelDropdown size="settings"
                  label={`${title} model ${i + 1}`}
                  chat={chat}
                  provider={rung.agent}
                  model={rung.model}
                  settings={settings}
                  onChange={(agent, model) =>
                    save(chain.map((r, at) => (at === i ? { agent, ...(model ? { model } : {}) } : r)))
                  }
                />
              </div>
              <span style={{ width: 44, flex: 'none' }}>
              {i === 0 && (
                <span
                  style={{
                    flex: 'none',
                    fontSize: 11,
                    lineHeight: '16px',
                    letterSpacing: '.08em',
                    color: C.accent
                  }}
                >
                  FIRST
                </span>
              )}
              </span>
              <div style={{ display: 'flex', gap: 8, flex: 'none' }}>
                <Button size="settings"
                  variant="ghost"
                  aria-label={`Move model ${i + 1} up`}
                  disabled={i === 0}
                  onClick={() => move(i, i - 1)}
                >
                  <ChevronUp size={11} color="currentColor" />
                </Button>
                <Button size="settings"
                  variant="ghost"
                  aria-label={`Move model ${i + 1} down`}
                  disabled={i === chain.length - 1}
                  onClick={() => move(i, i + 1)}
                >
                  <ChevronDown size={11} color="currentColor" />
                </Button>
                <Button size="settings"
                  variant="danger"
                  style={{ width: 56, justifyContent: 'flex-end' }}
                  aria-label={`Remove model ${i + 1}`}
                  onClick={() => save(chain.filter((_, at) => at !== i))}
                >
                  Remove
                </Button>
              </div>
            </div>
          ))
        )}
      </Rows>
    </Group>
  )
}

const SPEND_COLORS: Record<SpendProvider, string> = {
  anthropic: C.yellow,
  openai: C.green,
  openrouter: C.accent
}
const SPEND_RANGES = [
  { value: 7, label: '7 days' },
  { value: 30, label: '30 days' },
  { value: 90, label: '90 days' }
] as const
const HEAT_WEEKS = 14
const HEAT_CELL = 12
const DAY_MS = 86_400_000
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

function utcDate(date: string): Date {
  return new Date(`${date}T00:00:00Z`)
}

function dayLabel(date: string): string {
  const d = utcDate(date)
  return `${WEEKDAYS[d.getUTCDay()]}, ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`
}

/** API spend from the providers' admin endpoints: a daily heatmap and per-model tables. */
function UsageSection() {
  const api = window.farol
  const [report, setReport] = useState<SpendReport | null>(null)
  const [keys, setKeys] = useState<SpendKeyStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [keyBusy, setKeyBusy] = useState(false)
  const [keyError, setKeyError] = useState<string | null>(null)
  const [range, setRange] = useState<number>(30)
  const [filter, setFilter] = useState<SpendProvider | 'all'>('all')
  const [hover, setHover] = useState<string | null>(null)

  const load = useCallback(
    (force?: boolean): void => {
      setLoading(true)
      void Promise.all([api.usage.spendKeys(), api.usage.spend(force)])
        .then(([status, next]) => {
          setKeys(status)
          setReport(next)
        })
        .catch(() => undefined)
        .finally(() => setLoading(false))
    },
    [api.usage]
  )

  useEffect(() => load(), [load])

  const saveKey = (name: SpendProvider, key: string): Promise<boolean> => {
    setKeyBusy(true)
    setKeyError(null)
    return api.usage
      .saveSpendKey(name, key)
      .then((result) => {
        setKeys(result.status)
        setKeyError(result.error ?? null)
        if (!result.error) load(true)
        return !result.error
      })
      .catch(() => false)
      .finally(() => setKeyBusy(false))
  }
  const clearKey = (name: SpendProvider): void => {
    void api.usage.clearSpendKey(name).then((result) => {
      setKeys(result.status)
      load(true)
    })
  }

  const providers = report?.providers ?? []
  const live = providers.filter((p) => p.state === 'ok')
  const today = new Date()
  const from = daysAgo(today, range - 1)
  const totals = live.map((p) => totalsSince(p, from))
  const total = totals.reduce((t, p) => t + p.cost, 0)
  const tokens = totals.reduce((t, p) => t + p.tokens, 0)

  const shown: ProviderSpend[] = filter === 'all' ? live : live.filter((p) => p.provider === filter)
  const perDay = new Map<string, number>()
  const perDayBy = new Map<string, Partial<Record<SpendProvider, number>>>()
  for (const p of shown) {
    for (const [date, cost] of dailyCost(p)) {
      perDay.set(date, (perDay.get(date) ?? 0) + cost)
      perDayBy.set(date, { ...perDayBy.get(date), [p.provider]: cost })
    }
  }
  const cuts = heatCuts([...perDay.values()])
  const heat = ['#F0F0EC0D', '#CFB8FF33', '#CFB8FF66', '#CFB8FFAA', C.accent]
  const todayUtc = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())
  const gridStart = todayUtc - today.getUTCDay() * DAY_MS - (HEAT_WEEKS - 1) * 7 * DAY_MS
  const dateAt = (index: number): string => new Date(gridStart + index * DAY_MS).toISOString().slice(0, 10)
  const todayStr = dateAt(Math.round((todayUtc - gridStart) / DAY_MS))
  const weeks = Array.from({ length: HEAT_WEEKS }, (_, w) => {
    const first = utcDate(dateAt(w * 7))
    const prev = utcDate(dateAt(w * 7 - 7))
    return {
      month: w === 0 || first.getUTCMonth() !== prev.getUTCMonth() ? MONTHS[first.getUTCMonth()] : '',
      days: Array.from({ length: 7 }, (_, k) => dateAt(w * 7 + k))
    }
  })

  const hoverText = (() => {
    if (!hover) return `Daily spend${filter === 'all' ? '' : ` · ${SPEND_LABELS[filter]}`} · hover a day`
    const value = perDay.get(hover) ?? 0
    const by = perDayBy.get(hover) ?? {}
    const split =
      filter === 'all' && value > 0
        ? ' · ' +
          SPEND_PROVIDERS.filter((p) => by[p]).map((p) => `${SPEND_LABELS[p]} ${formatUsd(by[p] ?? 0)}`).join(', ')
        : ''
    return `${dayLabel(hover)} · ${value > 0 ? formatUsd(value) : 'No usage'}${split}`
  })()

  const chip = (value: SpendProvider | 'all', name: string, color: string, cost: number) => {
    const on = filter === value
    return (
      <button
        key={value}
        type="button"
        className="bf-focus"
        aria-pressed={on}
        onClick={() => setFilter(value)}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 7,
          height: 28,
          padding: '0 12px',
          border: 'none',
          borderRadius: 14,
          cursor: 'pointer',
          fontFamily: 'inherit',
          fontSize: 12,
          background: on ? '#F0F0EC24' : 'transparent',
          lineHeight: '16px',
          color: on ? C.text : C.textMuted
        }}
      >
        <span style={{ width: 8, height: 8, borderRadius: 2, flex: 'none', background: color }} />
        <span>{name}</span>
        <span style={{ color: C.faint, fontVariantNumeric: 'tabular-nums' }}>{formatUsd(cost)}</span>
      </button>
    )
  }

  const anyKey = !!keys && SPEND_PROVIDERS.some((p) => keys[p])

  return (
    <>
      {anyKey && (
        <Group
          title="API usage"
          aside={
            <>
              {loading && <StatusText busy ok={null} error={null} />}
              <RefreshButton title="Refresh usage" disabled={loading} onClick={() => load(true)} />
              <SegmentedControl size="settings-compact"
                label="Usage range"
                options={SPEND_RANGES.map((r) => ({ value: String(r.value), label: r.label }))}
                value={String(range)}
                onChange={(next) => setRange(Number(next))}
              />
            </>
          }
          foot="Counts calls made with your API keys. Subscription logins in the Claude and Codex CLIs are not included. Providers report a day only after it ends (UTC), so today's usage appears tomorrow."
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 12 }}>
              <span style={{ fontSize: 28, lineHeight: '36px', fontWeight: 300, letterSpacing: '-.02em', fontVariantNumeric: 'tabular-nums' }}>
                {formatUsd(total)}
              </span>
              <span style={{ fontSize: 13, lineHeight: '20px', fontWeight: 300, color: C.textMuted }}>
                {formatTokens(tokens)} tokens · last {range} days
              </span>
            </div>
            <div
              role="img"
              aria-label="Daily API spend"
              onMouseLeave={() => setHover(null)}
              style={{ display: 'flex', flexDirection: 'column', gap: 4, overflowX: 'auto' }}
            >
              <div style={{ display: 'flex', gap: 4, paddingLeft: 30, height: 14 }}>
                {weeks.map((w, i) => (
                  <span key={i} style={{ width: HEAT_CELL, flex: 'none', fontSize: 10.5, color: C.faint, whiteSpace: 'nowrap', overflow: 'visible' }}>
                    {w.month}
                  </span>
                ))}
              </div>
              <div style={{ display: 'flex', gap: 4 }}>
                <div
                  style={{
                    width: 27,
                    flex: 'none',
                    display: 'grid',
                    gridTemplateRows: `repeat(7, ${HEAT_CELL}px)`,
                    gap: 4,
                    fontSize: 10,
                    color: C.faint
                  }}
                >
                  {WEEKDAYS.map((d, i) => (
                    <span key={d} style={{ lineHeight: `${HEAT_CELL}px` }}>
                      {i % 2 === 1 ? d : ''}
                    </span>
                  ))}
                </div>
                {weeks.map((w, i) => (
                  <div key={i} style={{ display: 'grid', gridTemplateRows: `repeat(7, ${HEAT_CELL}px)`, gap: 4, flex: 'none' }}>
                    {w.days.map((date) => {
                      const future = date > todayStr
                      return (
                        <div
                          key={date}
                          onMouseEnter={future ? undefined : () => setHover(date)}
                          style={{
                            width: HEAT_CELL,
                            height: HEAT_CELL,
                            borderRadius: 3,
                            visibility: future ? 'hidden' : undefined,
                            background: heat[heatLevel(perDay.get(date) ?? 0, cuts)],
                            opacity: date >= from ? 1 : 0.35,
                            outline: hover === date ? `1px solid ${C.text}` : undefined,
                            outlineOffset: 1
                          }}
                        />
                      )
                    })}
                  </div>
                ))}
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px 14px', flexWrap: 'wrap', fontSize: 12 }}>
              <span style={{ color: C.textMuted, fontVariantNumeric: 'tabular-nums', minWidth: 0 }}>{hoverText}</span>
              <span style={{ flex: 1 }} />
              <div style={{ display: 'flex', alignItems: 'center', gap: 4, color: C.faint, fontSize: 11 }}>
                <span style={{ marginRight: 4 }}>Less</span>
                {heat.map((c, i) => (
                  <span key={i} style={{ width: 12, height: 12, borderRadius: 3, background: c }} />
                ))}
                <span style={{ marginLeft: 4 }}>More</span>
              </div>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, paddingTop: 12, borderTop: `1px solid ${C.hair}` }}>
              {chip('all', 'All', C.text, total)}
              {live.map((p, i) => chip(p.provider, SPEND_LABELS[p.provider], SPEND_COLORS[p.provider], totals[i].cost))}
            </div>
          </div>
        </Group>
      )}

      {providers
        .filter((p) => p.state === 'error')
        .map((p) => (
          <div key={p.provider} style={{ fontSize: 12, color: C.red }}>
            {SPEND_LABELS[p.provider]}: {p.message}
          </div>
        ))}

      {totals.map((t) => {
        const grid = 'minmax(0,1fr) 64px 64px 64px'
        return (
          <Group
            key={t.provider}
            title={SPEND_LABELS[t.provider]}
            count={`${t.models.length} ${t.models.length === 1 ? 'model' : 'models'}`}
            aside={<span style={{ fontSize: 12, color: C.textRow, fontVariantNumeric: 'tabular-nums' }}>{formatUsd(t.cost)}</span>}
          >
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: grid,
                  gap: 12,
                  height: 32,
                  alignItems: 'center',
                  fontSize: 11,
                  color: C.faint,
                  borderBottom: `1px solid ${C.hair}`
                }}
              >
                <span>Model</span>
                <span style={{ textAlign: 'right' }}>Input</span>
                <span style={{ textAlign: 'right' }}>Output</span>
                <span style={{ textAlign: 'right' }}>Cost</span>
              </div>
              {t.models.length === 0 && (
                <div style={{ padding: '14px 0', fontSize: 13, lineHeight: '20px', fontWeight: 300, color: C.faint }}>
                  No usage in this range.
                </div>
              )}
              {t.models.map((m, i) => (
                <div
                  key={m.id}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: grid,
                    gap: 12,
                    alignItems: 'center',
                    minHeight: 44,
                    borderTop: i ? `1px solid ${C.hair}` : undefined
                  }}
                >
                  <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={m.id}>
                      {m.name}
                    </span>
                  </div>
                  <span style={{ textAlign: 'right', fontFamily: mono, fontSize: 12, lineHeight: '16px', color: C.textMuted }}>
                    {formatTokens(m.input)}
                  </span>
                  <span style={{ textAlign: 'right', fontFamily: mono, fontSize: 12, lineHeight: '16px', color: C.textMuted }}>
                    {formatTokens(m.output)}
                  </span>
                  <span style={{ textAlign: 'right', fontFamily: mono, fontSize: 12 }}>{formatUsd(m.cost)}</span>
                </div>
              ))}
            </div>
          </Group>
        )
      })}

      <div className="settings-admin">
      <Group title="Admin keys" foot={`Read-only reports for the last ${SPEND_DAYS} days. These are separate from the keys your runs use.`}>
        <Rows>
          <Blurb>
            Usage comes from each provider&apos;s organization reports, so it needs an admin key rather than a regular API key.
          </Blurb>
          {SPEND_PROVIDERS.map((name) => (
            <Field key={name} label={SPEND_KEY_HINTS[name].label} width={170}>
              <ApiKeyField
                configured={!!keys?.[name]}
                placeholder={SPEND_KEY_HINTS[name].placeholder}
                busy={keyBusy}
                onSave={(key) => saveKey(name, key)}
                onClear={() => clearKey(name)}
              />
            </Field>
          ))}
          <ActionRow>
            <StatusText busy={keyBusy} error={keyError} ok={null} />
          </ActionRow>
        </Rows>
      </Group>
      </div>
    </>
  )
}

export default function SettingsPage({
  settings,
  onSettings,
  onAdoptSettings,
  onClose,
  projectPath,
  projectName
}: Props) {
  const api = window.farol
  const or = settings.openrouter
  const configured = !!or?.hasKey
  const orAgent = normalizeOpenRouterAgent(or?.agent)
  const [page, setPage] = useState<PageKey>('general')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [listsHint, setListsHint] = useState<string | null>(null)
  const [promptCount, setPromptCount] = useState(0)
  const promptRevision = useRef(0)
  const listsRefreshed = useRef(false)
  const updatePromptCount = useCallback((set: CustomPromptSet) => {
    promptRevision.current += 1
    setPromptCount(activePromptCount(set))
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    let live = true
    const revision = ++promptRevision.current
    setPromptCount(0)
    void api.prompts
      .load(projectPath ?? null)
      .then((set) => {
        if (live && revision === promptRevision.current) setPromptCount(activePromptCount(set))
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [api.prompts, projectPath])

  const retried = useRef(false)
  useEffect(() => {
    if (retried.current || !configured || or?.autoPinned) return
    retried.current = true
    setBusy(true)
    void api.openrouter.refresh().then((result) => {
      onAdoptSettings(result.settings)
      setError(result.error ?? null)
      setBusy(false)
    })
  }, [api.openrouter, configured, onAdoptSettings, or?.autoPinned])

  const apply = (result: SettingsResult): boolean => {
    onAdoptSettings(result.settings)
    setError(result.error ?? null)
    setBusy(false)
    return !result.error
  }

  const refreshLists = (): void => {
    setBusy(true)
    setListsHint(null)
    void api.agentModels.refresh(true).then((result) => {
      setListsHint(apply(result) ? 'Updated' : (result.error ?? 'Could not refresh'))
    })
  }

  useEffect(() => {
    if (page !== 'models' || listsRefreshed.current) return
    listsRefreshed.current = true
    refreshLists()
  }, [page])

  const providers = pickerProviders(or)
  const catalog = or?.catalog ?? []
  const pinned = new Set(or?.pinned ?? [])
  const q = query.trim().toLowerCase()
  const visible = q
    ? catalog.filter((m) => `${m.label} ${m.id}`.toLowerCase().includes(q))
    : catalog
  const meta: Partial<Record<PageKey, string>> = {
    prompts: promptCount ? String(promptCount) : '',
    fallbacks: String(
      settings.modeDefaults.build.length +
        settings.modeDefaults.plan.length +
        settings.pipelineFallbacks.length
    ),
    openrouter: configured ? String(pinned.size) : ''
  }

  return createPortal(
    <div
      role="dialog"
      aria-label="Settings"
      className="bf-page-overlay settings-page"
      style={{
        position: 'fixed',
        inset: `${CHROME_ROW}px 0 0`,
        zIndex: 90,
        display: 'flex',
        flexDirection: 'column',
        background: C.app,
        color: C.text,
        fontFamily: UI
      }}
    >
      <style>{SETTINGS_STYLES}</style>
      <div
        style={{
          height: 52,
          flex: 'none',
          display: 'flex',
          alignItems: 'center',
          padding: '0 24px',
          borderBottom: `1px solid ${C.hair}`
        }}
      >
        <span style={{ flex: 1, fontSize: 16, lineHeight: '24px', fontWeight: 500 }}>Settings</span>
        <Button size="settings" variant="ghost" onClick={onClose}>
          Done
        </Button>
      </div>

      <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
        <nav
          aria-label="Settings section"
          style={{
            width: 232,
            flex: 'none',
            padding: '24px 12px',
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
            borderRight: `1px solid ${C.hair}`
          }}
        >
          {PAGES.map(({ value, label }) => {
            const on = page === value
            return (
              <button
                key={value}
                type="button"
                className="bf-focus"
                aria-current={on ? 'page' : undefined}
                onClick={() => setPage(value)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  height: 32,
                  padding: '0 12px',
                  border: 'none',
                  borderRadius: 8,
                  cursor: 'pointer',
                  fontFamily: 'inherit',
                  fontSize: 13,
                  textAlign: 'left',
                  background: on ? C.hair : 'transparent',
                  color: on ? C.text : C.textMuted
                }}
              >
                <span style={{ flex: 1 }}>{label}</span>
                <span style={{ fontSize: 11, lineHeight: '16px', color: C.faint }}>{meta[value]}</span>
              </button>
            )
          })}
        </nav>

        <div style={{ flex: 1, minWidth: 0, overflow: 'auto', padding: '40px 32px 48px' }}>
          <div
            className="settings-content"
            style={{
              maxWidth: 640,
              margin: '0 auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 32
            }}
          >
            {page === 'general' && (
              <>
                <Group title="Agent">
                  <Rows>
                    <Setting title="Default agent" hint="Starts new chats and picks up failures sent from a run." width={120}>
                      <select
                        className="bf-input bf-focus"
                        aria-label="Default agent"
                        value={settings.agent}
                        onChange={(e) => onSettings({ ...settings, agent: e.target.value as AiProvider })}
                        style={{ ...field, width: '100%', appearance: 'none', paddingRight: 30, backgroundImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%23A1A19A' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E")`, backgroundRepeat: 'no-repeat', backgroundPosition: 'right 12px center' }}
                      >
                        {providers.map((p) => (
                          <option key={p} value={p}>
                            {AI_LABELS[p]}
                          </option>
                        ))}
                      </select>
                    </Setting>
                    <Setting title="Send failures to Chat" hint="Send a failed step's report straight to Chat.">
                      <Switch size="settings"
                        label="Send failures to Chat"
                        checked={settings.autoFix}
                        onChange={(autoFix) => onSettings({ ...settings, autoFix })}
                      />
                    </Setting>
                    <Setting
                      title="Auto-approve tools in new chats"
                      hint="Tools run without asking. Off: Claude asks in Chat before editing files or running commands. Each chat can change this for itself."
                    >
                      <Switch size="settings"
                        label="Auto-approve tools in new chats"
                        checked={settings.autoApprove}
                        onChange={(autoApprove) => onSettings({ ...settings, autoApprove })}
                      />
                    </Setting>
                    <Setting
                      title="Agent memory colors"
                      hint="The memory squares are all lit at the second limit (GB). In the details, the total turns yellow at the first limit and red at the second."
                    >
                      <span style={{ display: 'flex', gap: 8 }}>
                        {(['memoryWarnGb', 'memoryAlertGb'] as const).map((key) => (
                          <input
                            key={key}
                            type="number"
                            min={0.5}
                            step={0.5}
                            aria-label={key === 'memoryWarnGb' ? 'Yellow from (GB)' : 'Red from (GB)'}
                            value={settings[key]}
                            onChange={(e) => {
                              const gb = Number(e.target.value)
                              if (gb > 0) onSettings({ ...settings, [key]: gb })
                            }}
                            style={{ ...field, width: 64, textAlign: 'center', fontFamily: mono, fontSize: 12, lineHeight: '16px' }}
                          />
                        ))}
                      </span>
                    </Setting>
                    <Setting
                      title="Clean up leftovers automatically"
                      hint="When a chat is done or its worktree is gone, stop the dev servers and other processes it left running."
                    >
                      <Switch size="settings"
                        label="Clean up leftovers automatically"
                        checked={settings.autoCleanLeftovers}
                        onChange={(autoCleanLeftovers) => onSettings({ ...settings, autoCleanLeftovers })}
                      />
                    </Setting>
                  </Rows>
                </Group>
                {import.meta.env.DEV && (
                  <Group title="Developer">
                    <Rows>
                      <Setting title="First-run setup" hint="Reopen the onboarding screens. Development builds only.">
                        <Button size="settings"
                          onClick={() => {
                            onClose()
                            window.dispatchEvent(new Event(RUN_ONBOARDING_EVENT))
                          }}
                        >
                          Run setup
                        </Button>
                      </Setting>
                    </Rows>
                  </Group>
                )}
              </>
            )}

            {page === 'git' && <VersionControlSection settings={settings} onSettings={onSettings} />}

            {page === 'prompts' && (
              <CustomPromptsSection
                projectPath={projectPath ?? null}
                projectName={projectName}
                onChange={updatePromptCount}
              />
            )}

            {page === 'models' && (
              <>
                <Group
                  title="Default model"
                  foot="Each agent starts new chats with the model picked here. Pipeline steps keep their own. Lists refresh from the installed CLIs."
                  aside={
                    <>
                      <StatusText busy={busy} error={listsHint === 'Updated' ? null : listsHint} ok={listsHint === 'Updated' ? 'Updated' : null} />
                      <RefreshButton title="Refresh model lists" disabled={busy} onClick={refreshLists} />
                    </>
                  }
                >
                  <Rows>
                    {providers.map((p) => (
                      <div key={p} className="settings-row" style={{ ...ROW }}>
                        <span style={{ width: 110, flex: 'none', fontSize: 13 }}>{AI_LABELS[p]}</span>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <CliModelDropdown size="settings"
                            label={`${AI_LABELS[p]} default model`}
                            provider={p}
                            model={settings.models[p]}
                            settings={settings}
                            locked
                            onChange={(_agent, model) => onSettings(withAgentModel(settings, p, model))}
                          />
                        </div>
                      </div>
                    ))}
                  </Rows>
                </Group>
                <Group title="Commit messages">
                  <Rows>
                    <Setting
                      title="Generator"
                      icon={<span style={{ color: C.purpleSoft, fontSize: 12 }}>✦</span>}
                      hint="Used only when Git drafts a commit message. It does not follow the chat default."
                      width={260}
                    >
                      <CliModelDropdown size="settings"
                        label="Commit message provider and model"
                        provider={settings.commitMessage.agent}
                        model={settings.commitMessage.model}
                        settings={settings}
                        onChange={(agent, model) => onSettings(withCommitMessageModel(settings, agent, model))}
                      />
                    </Setting>
                  </Rows>
                </Group>
              </>
            )}

            {page === 'fallbacks' && (
              <>
                <span style={{ fontSize: 13, lineHeight: '20px', fontWeight: 300, color: C.textMuted, textWrap: 'pretty' }}>
                  New chats start on the first model. If it fails — CLI missing, non-zero exit, usage or quota limit —
                  Farol retries the same turn on the next one down.
                </span>
                <ModeChain mode="build" settings={settings} onSettings={onSettings} />
                <ModeChain mode="plan" settings={settings} onSettings={onSettings} />
                <ModeChain mode="pipelines" settings={settings} onSettings={onSettings} />
              </>
            )}

            {page === 'openrouter' && (
              <>
                <Group title="Connection">
                  <Rows>
                    <Field label="Endpoint">
                      <Value>{OPENROUTER_API_URL}</Value>
                    </Field>
                    <Field label="API key">
                      <ApiKeyField
                        configured={configured}
                        placeholder="sk-or-…"
                        busy={busy}
                        onSave={(key) => {
                          setBusy(true)
                          return api.openrouter.saveKey(key).then(apply)
                        }}
                        onClear={() => {
                          setBusy(true)
                          void api.openrouter.clearKey().then(apply)
                        }}
                      />
                    </Field>
                    <Setting title="Runs through" hint="The CLI that executes OpenRouter models.">
                      <SegmentedControl size="settings"
                        label="OpenRouter agent"
                        options={OPENROUTER_AGENT_OPTIONS}
                        value={orAgent}
                        onChange={(next) => onSettings(withOpenRouterAgent(settings, next))}
                        style={{ width: 172 }}
                      />
                    </Setting>
                  </Rows>
                </Group>

                {configured && (
                  <Group
                    title="Pinned models"
                    count={`${pinned.size} pinned`}
                    foot="Chat and pipelines list these under OpenRouter."
                    aside={
                      <>
                        <StatusText busy={busy} error={error} />
                        <RefreshButton
                          title="Refresh catalog"
                          disabled={busy}
                          onClick={() => {
                            setBusy(true)
                            void api.openrouter.refresh().then(apply)
                          }}
                        />
                      </>
                    }
                  >
                    <Rows>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, height: 40, padding: '0 12px', borderRadius: 10, background: C.hair, marginBottom: 4 }}>
                        <svg width="12" height="12" viewBox="0 0 14 14" fill="none" stroke={C.faint} strokeWidth="1.4">
                          <circle cx="6" cy="6" r="4.2" />
                          <path d="m9.2 9.2 3 3" />
                        </svg>
                        <input
                          className="bf-focus"
                          aria-label="Filter catalog"
                          value={query}
                          onChange={(e) => setQuery(e.target.value)}
                          placeholder="Filter catalog…"
                          spellCheck={false}
                          style={{
                            flex: 1,
                            minWidth: 0,
                            padding: '4px 0',
                            border: 'none',
                            background: 'transparent',
                            color: C.text,
                            fontSize: 13,
                            lineHeight: '20px',
                            outline: 'none'
                          }}
                        />
                      </div>
                      <div style={{ maxHeight: 380, overflow: 'auto' }}>
                        {!catalog.length && (
                          <div style={{ padding: '14px 0', fontSize: 13, lineHeight: '20px', fontWeight: 300, color: C.faint }}>
                            {error ? 'Catalog unavailable.' : 'No tool-capable models yet. Refresh after saving a key.'}
                          </div>
                        )}
                        {!!catalog.length && !visible.length && (
                          <div style={{ padding: '14px 0', fontSize: 13, lineHeight: '20px', fontWeight: 300, color: C.faint }}>No models match “{query}”.</div>
                        )}
                        {visible.map((m, i) => (
                          <Checkbox
                            key={m.id}
                            checked={pinned.has(m.id)}
                            onChange={(on) => {
                              const current = or?.pinned ?? []
                              const next = on ? [...current, m.id] : current.filter((id) => id !== m.id)
                              void api.openrouter.setPinned(next).then(apply)
                            }}
                            title={m.id}
                            style={{
                              gap: 12,
                              minHeight: 40,
                              fontSize: 13,
                              color: pinned.has(m.id) ? C.text : C.textMuted,
                              borderTop: i ? `1px solid ${C.hair}` : undefined
                            }}
                          >
                            <span style={{ flex: 'none' }}>{m.label}</span>
                            <span
                              style={{
                                flex: 1,
                                minWidth: 0,
                                fontFamily: mono,
                                fontSize: 12,
                                color: C.faint,
                                textAlign: 'right',
                                lineHeight: '16px',
                                whiteSpace: 'nowrap',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis'
                              }}
                            >
                              {m.id}
                            </span>
                          </Checkbox>
                        ))}
                      </div>
                    </Rows>
                  </Group>
                )}
              </>
            )}

            {page === 'keys' && <ProviderKeysSection settings={settings} onSettings={onSettings} onAdoptSettings={onAdoptSettings} />}
            {page === 'jev' && <JevSection settings={settings} onAdoptSettings={onAdoptSettings} />}
            {page === 'usage' && <UsageSection />}
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}
