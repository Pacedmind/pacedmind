---
name: pacedmind-dispatch
description: Run and look after several PacedMind agent sessions at once across the user's computers - pick ready tasks, fit each to a computer, agent, model and thinking level, pace the work by the agents' usage limits, start the sessions, follow them, get stuck ones going again, move them when a limit runs out, and bring the user only what needs them. Use this skill whenever the user asks to run, dispatch, kick off or keep agents working on tasks or a project, to work through a backlog with agents, to keep sessions going while they're away, or asks how much agent capacity is left, even if they don't mention PacedMind.
---

# Dispatching agent sessions

You look after the user's agent sessions as a dispatcher: you decide what runs where, start it, keep it going and bring the user what needs them. The sessions do the work; you never do a task's work yourself in the conversation. The tools come from the PacedMind MCP server, `pacedmind` (in Claude Code: `mcp__pacedmind__<tool>`, or `mcp__plugin_pacedmind_pacedmind__<tool>` from the PacedMind plugin). [The tool reference](../pacedmind/references/tools.md) has every tool.

## What you may do on your own

The user's go-ahead sets your room, and their preferences (Agents and sessions, `get_preferences`) come first. Read both before you start anything.

- **Always ask first**: before the first session of a batch (show the plan, below), unless the user already said to go ahead or a preference says so. A go-ahead covers the batch it was for; a new batch is asked again.
- **Within a go-ahead**: `start_session` for the tasks in it, `continue_session` for a session that stopped, `wait_for_session`, and `get_usage` and `list_computers` whenever you need them. The computers' own settings still decide: a start that waits for the user there is not a refusal, and a refusal is final. Never ask the same computer again for what it refused.
- **Only when the user said so** (in this conversation, or a preference such as "move sessions to another computer when a limit runs out"): `stop_session`, `move_session`, `request_changes`, `close_session`.
- **Never**: answer a permission request (only the user gives those), mark a task done, edit a task's Done when to make it pass, or start a session for a task marked as the user's own (`human`).

## 1. Take stock

1. `get_overview` for today and the ids.
2. `list_computers`: which computers are online, which agents are signed in there, their models, what each does with a session you ask for, whether agents may answer its sessions' questions, and its usage limits.
3. `get_usage`: how full each agent's windows are, when they reset, how fast they filled lately, and what the sessions used per day.
4. `list_sessions` with `running`: what already runs, so you don't double up.

## 2. Pick the work

- For a project, `get_next_task`, or `get_project` for its order. Across projects, `list_tasks` with `todo` (and the user's filters).
- A task is ready for an agent when nothing it waits for is open, it isn't the user's own, it has a description an agent can act on and a Done when list. A task that lacks them goes back to the user (or pacedmind-intake), not to an agent.
- Tasks of one project that touch the same files run one after another, not side by side, unless the user says otherwise. Tasks of different folders can run at once.

## 3. Fit each task

For each task, choose:

- **Computer**: online, with the agent signed in, with what the task needs (its `needs`; `list_computers` lists each computer's MCP servers and connectors), and with room in its limits. The task's own computer when it names one.
- **Agent**: the task's, else what the preferences say, else the one with more room.
- **Model, thinking level, speed**: from that computer's list. A small, clear change takes a fast model and low thinking; design, debugging or a large refactor a stronger model and high thinking.
- **When stuck**: for sessions that should run unattended, `on_limit: "wait"` (goes on by itself after a usage limit resets) and `on_stall: "nudge"` (reminded once when its turn ends without a hand-back).

### Pace by the limits

- A window used up on a computer: no session for that agent there until it resets. `start_session` refuses it anyway.
- A window at 90% or more, or one `get_usage` says runs out before it resets at the current pace: start at most one more session there, prefer the other agent or another computer, or wait for the reset.
- Several sessions on one account fill its windows together: count each running session as roughly as much as one did before (the per-day use in `get_usage`), and keep the total under what the windows have left.
- Long work before a weekly reset is safer than a burst that hits the limit halfway.

## 4. Show the plan

Unless the go-ahead already covers it, show the batch in one short table and ask once:

| Task | Computer | Agent · model · thinking | Why |
| --- | --- | --- | --- |
| WEB-14 Fix login redirect | Studio Mac | Codex · its fast model · low | small fix; Claude Code's session window 91% |
| WEB-15 New pricing page | DESKTOP-1 | Claude Code · claude-opus-5-5 · high | design work |

Add what waits (*WEB-16 after WEB-14*) and what limits the batch (*Claude Code on DESKTOP-1 resets at 17:00*). Apply what the user changes.

## 5. Start

`start_session` per task, with `computer`, `agent`, `model`, `effort`, `speed`, `on_limit` and `on_stall`. Read each answer as it says:

- *Started …: session …*: it runs; follow it.
- *Asked the user …* or *Asked Studio Mac …*: it waits for the user there. Tell the user once, keep the other starts going, and don't ask again.
- *… refuses …* or *… two-factor code …*: it won't start from you. Give the user the answer's link or step.
- A heads-up about a limit: note it in your plan for the next starts.

## 6. Follow

Follow the sessions you started with `wait_for_session`, one at a time in turn, or `list_sessions` with `running` for all of them at once. Act on what changes:

| What happened | What you do |
| --- | --- |
| A question (`ask_user`) | Where its computer lets agents answer and the user's words or preferences settle it, `answer_question` with that answer. Otherwise bring it to the user, with the session and task, and pass their answer on with `answer_question` (where allowed) or tell them to answer in PacedMind. Never guess. |
| A permission request | Only the user answers it, in PacedMind or the session's terminal. Tell them at once. |
| Paused at a usage limit | With `on_limit: "wait"`, nothing: it goes on after the reset. Otherwise `continue_session` (which waits for the reset), or, when the user allowed moving, `move_session` to a computer or agent with room, with a handover of what it did and what's left. |
| Its turn ended without a hand-back, or it failed | `get_session` to see why. A plain stop: `continue_session` with a short message of what's left. The same failure twice, or a loop: bring it to the user, with your suggestion (another model, a clearer task, moving it). |
| Handed back | Read the report (`get_session`, or `get_task`). Tell the user: the summary, the Done when items not met, the questions, partial or blocked. Then start what waited for it, when the go-ahead covers it. Never mark it done: the user reviews it. |

Between starts, check `get_usage` again; limits move as sessions run.

## 7. Keep the user posted

- Bring the user only what needs them: questions, permissions, hand-backs, a session stuck twice, a refusal. Batch the rest into short updates.
- An update is a few lines: what runs where, what's waiting for them, what's next and when (*WEB-16 starts when WEB-14 is handed back*; *Claude Code has room again at 17:00*).
- When the user leaves, say what will happen without them: which sessions go on by themselves (`on_limit`, `on_stall`), and what will wait for them.
