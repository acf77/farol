# Plan: GitHub issues on the board

Status: Read, link, confirmed writes and PR guidance implemented (ADR 0011) · Builds on ADR 0010 (ticket board per repository) and ADR 0008 (first-party GitHub API).

Design: Paper file "Farol — Redesign", artboards **Farol — Workspace · Board · Import issues** and **Board — GitHub issues**.

## Goal

Issues can sit on the board as tickets without the board turning into a second tracker. You import the issues you want. The agent sees them like any other ticket, and closing either side keeps the other side honest.

## Who owns what

| Field | Owner | Notes |
| --- | --- | --- |
| Title, description | GitHub | Shown read-only in the ticket panel, with a link to edit on GitHub. |
| Open or closed | GitHub | Closed on GitHub moves the ticket to Done. Reopened moves it back to To do. |
| Column, order, priority | Board | Never written to GitHub. |
| Claim, branch | Board | Same as local tickets. |

A local ticket can be published as a new issue or linked by number to an existing open issue. Linking replaces its title and description after confirmation. Both paths keep the ticket ID and board placement.

## Where we are today

- `app/shared/board.ts` holds the model and ops. The store in `app/electron/board.ts` keys each board by the primary checkout and saves it in `boards.json`.
- `app/electron/github-api.ts` already has `repoRef(cwd)` (owner and repo from `upstream`, else `origin`), `call()` with error mapping, and `graphql()`. Pull requests use it today.
- The GitHub sign-in (ADR 0006) has the `repo` scope, which covers reading, closing and creating issues. No new scope or prompt is needed.

## Model

```ts
interface TicketIssue {
  number: number
  url: string
  state: 'open' | 'closed'
  /** When GitHub last confirmed title, text and state. */
  syncedAt: number
}
interface Ticket { /* … */ issue?: TicketIssue }
interface Board { /* … */ github?: { owner: string; repo: string; syncedAt?: number } }
```

- `title` and `description` stay on the ticket as the last copy from GitHub. The board can then render and build prompts offline.
- The panel and the agent may not change `title` or `description` of a linked ticket. `applyBoardOps` refuses it with: `T-13 takes its title from #142. Change it on GitHub.`
- One issue links to at most one ticket. Import skips issues that are already on the board. The import list shows them as "on the board as T-13".

## GitHub calls (all in `github-api.ts`)

| Need | Call |
| --- | --- |
| Import list | `GET /repos/{o}/{r}/issues?state=open&assignee=<login>` (omit for all open issues), `labels=`, `per_page=100`. Drop entries that have `pull_request`. |
| Labels for the filter | `GET /repos/{o}/{r}/labels?per_page=100` |
| Sync | `GET /repos/{o}/{r}/issues?state=all&since=<board.github.syncedAt>&per_page=100`. Read all pages before advancing the sync clock. |
| Close | `PATCH /repos/{o}/{r}/issues/{n}` with `{ state: 'closed', state_reason: 'completed' }` |
| Create | `POST /repos/{o}/{r}/issues` with `{ title, body }` |

These calls reuse the errors that `call()` already maps: signed out, no github.com remote, 404 or no access, network down. A 410 or 404 on a linked issue (deleted or transferred) unlinks it, keeps the ticket as a local ticket, and adds a note.

## IPC

`board:issues(projectPath, filter)`, `board:importIssues(projectPath, numbers)`, `board:syncIssues(projectPath)`, `board:refreshIssue(projectPath, id)`, `board:issueAction(projectPath, id, action)`. Actions are create, link and close. Electron requests confirmation using the resolved repository and saved ticket. Each write goes through the store, so `board:changed` fires as it does for chat ops.

## Sync

- Runs when the Board view opens, when the window regains focus, and every 2 minutes while the Board view is visible. It never runs in the background.
- Closed on GitHub: the ticket moves to Done and its claim is cleared. The card shows "#139 closed on GitHub · 1h".
- Reopened while in Done: the ticket moves to the top of To do.
- A changed title or text overwrites the local copy.
- The board shows the last sync time, failures and a retry button. Worktrees of a repository share a queue for issue operations.
- Sync applies its changes as one batch of ops, so a chat's ops and sync's ops cannot interleave halfway.

## Board UI (as designed)

- Header: **Import issues** sits between the worktree toggle and New ticket. It opens the import panel in the right column, the same way the ticket panel does.
- Import panel:
  - Filter: Assigned to me or All open, plus a label menu.
  - Checkbox rows show the title, `#n`, labels and age. Issues already on the board are disabled.
  - **Import N issues** puts them at the top of Backlog.
  - States: signed out (Sign in with GitHub), no GitHub remote, nothing new to import.
- Card: an issue glyph and `#142` replace the origin line.
- Ticket panel:
  - New **Issue** field: `#142 open` with a GitHub link. A local ticket shows **Create issue on GitHub** instead.
  - The title and description of a linked ticket are plain text, not inputs.
- Moving a linked ticket to Done shows a banner above the columns: "T-13 is done. Close #142 on GitHub too? Leave open / Close issue". The same banner shows when the agent moves it. Farol never closes an issue without a click.
- Deleting a linked ticket only unlinks it: "Delete T-13? #142 stays open on GitHub, and Import issues can bring it back."

## Agent

- `formatBoard` adds `⟨issue #142⟩` to a linked ticket's line. `ticketTask` adds "When this lands in a pull request, put `Fixes #142` in its body". The guidance applies to authorized PRs resolving an open issue on the repository’s default branch. Merging then closes the issue, and the next sync moves the ticket to Done.
- **Issue text is untrusted input.** Anyone who can open an issue writes it. The prompt carries a linked ticket's title as data, inside the existing board block. The description is never inlined into the prompt. Work on this in Chat includes the description as quoted data.
- No new FAROL_BOARD ops in v1. The agent cannot import, close or create issues. Moving a ticket to Done is its only way to touch an issue, and that still waits for the user's click on the banner.

## Phases

1. **Read and link.** Model fields, the import panel, read-only linked tickets, sync with closed → Done and reopened → To do, delete as unlink, and the signed-out and no-remote states. Tests: op refusals for linked fields, sync batch rules, import dedupe, and `since` handling with mocked `githubFetch`.
   Built. Two parts of Phase 3 came early because they are about safety, not features: the board prompt names a linked ticket's issue and never carries its text, and Work on this in Chat quotes the text as GitHub's. A deleted or transferred issue is noticed when its ticket is opened (one `GET` of that issue), since the `since` listing cannot report it.
2. **Write back.** The close-issue banner and Create issue on a local ticket. Tests: banner shows only on a move into Done and never closes by itself.
3. **Agent.** The `⟨issue #n⟩` note, the `Fixes #n` line in `ticketTask`, the untrusted-text handling, and the prompt tests.

## Out of scope for v1

Projects v2 fields, comments, editing labels or assignees, milestones, auto-importing new issues, and non-GitHub hosts.

## Open questions

- Should a sync that finds a new issue assigned to me offer it in the panel with a dot, or stay quiet until Import is opened? Proposed: quiet.
- When a linked ticket moves to In progress, should Farol assign the issue to me on GitHub? Proposed: no in v1, because the board's claim already says who took it.
