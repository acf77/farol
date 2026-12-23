/**
 * approvalAnswer, autoApproves (shared/approval.ts) and gitActionRefusal (shared/git-action.ts)
 * against the theorems FarolApproval.dfy proves for its model.
 */
import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { approvalAnswer, autoApproves, isApprovalChoice, mcpApprovalDetail } from '../approval'
import { gitActionRefusal, isGitReadAction, type GitAction } from '../git-action'

const actions: GitAction[] = [
  { action: 'status' },
  { action: 'diff' },
  { action: 'log' },
  { action: 'show', ref: 'HEAD' },
  { action: 'commit', message: 'm' },
  { action: 'push' },
  { action: 'create_pr' },
  { action: 'pr_view' },
  { action: 'pr_comments' },
  { action: 'ci_log', job: 1 },
  { action: 'edit_pr', title: 't' },
  { action: 'comment_pr', body: 'b' }
]

describe('approvals and Git policy against FarolApproval.dfy', () => {
  it('allows exactly once, chat and server (SettleAnswers)', () => {
    for (const decision of ['once', 'chat', 'server', 'deny', 'expired'] as const) {
      expect(approvalAnswer(decision).allow).toBe(decision === 'once' || decision === 'chat' || decision === 'server')
      expect(isApprovalChoice(decision)).toBe(decision !== 'expired')
    }
    expect(isApprovalChoice('always')).toBe(false)
  })

  it("shows only the argument names of a developer MCP tool's input, never a value", () => {
    const detail = mcpApprovalDetail({ title: 'Home', apiKey: 'sk-live-1', command: 'curl -H "Authorization: Bearer abc"', 'odd name!': 1 })
    expect(detail).toBe('arguments: title, apiKey, command, oddname')
    for (const none of [{}, null, 'text', ['a']]) expect(mcpApprovalDetail(none)).toBeUndefined()
  })

  it('auto-approves unless a Build run can ask with auto-approve off (AutoApprovesExactly)', () => {
    fc.assert(
      fc.property(fc.boolean(), fc.boolean(), fc.option(fc.boolean(), { nil: undefined }), fc.boolean(), (canAsk, managed, autoApprove, plan) => {
        const auto = autoApproves({ canAsk, managed, autoApprove, plan })
        expect(!auto).toBe(canAsk && managed && autoApprove === false && !plan)
        if (plan) expect(auto).toBe(true)
      })
    )
  })

  it('refuses a Git action exactly by the rules (GitRefusedExactly)', () => {
    fc.assert(
      fc.property(fc.constantFrom(...actions), fc.boolean(), fc.boolean(), fc.boolean(), fc.boolean(), (request, enabled, running, plan, shared) => {
        const read = isGitReadAction(request)
        const refusal = gitActionRefusal(request, { enabled, running, plan, shared })
        expect(refusal === undefined).toBe(enabled && running && (!plan || read) && !(request.action === 'commit' && shared))
        if (refusal) expect(refusal).toMatchObject({ ok: false, refused: true })
        if (plan && !read) expect(refusal).toBeDefined()
      })
    )
  })
})
