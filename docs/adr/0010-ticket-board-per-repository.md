# The ticket board belongs to the repository and agents change it with operations

Farol needed a place to plan work larger than one chat request: tickets a developer can arrange and an agent can pick up, move and finish. Managed Chat runs every CLI with project MCP disabled, so, like the **Todo list**, the agent changes the board through a hidden control line, `FAROL_BOARD:`.

We decided the board belongs to the repository, not to a checkout: it is keyed by the primary checkout, so every linked worktree and every chat of the repository share it, and it is saved in application data (`boards.json`) rather than in `.farol`. A ticket outlives the branch that works on it, and the board must never appear as a committable file.

The control line carries operations (`add`, `update`, `move`, `remove`), not the whole board. They are applied in order, all or nothing, to the newest saved board in one queue, so an agent working from the board it saw at the start of its turn cannot undo what the developer changed since. A refused or malformed line changes nothing; the turn's card says why and the next turn's prompt tells the agent, but no repair turn runs — a board slip is not worth a validation cycle.

Ticket ids (`T-n`) are never reused, so a removed ticket cannot be confused with a new one in an old chat. Farol, not the agent, records which chat added a ticket and which chat took it into In progress; a card says "Agent working" only while that chat's agent is live.

Considered and rejected: a per-checkout board like the todo list (worktrees would split one plan); a full-replace line like `FAROL_TODOS:` (concurrent edits would be lost); storing the board in `.farol` (would join commits and conflict across branches); custom columns (the agent and the prompt need fixed names); a modal for ticket details (DESIGN.md rules modals out, so details take the right column).
