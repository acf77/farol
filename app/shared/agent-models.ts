/** Parse live model catalogs each coding CLI can expose. */

import { AI_MODELS, type AiCli, type AiModel } from './ai'

/**
 * Providers Farol discovers from a local CLI or its cache. OpenRouter stays
 * on its own HTTP catalog; everything else — including Claude — is probed.
 */
export const DISCOVERABLE_PROVIDERS = [
  'claude',
  'codex',
  'cursor',
  'opencode',
  'omp',
  'antigravity'
] as const satisfies readonly AiCli[]
export type DiscoverableProvider = (typeof DISCOVERABLE_PROVIDERS)[number]

export type AgentCatalogs = Partial<Record<DiscoverableProvider, AiModel[]>>

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object') return null
  return value as Record<string, unknown>
}

function modelsArray(body: unknown): unknown[] {
  const models = asRecord(body)?.models
  return Array.isArray(models) ? models : []
}

function trimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** Deduplicate by id, keeping the first label. */
export function uniqueModels(rows: readonly AiModel[]): AiModel[] {
  const out: AiModel[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    const id = row.id.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    const label = row.label.trim() || id
    out.push({ ...row, id, label })
  }
  return out
}

/** `agent --list-models` lines: `id - Label (notes)`. */
export function parseCursorModels(text: string): AiModel[] {
  const out: AiModel[] = []
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || /^available models$/i.test(trimmed)) continue
    const m = /^(\S+)\s+-\s+(.+)$/.exec(trimmed)
    if (!m) continue
    const id = m[1]
    // Drop parenthetical status like "(current, default)" from the label.
    const label = m[2].replace(/\s*\([^)]*\)\s*$/, '').trim() || id
    out.push({ id, label })
  }
  return uniqueModels(out)
}

/** `opencode models` prints one `provider/model` id per line. */
export function parseOpenCodeModels(text: string): AiModel[] {
  const out: AiModel[] = []
  for (const line of text.split(/\r?\n/)) {
    const id = line.trim()
    if (!id || id.startsWith('Error') || id.toLowerCase().includes('not found')) continue
    // Skip banner / help noise.
    if (/\s/.test(id)) continue
    const slash = id.indexOf('/')
    const label = slash >= 0 ? id.slice(slash + 1) : id
    out.push({ id, label })
  }
  return uniqueModels(out)
}

/** `agy models` lines: `slug<TAB>Label`, after a "Fetching available models..." banner. */
export function parseAntigravityModels(text: string): AiModel[] {
  const out: AiModel[] = []
  for (const line of text.split(/\r?\n/)) {
    const [id = '', label = ''] = line.split('\t').map((part) => part.trim())
    if (/^[a-z0-9][\w.:/-]*$/i.test(id)) out.push({ id, label: label || id })
  }
  return uniqueModels(out)
}

/** Built-in label of each Claude alias, from the one list in `AI_MODELS`. */
const CLAUDE_LABELS: Record<string, string> = Object.fromEntries(AI_MODELS.claude.map((m) => [m.id, m.label]))

const CLAUDE_LINE = /opus|sonnet|haiku|fable/
/** `anthropic/claude-sonnet-5.5`, `anthropic/claude-3-7-sonnet`: only line words and short versions; no dates, `-beta` or `:thinking`. */
const CANONICAL_CLAUDE_SLUG =
  /^anthropic\/claude(-(opus|sonnet|haiku|fable|\d{1,2}(\.\d{1,2})?))+$/

interface AliasRow {
  line: string | undefined
  name: string
  window: unknown
}

/** One alias per model line (`opus`, `sonnet`…) from rows ordered newest first. */
function claudeAliases(rows: readonly AliasRow[]): AiModel[] {
  const out = new Map<string, AiModel>()
  for (const { line, name, window } of rows) {
    if (!line || out.has(line)) continue
    const label = name.replace(/^(anthropic:\s*)?claude\s+/i, '').trim() || line
    out.set(line, {
      id: line,
      label,
      ...(typeof window === 'number' && window > 0 ? { contextWindow: window } : {})
    })
  }
  return [...out.values()]
}

