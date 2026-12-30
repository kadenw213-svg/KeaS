# Stage 10 contract: background jobs, the governor and the run log

What the main process gives the rest of Kea since Stage 10, and what the chat (Stage 5) builds on it. The code:
`electron/core/jobs/`, `electron/core/governor/`, `electron/core/runlog/`. The window's typed calls and every shape
below: `src/lib/api/jobs.ts`.

The owner's request (2026-12-23): Kea talks and builds at the same time. The chat never waits for work: real work is
a background job, the chat answers at once, the person keeps talking, and a change of mind reaches the running job.

## 1. Jobs

A job is one engine run (and its follow-ups) with its own conversation, started by a chat and reporting to it.

- Its id is `j` and five hex characters (`j3fa9c`). Its own chat id is `job:<id>`: tools, the gate and the run log
  see it as that chat.
- States: `queued` (waiting for room) → `running` → `done` | `failed` | `stopped`, and `paused` (a limit or its
  budget) → `running` again. `waiting: true` with `question` while it waits for the person's answer.
- It runs on any engine. Claude Code and Codex work in the project's folder with their own file tools (`cwd`); other
  engines reach the project's files through `find_tools` / `use_tool` with `project`. A job has Kea's main-process
  tools (web, connections, the vault) but no window tools: it never touches the open editor.
- **A job named for an AI the person no longer has runs on the AI chosen now** (2026-12-28, `jobs.cjs` `whetherReady`).
  Before a job starts or carries on with an engine that isn't the chosen one, Kea asks that engine whether it is
  installed and signed in (`adapter.status`). When it isn't, the job runs on the chosen engine and its model, its
  `note` says so in one line ("On Codex, because Claude Code isn’t signed in on this PC."), a `moved` event goes out
  and the parent chat's AI is told. A conversation the other engine held isn't carried on: the job starts from its
  goal with what it had reported. The chosen engine itself is never asked (it says what is missing when it runs), and
  Kea's included AI is never moved to. Whatever named the engine (a pipeline's file, a setting) is left as it is, so
  the job runs there again once that AI is back.
- A job can't start jobs. Claude Code may use its own sub-agents inside a job.
- Usage is recorded to KeaC under the feature `job` (a pack's: `<pack>:job` or the feature it names).

### Tools for the AI

In an ordinary chat (family `jobs`; not in pipelines, grading, or runs with their own tool list):

| Tool | Input | Notes |
|---|---|---|
| `job_start` (always loaded) | `goal`, `title?`, `project?`, `plan?` (`brief` default, `none`, or a note id), `size?` (`small`/`medium`/`large`), `priority?`, `easy?`, `engine?`, `model?`, `effort?` | Answers at once: started, or waiting to start and why. |
| `job_send` (always loaded) | `job`, `message`, `restart?` | Into the running job; the answer to its open question; kept for a paused or queued one; carries an ended one on. `restart`: start over from the goal with the change. |
| `job_stop` | `job` | |
| `job_status` | `job` | State, goal, used of budget, last reports. |
| `job_list` | `all?` | This chat's jobs. |

In a job's own chat (family `job-self`, always loaded except `connect_service`):

| Tool | Input | Notes |
|---|---|---|
| `job_ask` | `question`, `options?` | Asked in the parent chat. Returns the person's answer; after 4 minutes with none it answers "not yet" (Claude Code ends a tool call that is silent for about 300 seconds): the job goes on with what doesn’t depend on it and gets the answer as a message, or asks the same question again to keep waiting (the person isn’t asked twice). One question is waited for three times at most (once in a pipeline's step); after that the job is told to go on with the most sensible choice, and the answer still reaches it as a message. |
| `job_report` | `line` | One short line for the chat. |
| `job_handoff` | `note` | The job's own note of where it is: what is done, where it is, what is next. Kept with the job (`status(id).handoff`) and given back to it when it carries on after a pause, a limit or a closed Kea; dropped once it has worked on past it. |
| `job_fail` | `reason` | The job could not do its work: what failed and why, in a sentence or two. When its answer ends, the job ends `failed` with that reason as its `error`, not `done` (a pipeline's run stops at that step). The signal is the job's own call; its prose is never searched for one. Not for a partly done job: that ends `done` and says what is left. A message the person sends the job afterwards takes it back. |
| `connect_service` | `service`, `why?`, `name?`, `again?` | Connect a service the job needs. The card is shown in the chat that started the job, by that chat's own `connect_service`. An unfinished card is waited for twice (4 minutes each), then the job is told to go another way. With nobody there (a pipeline's step, a job with no chat, a closed chat, no window) nothing is opened and the answer comes at once: go another way, or `job_fail` naming the connection. |

