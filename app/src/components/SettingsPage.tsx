import { RUN_ONBOARDING_EVENT } from '../onboarding-event'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { activePromptCount, type CustomPromptSet } from '@shared/custom-prompts'
import type { AgentMode, AppSettings, MergeStrategy, ModelChoice, SettingsResult } from '@shared/types'
import { babysitBudget, MAX_BABYSIT_BUDGET } from '@shared/pr-babysit'
import {
  AI_LABELS,
  chatPickerProviders,
  pickerProviders,
  type AiProvider
} from '@shared/ai'
import {
  withAgentModel,
  withCommitMessageModel,
  withModeChain,
  withPipelineChain
} from '@shared/settings'
import { C, UI } from '../theme'
import { Button, CliModelDropdown, SegmentedControl, Switch } from './controls'
import { CustomPromptsSection } from './CustomPromptsSection'
import { ChevronDown, ChevronUp } from './icons'
import { CHROME_ROW } from './side-panel'
import { SETTINGS_STYLES, mono, field, Group, Rows, ROW, Setting, RefreshButton, StatusText } from './SettingsParts'
import { JevSection, ProviderKeysSection } from './SettingsKeySections'
import { OpenRouterSection } from './SettingsOpenRouterSection'
import { UsageSection } from './SettingsUsageSection'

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
  const [page, setPage] = useState<PageKey>('general')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** The catalog filter, kept while another page is open. */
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
  const meta: Partial<Record<PageKey, string>> = {
    prompts: promptCount ? String(promptCount) : '',
    fallbacks: String(
      settings.modeDefaults.build.length +
        settings.modeDefaults.plan.length +
        settings.pipelineFallbacks.length
    ),
    openrouter: configured ? String(new Set(or?.pinned).size) : ''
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
              <OpenRouterSection settings={settings} onSettings={onSettings} busy={busy} setBusy={setBusy} error={error} query={query} setQuery={setQuery} apply={apply} />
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
