import type { AppSettings, SettingsResult } from '@shared/types'
import {
  normalizeOpenRouterAgent,
  OPENROUTER_AGENT_LABELS,
  OPENROUTER_AGENTS
} from '@shared/ai'
import { OPENROUTER_API_URL } from '@shared/openrouter'
import {
  withOpenRouterAgent
} from '@shared/settings'
import { C } from '../theme'
import { Checkbox, SegmentedControl } from './controls'
import { mono, ApiKeyField, Group, Rows, Setting, Field, Value, RefreshButton, StatusText } from './SettingsParts'

const OPENROUTER_AGENT_OPTIONS = OPENROUTER_AGENTS.map((value) => ({
  value,
  label: OPENROUTER_AGENT_LABELS[value]
}))

/** OpenRouter: its key, the CLI that runs its models, and the models Chat and pipelines list. */
export function OpenRouterSection({
  settings,
  onSettings,
  busy,
  setBusy,
  error,
  query,
  setQuery,
  apply
}: {
  settings: AppSettings
  onSettings: (next: AppSettings) => void
  busy: boolean
  setBusy: (busy: boolean) => void
  error: string | null
  query: string
  setQuery: (query: string) => void
  /** Adopt what an OpenRouter call returned; false when it failed. */
  apply: (result: SettingsResult) => boolean
}) {
  const api = window.farol
  const or = settings.openrouter
  const configured = !!or?.hasKey
  const orAgent = normalizeOpenRouterAgent(or?.agent)
  const catalog = or?.catalog ?? []
  const pinned = new Set(or?.pinned ?? [])
  const q = query.trim().toLowerCase()
  const visible = q
    ? catalog.filter((m) => `${m.label} ${m.id}`.toLowerCase().includes(q))
    : catalog

  return (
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
  )
}