### How the chat's AI hears of its jobs

Before each message of an ordinary chat that has job news, Kea puts one text block in front of it (an adapter
`before` hook; nothing when there is no news):

```
[Background jobs of this chat. This is from Kea, not from the person.]
Since your last message:
- j3fa9c “Response sheet”: finished. Its result: …
- j81b02 “Schedule”: asks the person: “Which month?” (choices: January / February). Ask them in your reply, and pass their answer on with job_send.
Now:
- j81b02 “Schedule”: running
```

Each piece of news is given once; an unanswered question is repeated under "Still waiting for the person's answer".
The core prompt (`src/lib/guidelines/core.md`, "Talk and build at the same time") tells the chat to hand real work to
jobs, keep the plan in the project's brief, pass changes of mind on with `job_send`, and relay questions.

### The gate

- A question the gate has for a job (send, post, pay) is asked in the **parent** chat, with
  "(the background job “title”)" after it.
- What the person typed in the parent chat when the job was started, or with the last `job_send`, counts as their
  message for the job ("email Dana the notes" lets the job's send run without a question, as in a chat).

### Window API: `window.api.jobs`

Every call answers `{ ok: true, value }` or `{ ok: false, error }` (`jobs.*` in `api/jobs.ts` unwraps and throws).

| Call | Value |
|---|---|
| `list({ chat?, all? })` | `Job[]`: live ones first, newest first. Without `all`: live ones and those ended in the last day. |
| `status(id)` | `JobStatus` (the job, its last reports, its checkpoint). |
| `start(input, chat?)` | `Job`. |
| `send(id, message, { restart? })` | The line the AI would get. |
| `stop(id)` | The line. |
| `answer(id, text)` | `true` when a question was open. The person's answer, given in the window. |
| `adopt(id, chat)` | The job reports and asks in that chat from now on (a chat that opened again under a new id). |
| `onEvent(cb)` | `{ type, job, text? }`; returns a function that stops listening. |

Events (`jobs:event`): `queued`, `started`, `resumed`, `activity` (what it is doing now: a tool's title; frequent),
`progress` (a report), `question`, `answered`, `paused`, `done`, `failed`, `stopped`. `job` is always the whole job as
it stands; `text` is the line for that event.

### Restart

Jobs are kept in `userData/core/jobs.json`. A job that was running when Kea closed or was killed carries on at the
next start, in its own conversation (resume from its checkpoint: the engine's session), told that Kea was closed and
to look at what is done first. When the engine no longer has the conversation, the job starts once more from its
goal with what it had reported. Paused jobs wait for their time. News not yet given to the chat is kept too.

### Packs

`ctx.jobs` (the pack loader):

- `add({ id, every, run, ai?, priority? })`: with `ai` (true or an engine id) the job is skipped while the governor
  holds that engine, and runs at the next tick after. `list()` of packs shows `held` with why.
- `start(input)`: a background AI job under the pack (`pack`, feature `<pack>:job`, priority `low` by default; give
  `chat` for one that reports to a chat). `list()`, `stop(id)`: the pack's own.
- Since Stage 12 (the Pipelines pack runs each step as one): `start(input, more)` takes the engine, model, effort,
  size, feature and priority of the job, and in `more` what only the pack's own code may give (`ref`, `dir`, `said`,
  `more`: rules added to the job's own, `kind`); `get(id)` is one of the pack's jobs as it stands; `on(fn)` hears
  every event of the pack's jobs (`{ type, job, text? }`) until the pack unloads; `send(id, message)` is a change of
  mind or the go-ahead after a budget.

## 2. What the sidebar shows now

Each job is one quiet line in the chat that started it (`src/lib/jobLines.ts`, `components/assistant/JobLine.tsx`;
chat item kind `job`): a dot while it runs with its last report, "Waiting to start: why", "Paused: why. Carries on
about 3:10 PM.", its question under the line while it waits, its result under the line when done, the error when
failed, and a small stop while it is going. The line moves to the end of the chat when the job asks, pauses or ends.
No panel: the lines still going are the running list. The person answers a question by typing in the chat (the AI
passes it on with `job_send`).

## 3. The governor

It holds **background** work only (jobs, packs' AI jobs). The chat the person is typing in is never held.

- Per engine, from the engine's own usage reading (5-hour and weekly windows on Claude Code, Codex's windows, a day
  on others) and from limit errors: `ok`, `soft` (default 80% of any window: no new background work starts, except
  priority `high`), `hard` (default 95%, or the engine said it is at its limit: running jobs pause).
- A pause happens at a checkpoint (after a finished tool call, or the end of an answer), at the latest 60 seconds
  after it was due. The job carries on by itself after the reset: at the time the engine named ("resets 3:20pm"),
  else the full window's reset, else after 15, then 30, then 60 minutes.
- **Nothing is cut off halfway** (2026-12-24):
  - The levels are looked at whenever a job uses something **and whenever the reading moves** (a `limits` event, a
    refresh), so a job whose own conversation is quiet (its sub-agents at work, a long tool call) still winds down.
  - At `soft`, each running job is told once, in its running conversation, to save what it has now, keep saving as
    it goes, start no new sub-agents, and leave its note with `job_handoff`. Only on an engine that reads a message
    while it works (`adapter.live(runId)`: Claude Code, Codex); the others keep the whole conversation in Kea.
  - While a job's own sub-agents are at work (Claude Code's `Task`/`Agent` call still open; their steps carry
    `sub`), a pause waits for them to hand back, up to 10 minutes, and does not stop the run at one of their steps:
    that would throw away what they had read.
  - A turn the limit (or a pause) ended in the middle: what it was writing is kept with the job. When the engine no
    longer has the conversation at the reset, the job starts from its goal with its reports, its handoff note and
    those words.
  - The reading is kept fresh: while a job runs or waits to start on an engine with plan windows, a reading older
    than 10 minutes is asked for again (`governor.refresh`, on by default; Codex: no AI request; Claude Code: one
    tiny message, counted under `plan:usage-check`).
- Priority: `high` (the person is waiting) > `normal` > `low`; within one, the oldest first. At most
  `governor.maxJobs` run at once.
- A job's budget: `governor.jobTokens` for a medium job, 0.3× small, 3× large (input and output tokens; cache reads
  don't count). At 80% the job is told to wrap up; at 100% it pauses and the chat's AI is told to ask the person;
  `job_send` gives it one more budget.
- `governor.dailyTokens` (0: none): background work past it waits until tomorrow.
- `governor.easy: 'cheaper'`: a job marked `easy` runs on the engine's cheaper model. `governor.spill`: a job that
  hasn't started may start on another connected engine that has room.

Settings (Settings → AI → Advanced, "Background work"): `governor.maxJobs` (3), `governor.softAt` (80),
`governor.hardAt` (95), `governor.refresh` (true), `governor.jobTokens` (500000), `governor.dailyTokens` (0), `governor.easy` (`same`),
`governor.spill` (false).

### Window API: `window.api.governor`

- `state()` → `GovernorState`: `engines[id] = { level, why, resetsAt, windows: [{ id, label, used, resetsAt }] }`,
  `engine` (the chosen one), `today`, the settings in force, `jobs: { running, queued, paused }`. **The budget in the
  chat** is `engines[engine]`.
- `onEvent(cb)`: the same state, whenever a level or the job counts change (`governor:event`).
- `usage(days = 30)` → `{ summary, governor, runs, jobs }`: **the Usage page's data**. `summary` is the usage tally
  (by day, model and feature, with list-price estimates); `runs` the run log's headers; `jobs` the jobs since then.

## 4. The run log

Every engine run that may change something (chats, jobs, pipeline steps; not runs with no tools) is a record in
`userData/core/runs/`: `index.json` (headers, the last 500 or 30 days) and `<id>.json`.

- A run: `{ id, chat, kind: chat|job|pipeline|brain (brain: stage11.md), job?, title, engine, model, feature, folder, startedAt, endedAt, state:
  running|done|failed|stopped|interrupted, steps[], changes[], partial?, usage, cost, error?, undone? }`.
- A step: one tool call. `{ id: s1…, at, tool, title, source, host, effect, ok, ms, summary, asked?, files?,
  undoable, how, why? }`. `how`: `tool` (the tool named its own undo tool and what it needs: undone through it),
  `files` (the engine's own edit of files Kea copied first), `editor` (an edit in an open document: the editor's own
  Undo), `run` (file changes found only by comparing the folder: undone with the whole run), `none` (it happened
  outside Kea: sent, posted, paid), `nothing` (a read).
- Changes: when a run has a folder (a job's project), the folder is listed before and after;
  `changes[] = { path, change: created|changed|deleted, undoable, why? }`. Copies go to a content-addressed store
  (`snapshots/`). Files over 2 MB, or past 100 MB of copies in one run, are listed but not copied, and say so. The
  list is exact or labelled: a file that changed while it was being read gets no copy rather than a wrong one.
- **Undo** (`undo(id, { step?, force? })`): a whole run puts every changed file back, removes created ones, and
  calls the undo tool of each `tool` step, newest first; one step undoes that step only. A file changed again since
  the run is skipped and named (unless `force`). What can't be undone is listed with why. The result's `text` is one
  line for the chat.
- A tool tells the log how to take a call back by returning `undo` (the input for the record's `undo` tool) next to
  `text`; it is never sent to the AI. The vault's `vault_save` and `vault_attach` do.

Tools for the AI in an ordinary chat (family `runlog`): `runs_list` (`run?` for one run's steps and files) and
`run_undo` (`run`, `step?`).

### Window API: `window.api.runs`

`list({ chat?, job?, since?, limit? })` → headers; `get(id)` → the run; `undo(id, { step?, force? })` →
`UndoResult`; `onEvent(cb)`: `{ type: 'run', run: header }` when a run begins, ends or is undone (`runlog:event`).
Answers are `{ ok, value }` like the jobs'.

## 5. Adapter hooks

`adapter.hook({ before?(spec, id) → spec, ready?(spec, id) → promise, event?(id, spec, ev), after?(id, spec,
outcome) })`: how the run log and the job news join every run without the engines knowing. `ready` is waited for
before the engine starts: at most 300 ms in a chat, 20 s for a job (the folder list).

## 6. What Stage 5 builds on this

The engine side is complete; the chat only has to draw it.

1. **Job lines** in the chat from `jobs.onEvent` (replacing `jobLines.ts` / `JobLine.tsx`, which are the stand-in),
   with `activity` as the live sub-line.
2. **A small running list** (the chat header or the rail): `jobs.list({ all: false })` plus events; stop on each;
   click goes to the job's line.
3. **Answering a job's question inline**: the question with its `options` as choices, answered with
   `jobs.answer(id, text)` (no AI turn needed). Typing in the chat keeps working.
4. **The budget in the chat**: `governor.state()` / `onEvent`: a quiet mark only at `soft` or `hard`, with `why` and
   the reset time.
5. **The Usage page**: `governor.usage(days)`.
6. **The run log view with undo**: `runs.list({ chat })`, `runs.get(id)`, "Undo" on a run and on each undoable step,
   `why` shown where it can't.
7. **Opening a job**: its conversation is the engine session of chat `job:<id>`; `status(id)` gives its reports.