/** Anthropic `GET /v1/models`: the newest active model of each line becomes its alias. */
export function parseAnthropicModels(body: unknown): AiModel[] {
  const rows = asRecord(body)?.data
  if (!Array.isArray(rows)) return []
  return claudeAliases(
    rows.flatMap((row) => {
      const rec = asRecord(row)
      // A null `line` means no line; the id must not be used to guess one.
      const line = trimmedString(rec?.line)
      if (!rec || !line || (rec.lifecycle && rec.lifecycle !== 'active')) return []
      return [{ line, name: trimmedString(rec.display_name), window: rec.max_input_tokens }]
    })
  )
}

/** OpenRouter `anthropic/*` rows, for users without an Anthropic key. */
export function parseOpenRouterClaudeAliases(body: unknown): AiModel[] {
  const rows = asRecord(body)?.data
  if (!Array.isArray(rows)) return []
  // Newest = highest version in the slug; variants such as `:thinking` or `:beta` are not canonical.
  // Version parts (`3-7`, `5.10`) compare as integers; runs of three or more digits are build dates, not versions.
  const parts = (rec: Record<string, unknown>): number[] =>
    (trimmedString(rec.id).match(/\d+/g) ?? []).filter((n) => n.length <= 2).map(Number)
  const byVersionDesc = (a: Record<string, unknown>, b: Record<string, unknown>): number => {
    const [x, y] = [parts(a), parts(b)]
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const diff = (y[i] ?? 0) - (x[i] ?? 0)
      if (diff) return diff
    }
    return 0
  }
  return claudeAliases(
    rows
      .map(asRecord)
      .filter((rec): rec is Record<string, unknown> => !!rec && CANONICAL_CLAUDE_SLUG.test(trimmedString(rec.id)))
      .sort(byVersionDesc)
      .map((rec) => ({
        line: CLAUDE_LINE.exec(trimmedString(rec.id))?.[0],
        name: trimmedString(rec.name),
        window: rec.context_length
      }))
  )
}

let claudeCatalog: readonly AiModel[] = []

/** Remember the last discovered Claude catalog so usage reports can read windows synchronously. */
export function setClaudeCatalog(catalog: readonly AiModel[]): void {
  claudeCatalog = catalog
}

/** Alias Farol assumes when no model is set. */
const DEFAULT_CLAUDE_ALIAS = 'opus'

/** Window of a Claude alias (`sonnet`; `opus` when unset); full ids and `[1m]` ids stay unknown. */
export function claudeCatalogWindow(model: string | undefined): number | undefined {
  const alias = model ?? DEFAULT_CLAUDE_ALIAS
  return claudeCatalog.find((m) => m.id === alias)?.contextWindow
}

function claudeModelLabel(id: string): string {
  return CLAUDE_LABELS[id] ?? id.replace(/\[1m\]$/i, ' 1M')
}

/** Canonical Farol labels for Claude aliases — override stale CLI cache strings. */
export function finalizeClaudeModel(model: AiModel): AiModel {
  const id = model.id.trim()
  if (!id) return model
  const label =
    id in CLAUDE_LABELS ? CLAUDE_LABELS[id] : model.label.trim() || claudeModelLabel(id)
  return { id, label }
}

export function finalizeClaudeCatalog(models: readonly AiModel[]): AiModel[] {
  return uniqueModels(models.map(finalizeClaudeModel))
}

/** Quoted `--model` aliases from `claude --help`. */
export function parseClaudeHelp(text: string): AiModel[] {
  const block = /--model\s+<model>[\s\S]*?(?=\n\s+-\w)/.exec(text)?.[0] ?? ''
  const ids: string[] = []
  for (const match of block.matchAll(/'([a-z][a-z0-9._[\]-]*)'/gi)) ids.push(match[1])
  return uniqueModels(ids.map((id) => ({ id, label: claudeModelLabel(id) })))
}

