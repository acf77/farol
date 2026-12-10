/**
 * Provider-level failures that cannot be repaired inside the task (usage /
 * session / auth / quota / context banners from the coding CLI). Keep this
 * narrow: generic OS/HTTP phrases like "permission denied" or "forbidden" show
 * up in ordinary tool stderr and must not abort the chat.
 */
export function providerFailure(output: string): string | null {
  const match =
    /(?:authentication failed|not authenticated|authentication required\.\s+run\b|rate[ _-]limit(?:ed|[ _-]?error|\s+(?:exceeded|reached))?|(?:status|http|error|code)[\s:=]*429\b|RESOURCE_EXHAUSTED|(?:usage|session) limit|(?:5-hour|weekly|daily) limit reached|quota exceeded|insufficient (?:credits|quota)|maximum context length|context length exceeded)/i.exec(
      output
    )
  return match ? match[0] : null
}

/** A spent quota, which no backoff clears (unlike a rate limit), and when it resets if the CLI says. */
export interface UsageLimit {
  reason: string
  resetsAt?: number
}

const USAGE_LIMIT = /(?:usage|session) limit|(?:5-hour|weekly|daily) limit reached|quota exceeded|insufficient (?:credits|quota)/i
const UNIT_MS: Record<string, number> = { day: 86_400_000, hour: 3_600_000, minute: 60_000, second: 1000 }

/**
 * The usage limit in a provider's output, if any. The reset time is read where the CLI prints one:
 * Claude's `usage limit reached|<epoch seconds>`, or Codex's `try again in 2 days 3 hours`.
 */
export function usageLimit(output: string, now = Date.now()): UsageLimit | null {
  const match = USAGE_LIMIT.exec(output)
  if (!match) return null
  const epoch = /limit reached\|(\d{10})\b/i.exec(output)
  const resetsAt = epoch ? Number(epoch[1]) * 1000 : resetAfter(output, now)
  return { reason: match[0], ...(resetsAt ? { resetsAt } : {}) }
}

function resetAfter(output: string, now: number): number | undefined {
  const phrase = /try again in ((?:\d+\s*(?:days?|hours?|minutes?|seconds?)[\s,]*(?:and\s+)?)+)/i.exec(output)
  if (!phrase) return undefined
  let ms = 0
  for (const [, count, unit] of phrase[1].matchAll(/(\d+)\s*(day|hour|minute|second)/gi)) ms += Number(count) * UNIT_MS[unit.toLowerCase()]
  return ms ? now + ms : undefined
}
