# Babysit a pull request

Status: built on `feat/pr-babysit`, except the Board card and the Paper artboards (see Follow-ups). Board ticket T-4.

## Goal

Once a branch has a pull request, the chat that owns the branch can watch it. When checks fail or a reviewer comments, Farol wakes the chat's agent with the failures, their logs and the comments. The agent fixes them on the branch, validation runs, and the fix goes up. The developer sees what is being watched, why the agent woke, and why it stopped, without opening GitHub.

Babysitting never acts on a pull request other than the branch's own. The agent never merges. Farol merges only when the developer turns on **Merge when every check passes** (Settings › Version control, off by default): then, between turns, once every check passed and nothing new waits for the agent (`mergeReady`, theorems 20 to 23 in `FarolPr.dfy`), it merges the watched pull request with the chosen method. GitHub's branch protection still applies; a refused merge is said once in the chat and tried again on a later poll. The number of fixes a watch makes before it asks the developer is set there too (1 to 20, default 3).

## Where it lives

| Piece | Where | Proof or test |
| --- | --- | --- |
| Read the branch's PR, comments, CI logs; edit; comment; create | `electron/git-actions.ts`, `electron/github.ts`, `electron/github-api.ts` | `git-actions.test.ts`, `github-api.test.ts` |
| Only the branch's open PR; logs only for its latest commit's jobs | `prTargetRefusal` in `shared/git-action.ts` | `FarolPr.dfy` theorems 1–5 |
| Watch loop: when to wake, when to stop, budget, seed, hold, Keep going | `babysitStep`, `seedBabysit`, `extendBabysit` in `shared/pr-babysit.ts` | `FarolPr.dfy` theorems 6–19, `pr-properties.test.ts` |
| Poll, wake a turn, own comments, held stops | `src/hooks/useBabysit.ts` | `useBabysit.test.ts` |
| One poll and a wake's prompt (GitHub reads) | `electron/pr-babysit.ts`, `shared/pr-babysit-read.ts` | `pr-babysit-read.test.ts` |
| Comment trust (OWNER, MEMBER, COLLABORATOR) | `isTrustedAssociation` in `shared/pull-request.ts` | `pull-request.test.ts` |

## Behaviour

1. **Start.** From the pull request view or with `/babysit`, `/babysit #51` in Chat (`/babysit stop` stops). Farol records the branch, its checkout, the budget (1, 3 or 5 fixes; 3 by default) and two permissions: **Push fixes** (on) and **Reply to reviewers** (off). The watch is saved on the chat pane, so a restart resumes it.
2. **Poll.** Every 60 s while checks run, every 5 min once they settle, doubling after GitHub errors up to 15 min (`babysitDelay`). The pace holds while a turn runs; events seen then wait for its end.
3. **Wake.** A wake starts a Build turn in the owning chat. Its prompt lists the failed checks with each job's log cut once by `cutJobLog` to `WAKE_LOG_LIMIT`, and the new comments as `formatPrComments` fences them. With **Push fixes** the agent pushes after validation; with **Reply to reviewers** it may answer with `comment_pr` + `reply_to`. A posted comment's id comes back as `commentId` and joins `own`, so the watch never wakes on it; when GitHub does not say the id, the watch stops as held instead.
4. **Wait.** Events that arrive during a turn wait for its end (`NoWakeDuringTurn`); a step whose turn began while the logs were fetched is dropped and taken again on the next poll. Failures wait until no check is pending (`FailuresWaitForSettledChecks`).
5. **Stop.** On merge, close or a missing PR (also while a turn runs); when the budget is spent; when a woken turn's push fails (held); or when the developer stops it. Budget spent and held stops send a notification.

Untrusted comments never wake the agent (`UntrustedAndOwnNeverWake`). The dock counts them, so the developer can read them on GitHub.

## Surfaces

- **Changes · Pull request view** (`GitPane.tsx`): under the checks, `Babysit in Chat` with an inline form (`Fixes before it asks you` 1 / 3 / 5, `Push fixes`, `Reply to reviewers`, `Start babysitting`). While watching: `Babysitting in this branch's chat`, fixes used, last check, `Stop`; once the budget is spent, `Keep going`.
- **Chat · Babysit pill** (`BabysitPill.tsx`): `#51` and the reading (`Checks running · 4 of 7`, `Fixing 2 failed checks`, …), fixes used, a disclosure with the checks, the last wake, the untrusted count, `Stop babysitting` or `Keep going`.
- **Chat · Wake card** (`BabysitCard` in `cards.tsx`): `Babysit · #51 · woke on 2 failed checks, 1 review comment`, folding the failed jobs (with `Log`) and the comments.
- **Stopped states** (`babysitLine` in `src/babysit.ts`): `Stopped: #51 merged` (green check), `Stopped: #51 closed` (faint), `Stopped after 3 fixes` + `Keep going` (amber), `Stopped by you` (faint), held with its reason verbatim (amber). The pill stays one more turn, then leaves.
- **Another branch's PR:** `/babysit` attaches to the chat in view only when it works in the branch's checkout; otherwise Chat says to run `/babysit` in that worktree's chat. It never switches the checkout.

## Follow-ups

- **Board card:** an In progress card whose chat babysits shows the violet dot with `Babysitting #51` instead of `Agent working`. Not built.
- **Paper artboards:** Changes · Pull request · Babysit, Chat · Babysit pill, Chat · Babysit wake card, Babysit · Stopped states. The Paper MCP was not available to the managed agent; draw them and reconcile.
- **gh fallback:** `prTargetRefusal` binds Farol's Git actions, not an agent's own `gh` fallback (README R5).
- **Re-run flaky jobs** (T-5) before spending a fix: once per check per commit, only when the log shows no error lines.
- **Review threads** (T-6): resolve a thread after the fix is pushed, only with **Reply to reviewers**.
