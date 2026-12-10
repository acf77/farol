# Plan: Babysit a pull request

Status: proposed · Builds on the pull request Git actions (`pr_view`, `pr_comments`, `ci_log`, `edit_pr`, `comment_pr`) and the watch loop proved in `app/shared/verified/FarolPr.dfy` (`app/shared/pr-babysit.ts`). Board ticket T-4.

Design: Paper file "Farol — Redesign", artboards to draw: **Changes · Pull request · Babysit**, **Chat · Babysit dock**, **Chat · Babysit wake card**, **Babysit · Stopped states**. Not drawn yet: this spec is what they should show.

## Goal

Once a branch has a pull request, the chat that owns the branch can watch it. When checks fail or a reviewer comments, Farol wakes the chat's agent with the failures, their logs and the comments. The agent fixes them on the branch, validation runs, and the fix goes up. The developer sees what is being watched, why the agent woke, and why it stopped, without opening GitHub.

Babysitting never merges, and never acts on a pull request other than the branch's own.

## What exists

| Piece | Where | State |
| --- | --- | --- |
| Read the branch's PR, comments, CI logs; edit; comment | `electron/git-actions.ts`, `electron/github.ts` | Built |
| Only the branch's open PR; logs only for its latest commit's jobs | `prTargetRefusal`, `FarolPr.dfy` theorems 1–5 | Built and proved |
| Watch loop: when to wake, when to stop, budget | `babysitStep`, `FarolPr.dfy` theorems 6–16 | Proved, not called |
| Comment trust (OWNER, MEMBER, COLLABORATOR) | `isTrustedAssociation` in `shared/pull-request.ts` | Built |
| Poll, wake a turn, remember own comments, UI | — | This plan |

## Behaviour

1. **Start.** From the pull request view or with `/babysit` in Chat. Farol records the chat, the branch, the budget (default 3 wakes) and two permissions chosen at start: **push fixes** (on) and **reply to reviewers** (off).
2. **Poll.** Every 60 s while checks run, every 5 min once they settle, doubling after GitHub errors up to 15 min. Each poll reads the PR and its comments and calls `babysitStep(state, snapshot, turnRunning)`.
3. **Wake.** A wake starts a Build turn in the owning chat. Its opening lists the failed checks with `cutJobLog` of each failed job, and the new comments as `formatPrComments` fences them. The agent fixes, Farol validates, then commits and, with **push fixes**, pushes. With **reply to reviewers**, the agent may answer a thread with `comment_pr` + `reply_to`; Farol stores the new comment's id as `own` so it never wakes on it.
4. **Wait.** Events that arrive during a turn wait for its end (theorem `NoWakeDuringTurn`). Failures wait until no check is pending, then arrive together (`FailuresWaitForSettledChecks`).
5. **Stop.** On merge, close or a missing PR; when the budget is spent; or when the developer stops it. A stop that needs the developer (budget spent, a push held or blocked) sends a macOS notification.

Untrusted comments never wake the agent (`UntrustedAndOwnNeverWake`). They still show in the dock as a count, so the developer can read them on GitHub.

## Surfaces

### Changes · Pull request view
Under the checks block of an open pull request, one 44px row on a hairline:
- **Off:** an eye glyph, `Babysit in Chat` in 13px text, and `Wakes the agent on failed checks and reviews` in 12px light Muted. Quiet text, not a pill: the panel's accent stays on merge.
- **Watching:** a 6px violet dot, `Babysitting in chat “…”`, `1 of 3 fixes used · checked 40s ago` in 12px Muted, and a red text `Stop` on the right.
- Starting opens an inline form in place (no modal): `Fixes before it asks you` as `1 / 3 / 5` words with the current one underlined in accent, two 14px checkboxes `Push fixes` (on) and `Reply to reviewers` (off), then `Cancel` and a 28px accent pill `Start babysitting`.

### Chat · Babysit dock
A one-line dock above the todo dock while the chat watches a PR, same height and disclosure as the todo dock:
- **Collapsed:** `#51` in mono, then the reading: `Checks running · 4 of 7`, `Checks passed · waiting for review`, `Fixing 2 failed checks`, `Waiting for this turn to end`. Right side: `1 of 3 fixes`, a chevron.
- **Expanded:** the checks as status rows (glyph + word, per The Status Never Alone Rule), the last wake time, `2 comments from people without write access — not sent to the agent` in 12px faint with `GitHub ↗`, and red text `Stop babysitting`.
- **Motion:** disclosure only; honours `prefers-reduced-motion`.

### Chat · Babysit wake card
Each woken turn opens with one card, like the `board` tool card: a violet eye glyph and `Babysit · #51 · woke on 2 failed checks, 1 review comment`. Expanded, each item is one row: a coral cross and the check name with `job 501` in faint mono and `Log`, or a speech bubble, the author and `path:line` in mono. The agent's reply follows as an ordinary turn.

### Stopped states
The dock stays one more turn, then leaves. The pull request view shows the same line.
| Reason | Glyph and words |
| --- | --- |
| Merged | Green check · `Stopped: #51 merged` |
| Closed / missing | Faint dash · `Stopped: #51 closed` |
| Budget spent | Amber ring · `Stopped after 3 fixes — #51 still fails Lint` + `Keep going` (adds 3) |
| Developer | Faint dash · `Stopped by you` |
| Push held or blocked | Amber ring · the hook's or Farol's reason, verbatim, and `Open Changes` |

### Board
An In progress card whose chat babysits shows the violet dot with `Babysitting #51` instead of `Agent working`.

## Asking for another branch's pull request

Babysitting is per branch, so `babysit pr #51` from a chat on another branch cannot attach. Chat answers with one line, `#51 is on feat/x. Babysit it from its worktree.`, and an accent `Open worktree` pill (the Board's start-in-worktree flow when there is no worktree yet). It never switches the current checkout.

## Data

```ts
interface Babysit {
  chatId: string
  branch: string
  pr: number
  state: BabysitState          // shared/pr-babysit.ts
  push: boolean
  reply: boolean
  own: number[]                // comment ids Farol posted
  checkedAt?: number
}
```
Saved per checkout next to the chat session, so a restart resumes watching; an old file without it means none.

## Open decisions

- **Push fixes by default.** Proposed on: a babysat PR is useless if fixes wait for a manual push. The pre-push hook pipeline still gates it.
- **Re-run flaky jobs** (T-5) before spending a fix: proposed once per check per commit, and only when the log shows no error lines.
- **Review threads** (T-6): resolving a thread after the fix is pushed, only with **Reply to reviewers**.

## Build order

1. Controller: the poll timer per chat, `babysitStep`, the wake turn, `own` ids from `comment_pr` results. Tests with a fake GitHub and fake clock; the loop's rules stay in `pr-properties.test.ts`.
2. Dock and wake card in Chat; the row and form in the pull request view.
3. Notifications and the stopped states.
4. Draw the four artboards in Paper and reconcile this spec with them.
