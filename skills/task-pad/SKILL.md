---
name: task-pad
description: The user's to-do list and their channels' shared team to-dos in Mira (Task Pad plugin). Use whenever the user asks what they have to do, what is due today / this week / overdue, asks to remember or add a task, a reminder-like chore, a recurring habit ("every Monday", "each weekday", "on the 1st of every month"), a checklist of steps, or says they finished something; and whenever work in a channel or group needs an owner ("who will do X", "assign this to Lena", "what is on the team's plate").
---

# Task Pad — personal and team to-dos

Task Pad keeps two kinds of lists, and its tools reach you as `task-pad_<name>` on the `mira-plugins` MCP server (claude: `mcp__mira-plugins__task-pad_<name>`).

- **Personal to-dos** of the person this turn runs for: `todo_list`, `todo_add`, `todo_update`, `todo_done`. The same list the Task Pad page, the right-bar status line and the Inbox reminders show.
- **Team to-dos**, one shared list per channel / group, seen by everyone there under "Team to-dos" on the channel head: `todo_team_list`, `todo_team_add`, `todo_team_update`.

## When to call

- "What do I have today / this week / what's overdue?" → `todo_list` with `due: "today"`, `"week"` or `"overdue"`; add `todo_team_list {"assigned":"me"}` to include what teams assigned to them.
- "Remind me to…", "add… to my list", "I need to…" (a task for later, not something to do right now in this session) → `todo_add`. Pass a date when they give one (`YYYY-MM-DD`, `today`, `tomorrow`, `next-week`); resolve "Friday" etc. to a date yourself.
- Something that recurs → `todo_add` with `repeat`:
  - `daily`, `weekdays` (Mon–Fri), `weekly:mon,thu`, `monthly:15` (31 = last day of shorter months), `every:3` (every N days).
  - Completing it (`todo_done`) adds the next occurrence automatically and returns it as `next`; tell the user the next date.
  - "Skip this week's one" → `todo_update {"skip": true}`. "Stop repeating" → `todo_update {"repeat": "none"}`.
- A task with steps (packing list, release checklist) → `todo_add` with `subtasks: ["…", "…"]`. Tick steps with `todo_update {"subtasks_done": ["2"]}` (numbers from `todo_list`, or part of the step text); add with `subtasks_add`, remove with `subtasks_remove`.
- "I did X" / "X is done" → `todo_done` with `match` (part of the title). If it answers `needMore`, show the candidates or call again with the `id`.
- Team work in a channel: "who's doing X?", "what's left for the design team?" → `todo_team_list {"channel": "design"}`. "Put X on the team list and give it to Lena" → `todo_team_add {"channel": "design", "title": "…", "assignee": "Lena"}`. "I'll take it" / "done" → `todo_team_update` with `assignee: "me"` or `done: true`.

## Good manners

- Confirm what you added or changed in one short line (title, due date, repeat, assignee) — not the whole list.
- Don't add a to-do for work you are about to finish in this very turn.
- Team lists are visible to the whole channel: add or reassign team items only when the user asked for it. A channel gets its list once someone opens "Team to-dos" on its head; if a team tool says no list matches, tell the user to open it once.
- Observers can read team lists but not change them; the tools answer `readOnly` then — say so plainly.
- Dates are the user's local days; an overdue task keeps its date until it is done, moved or skipped.
