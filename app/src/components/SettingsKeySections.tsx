import { useState } from 'react'
import type { ProviderKey } from '@shared/ai'
import type { AppSettings, SettingsResult } from '@shared/types'
import { AI_GATEWAY_API_URL, JEV_MODEL_ID } from '@shared/jev'
import { C } from '../theme'
import { Button, Switch } from './controls'
import { ApiKeyField, Group, Rows, Blurb, Field, Value, StatusText, ActionRow } from './SettingsParts'

const PROVIDER_KEY_FIELDS: readonly { name: ProviderKey; label: string; placeholder: string }[] = [
  { name: 'anthropic', label: 'Anthropic (Claude)', placeholder: 'sk-ant-…' },
  { name: 'openai', label: 'OpenAI (Codex)', placeholder: 'sk-…' }
]

/** Direct vendor keys bill API credits instead of the CLI's own login. */
export function ProviderKeysSection({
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
export function JevSection({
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
