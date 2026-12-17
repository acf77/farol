import { branchNameError } from './worktree'
import type { PullRequestDetail } from './pull-request'

export interface PrTarget {
  repo: string
  number: number
  headRepo: string
  headRefName: string
  headRefOid: string
}

export interface RepositoryPr extends PullRequestDetail, PrTarget {
  author: string
  viewer: string
  eligible: boolean
  push: boolean
  reply: boolean
  merge: boolean
}

export function sameTarget(a: PrTarget, b: PrTarget): boolean {
  return (
    a.repo === b.repo &&
    a.number === b.number &&
    a.headRepo === b.headRepo &&
    a.headRefName === b.headRefName &&
    a.headRefOid === b.headRefOid
  )
}

export function allowedTarget(expected: PrTarget, actual: RepositoryPr, action: 'push' | 'reply' | 'merge' | 'watch'): boolean {
  return actual.state === 'OPEN' && actual.eligible && sameTarget(expected, actual) && (action === 'watch' || actual[action])
}

export const watchKey = (target: Pick<PrTarget, 'repo' | 'number'>): string => target.repo.toLowerCase() + '#' + target.number

export const watchTaskPrefix = 'agent:pr-watch:'
export function isWatchTask(id: unknown): id is string {
  return typeof id === 'string' && /^repo-[a-z0-9]+:agent:pr-watch:[a-f0-9-]{36}:[0-9]+$/.test(id)
}

export function validRepository(repo: unknown): repo is string {
  return typeof repo === 'string' && /^[a-zA-Z0-9_][\w-]*\/[\w.-]+$/.test(repo) && !repo.includes('..') && !repo.endsWith('/.')
}

export function validWatchTarget(value: unknown, number: number): value is PrTarget {
  const t = value as Partial<PrTarget> | undefined
  return (
    t?.number === number &&
    validRepository(t.repo) &&
    validRepository(t.headRepo) &&
    typeof t.headRefName === 'string' &&
    t.headRefName.trim() === t.headRefName &&
    !branchNameError(t.headRefName) &&
    typeof t.headRefOid === 'string' &&
    /^[0-9a-f]{40}$/.test(t.headRefOid)
  )
}
