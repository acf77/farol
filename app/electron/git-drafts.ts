import { runAiOnce } from './ai-oneshot'
import { isSecretPath } from '../shared/git-status'
import type { AiProvider } from '../shared/types'
import { git, resolveBase } from './git-cli'

/** AI drafting of commit messages and pull request content: prompts, context and reply clean-up. */

const COMMIT_MSG_LIMIT = 24_000

/** Drop a fenced code block wrapper (` ```lang … ``` `) if the reply is wrapped in one. */
function stripCodeFence(raw: string): string {
  const text = raw.trim()
  if (!text.startsWith('```')) return text
  return text.replace(/^```[^\n]*\n?/, '').replace(/\n?```$/, '').trim()
}

/** Strip markdown fences and cap AI commit output to a short message. */
export function sanitizeCommitMessage(raw: string): string {
  return stripCodeFence(raw)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 12)
    .join('\n')
}

export function commitMessagePrompt(diff: string, untracked: string[]): string {
  const extra = untracked.length
    ? `\nUntracked files that will be added:\n${untracked.map((f) => `- ${f}`).join('\n')}`
    : ''
  return [
    'Write a concise git commit message (1–2 sentences) for the changes below.',
    'Use conventional commit style when it fits. Output ONLY the commit message — no quotes, labels, or explanation.',
    '',
    '---',
    (diff + extra).slice(0, COMMIT_MSG_LIMIT)
  ].join('\n')
}

export type CommitDraft = {
  ok: boolean
  message?: string
  files?: string[]
  skipped?: string[]
  error?: string
}

export async function commitDiff(cwd: string, tracked: string[], untracked: string[]): Promise<string> {
  const parts: string[] = []
  if (tracked.length) {
    const diffRes = await git(cwd, ['diff', 'HEAD', '--stat', '--patch', '--', ...tracked])
    if (diffRes.out.trim()) parts.push(diffRes.out.trim())
  }
  for (const file of untracked) {
    const extra = await git(cwd, ['diff', '--no-index', '--stat', '--patch', '--', '/dev/null', file])
    if (extra.out.trim()) parts.push(extra.out.trim())
  }
  return parts.join('\n')
}

const PR_CONTEXT_LIMIT = 48_000
const PR_TITLE_LIMIT = 120
const PR_BODY_LIMIT = 8_000

/** Strip fences and labels from an AI PR title. */
export function sanitizePrTitle(raw: string): string {
  const title = stripCodeFence(raw)
    .replace(/^(?:title|pr title)\s*[:\-–]\s*/i, '')
    .trim()
  const line = title.split('\n').map((l) => l.trim()).find(Boolean) ?? ''
  return line.slice(0, PR_TITLE_LIMIT)
}

/** Strip fences and a leading DESCRIPTION label from an AI PR body. */
export function sanitizePrDescription(raw: string): string {
  return stripCodeFence(raw)
    .replace(/^(?:description|body|pr (?:description|body))\s*[:\-–]\s*/i, '')
    .trim()
    .slice(0, PR_BODY_LIMIT)
}

/** Parse a structured AI reply into title + description. */
export function parsePrDraftResponse(raw: string): { title: string; description: string } {
  const text = stripCodeFence(raw)

  const titleMatch = text.match(/^title\s*[:\-–]\s*(.+)$/im)
  const descMatch = text.match(/^description\s*[:\-–]\s*\n?([\s\S]*)$/im)
  if (titleMatch || descMatch) {
    const afterTitle = titleMatch
      ? text.slice(titleMatch.index! + titleMatch[0].length).replace(/^\n+/, '')
      : text
    const description = descMatch
      ? descMatch[1] ?? ''
      : afterTitle.replace(/^description\s*[:\-–]\s*/im, '')
    return {
      title: sanitizePrTitle(titleMatch?.[1] ?? ''),
      description: sanitizePrDescription(description)
    }
  }

  const [first, ...rest] = text.split(/\n\n+/)
  return {
    title: sanitizePrTitle(first ?? ''),
    description: sanitizePrDescription(rest.join('\n\n'))
  }
}

function prDraftPrompt(base: string, log: string, diff: string): string {
  return [
    `Write a GitHub pull request title and description for merging the current branch into ${base}.`,
    'Output exactly this shape (no markdown fences, no extra labels):',
    'TITLE: <one-line title>',
    'DESCRIPTION:',
    '<markdown body with a short summary and, when useful, a test plan>',
    '',
    '--- Commits ---',
    log || '(no commits listed)',
    '',
    '--- Diff ---',
    (diff || '(empty diff)').slice(0, PR_CONTEXT_LIMIT)
  ].join('\n')
}

async function prCompareContext(
  cwd: string,
  base: string
): Promise<{ ok: true; log: string; diff: string } | { ok: false; error: string }> {
  const from = await resolveBase(cwd, base)
  if (!from) return { ok: false, error: `Unknown base branch ${base.trim()}.` }
  const range = `${from.ref}...HEAD`
  const [logRes, namesRes] = await Promise.all([
    git(cwd, ['log', '--oneline', range, '--', '.'], 30_000),
    git(cwd, ['diff', '--name-only', range], 30_000)
  ])
  const paths = namesRes.out
    .split('\n')
    .map((p) => p.trim())
    .filter((p) => p && !isSecretPath(p))
  const diffRes = paths.length
    ? await git(cwd, ['diff', '--stat', '--patch', range, '--', ...paths], 60_000)
    : { code: 0, out: '', err: '' }
  return {
    ok: true,
    log: logRes.out.trim(),
    diff: diffRes.out.trim()
  }
}

export type PrContentDraft = {
  ok: boolean
  title?: string
  description?: string
  error?: string
}

/** Generate a PR title and description from commits + diff vs the chosen base. */
export async function draftPullRequest(
  cwd: string,
  provider: AiProvider,
  model?: string,
  base?: string
): Promise<PrContentDraft> {
  const baseName = base?.trim()
  if (!baseName) return { ok: false, error: 'Choose a base branch before generating a pull request.' }

  const context = await prCompareContext(cwd, baseName)
  if (!context.ok) return context
  if (!context.log && !context.diff) {
    return { ok: false, error: `No commits or changes against ${baseName}.` }
  }

  const ai = await runAiOnce(
    provider,
    prDraftPrompt(baseName, context.log, context.diff),
    cwd,
    120_000,
    model
  )
  if (!ai.ok) return { ok: false, error: ai.error || 'Could not generate pull request content' }
  const parsed = parsePrDraftResponse(ai.text)
  if (!parsed.title) return { ok: false, error: 'AI returned an empty pull request title' }
  return { ok: true, title: parsed.title, description: parsed.description }
}
