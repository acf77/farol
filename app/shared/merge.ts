/** How a pull request is merged. A leaf module, so settings.ts and types.ts both import it without a cycle. */
export const MERGE_STRATEGIES = ['merge', 'squash', 'rebase'] as const
export type MergeStrategy = (typeof MERGE_STRATEGIES)[number]