/** `~/.claude.json` `additionalModelOptionsCache` — skip disabled / update stubs. */
export function parseClaudeModelOptions(rows: unknown): AiModel[] {
  if (!Array.isArray(rows)) return []
  const out: AiModel[] = []
  for (const row of rows) {
    const rec = asRecord(row)
    if (!rec || rec.disabled === true) continue
    const id = trimmedString(rec.value)
    if (!id || id.startsWith('cc-')) continue
    out.push(finalizeClaudeModel({ id, label: trimmedString(rec.label) || claudeModelLabel(id) }))
  }
  return uniqueModels(out)
}

function codexModelFromRow(row: unknown): AiModel | null {
  const rec = asRecord(row)
  // Keep `visibility: list` when `supported_in_api` is omitted; drop only hide.
  if (!rec || rec.visibility === 'hide' || rec.supported_in_api === false) return null
  const id = trimmedString(rec.slug)
  if (!id) return null
  return { id, label: trimmedString(rec.display_name) || id }
}

/** `~/.codex/models_cache.json` — keep rows the TUI would list. */
export function parseCodexModelsCache(body: unknown): AiModel[] {
  const out: AiModel[] = []
  for (const row of modelsArray(body)) {
    const model = codexModelFromRow(row)
    if (model) out.push(model)
  }
  return uniqueModels(out)
}

function ompSelector(rec: Record<string, unknown>, short: string): string {
  const selector = trimmedString(rec.selector)
  if (selector) return selector
  const provider = trimmedString(rec.provider)
  return provider ? `${provider}/${short}` : short
}

function countOmpIds(rows: readonly unknown[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const row of rows) {
    const id = trimmedString(asRecord(row)?.id)
    if (id) counts.set(id, (counts.get(id) || 0) + 1)
  }
  return counts
}

function ompModelFromRow(row: unknown, counts: Map<string, number>): AiModel | null {
  const rec = asRecord(row)
  if (!rec) return null
  const short = trimmedString(rec.id)
  if (!short) return null
  const selector = ompSelector(rec, short)
  const duplicate = (counts.get(short) || 0) > 1
  return {
    id: duplicate ? selector : short,
    label: trimmedString(rec.name) || short
  }
}

/** `omp models --json` — short `id` when unique, else `provider/id`. */
export function parseOmpModelsJson(body: unknown): AiModel[] {
  const rows = modelsArray(body)
  const counts = countOmpIds(rows)
  const out: AiModel[] = []
  for (const row of rows) {
    const model = ompModelFromRow(row, counts)
    if (model) out.push(model)
  }
  return uniqueModels(out)
}

/** Merge non-empty discoveries over the previous catalogs; keep stale on failure. */
export function mergeCatalogs(
  prev: AgentCatalogs | undefined,
  discovered: AgentCatalogs
): AgentCatalogs {
  const next: AgentCatalogs = { ...prev }
  for (const [key, models] of Object.entries(discovered) as [
    DiscoverableProvider,
    AiModel[] | undefined
  ][]) {
    if (models && models.length) next[key] = models
  }
  return next
}

/** Case-insensitive substring match on label and id. */
export function filterModels(models: readonly AiModel[], query: string): AiModel[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...models]
  return models.filter((m) => `${m.label} ${m.id}`.toLowerCase().includes(q))
}

export interface ModelGroup {
  key: string
  label: string
  models: AiModel[]
}

/** Group `provider/model` ids by prefix; bare ids stay in an unlabeled bucket. */
export function groupModels(models: readonly AiModel[]): ModelGroup[] {
  const groups = new Map<string, AiModel[]>()
  const order: string[] = []
  for (const model of models) {
    const slash = model.id.indexOf('/')
    const key = slash > 0 ? model.id.slice(0, slash) : ''
    const list = groups.get(key)
    if (list) list.push(model)
    else {
      groups.set(key, [model])
      order.push(key)
    }
  }
  return order.map((key) => ({ key, label: key, models: groups.get(key) ?? [] }))
}
