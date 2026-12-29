# Stage 2 contract: one tool registry, one tool server, the engine adapter

What agent A (main process: registry, server, gate, engine adapter) and agent B (window: editors, tool families,
batch tools, the sidebar on the new events, the step-count measurement) build against. Plan: Kea Suite
`plans/kea/rethink/build-plan.md`, section 1.1 and Stage 2.

If the code and this file disagree, the code on `stage2-a` is right and this file gets fixed in the same commit.

## 1. Where things are

| Part | File | Owner |
|---|---|---|
| The registry (records, scopes, listing modes, search) | `electron/core/tools/registry.cjs` | A |
| The permission gate | `electron/core/tools/gate.cjs` | A |
| The one tool server (MCP over local HTTP) | `electron/core/tools/server.cjs`, `jsonrpc.cjs`, `stdio-bridge.cjs` | A |
| Main half of window-hosted tools | `electron/core/tools/windowHost.cjs` | A |
| The registry, the gate and the hosts together (`list`, `find`, `call`, the IPC) | `electron/core/tools/index.cjs` | A |
| Tools that run in the main process | `electron/core/tools/builtin/*.cjs`, listed in `builtin/families.cjs` | A |
| The engine adapter and its IPC | `electron/core/engine/adapter.cjs` | A |
| The Claude Code engine | `electron/core/engine/claudeCodeEngine.cjs` (was `assistantPlan.cjs`) | A |
| Window half of the tool host | `src/core/tools/host.ts` | A writes it, B uses it |
| Tool families that run in the window | offered in `src/core/tools/families.ts` (`startTools()`); the tools themselves are where they were (`src/lib/editorTools.ts`, `fileTools.ts`, `connectionTools.ts`, `projectLive.ts`, `askPerson.ts`…) | A: all but editors. B: editors |
| An editor's own tools | registered by the editor (section 5) | B |
| The sidebar drawing engine events | `src/lib/assistant.ts` (`askEngine`, was `askPlan`) | A moves it onto the events, B owns it after |

## 2. A tool record

One shape everywhere (the registry, `tools/list`, `tools:list`):

```
{
  id            the name engines call it by: [a-z0-9_]{1,64}, unique within a scope
  title         a few words for the chat's step line ("Set a range")
  description   what the AI reads
  input_schema  JSON schema, type "object"
  source        "core" | "pack:<id>" | "connector:<id>" | "mcp:<id>" | "api:<id>" | "saved"
  host          "main" | "window" | "sandbox" | "remote"
  effect        "read" | "write-local" | "write-external" | "public" | "spends-money"
  undo?         the id of the tool that undoes it
  tags          words find_tools matches besides the id, title and description: the family first ("sheet", "browser")
  needs         connection ids it can't run without; a record whose needs aren't connected isn't listed
  pinned?       true: always loaded, also in the lean list (section 3)
}
```

- `effect` is what the tool does at its worst. A tool whose effect depends on its input (a click that may submit a
  form) declares the ordinary one and asks the gate for the stronger one when it applies (`ctx.approve`, section 4).
- `host: "sandbox"` and `"remote"` are in the shape for Stage 7 and 12. The registry refuses to run them until then.
- Tool results are `{ ok, text, image? }` (`image`: `{ dataUrl, width, height, note? }`). Keep `text` short: what
  changed, not the content read back.

### Scope
Every list and call names a scope: which chat is asking.

```
{ tab?      the chat's own file: the tab id (a pipeline step's hidden chat: "pipeline:<run>:<step>")
  only?     true: only that tab's own tools, nothing shared (AiHooks.toolsOnly: a pipeline step, a web agent)
  file?     another open file's editor tools (what find_tools / use_tool with `file` list and run)
  project?  a project folder: the project tools act on it (`info`: its name and daily limit)
  refs?     ["mcp:<url>#<tool>", "api:<name>#<op>"]: only these connection tools (a session's allow-list)
  outside?  true: an outside app on the control server: the workspace tools and the active tab's tools
  label?    who is asking, for an approval question ("A Claude Code session")
  chat?     the chat a call is made for, when the scope itself isn't that chat's
  search?   true: the engine can't search the web itself, so `web_search` is listed
  none?     true: no tools at all (a grade estimate, a pipeline step's one question) }
```

A main-process family says which scopes it serves with `when(scope)` (`registry.add(owner, records, { when })`); a
window family returns `[]` for the scopes it doesn't serve. The meta tools and the Google tools are offered to a
chat's own scope only (`tab`, without `only`); the pages Kea shows (`browser_read`, `browser_click`, `browser_type`;
`docs/contracts/stage17.md`) to a chat and to an outside app;
`kea_batch` (several calls as one request, each through the gate) to an outside app only.

## 3. Listing modes

- **full**: every record in scope. For engines with their own tool search (Claude Code: it defers them). Over MCP a
  pinned record carries `_meta: { "anthropic/alwaysLoad": true }`, which Claude Code reads: the pinned tools stay
  loaded and the rest are listed by name until it looks one up.
- **lean**: the pinned records only. For engines without tool search (Codex, Gemini CLI, the API loops in Stage 3).
  - `find_tools({ query, file?, project? })`: up to 12 matching records with their input schemas. `file`: another
    open file (tab id or name) to search that file's editor tools. `project`: a project folder's tools. A match has
    every word of the query; when nothing does (a query written as a sentence), the answer gives the closest five
    (at least two of its words) and says they are only the closest.
  - `use_tool({ tool, input, file?, project? })`: runs any record in scope through the gate.
  - Both are also in the full list (first): they are how a chat reaches a tool outside its own scope (another open
    file's editor, a project). They replace `editor_tools`/`use_editor` and `project_tool`.

Pinned today: `find_tools`, `use_tool`, `go_to` ("take me to": `docs/contracts/stage18.md`), `ask_person`, `connect_service`, `list_project_files`, `read_project_file`,
and the current editor's read tool (`read_document`) and its batch tool (`apply_edits`: the editor's own in a
spreadsheet, document or presentation, the shared one elsewhere). (`pinned: true` on the tool, or its name in
`PINNED` in `src/lib/editorTools.ts`.)

A session's mode comes from its engine's `toolSearch` capability. Until Stage 3B the window ran an API loop of its own (`askApi`, gone: `apiLoop.cjs` in main) that took
the full list.

## 4. The gate

`gate.check({ record, input, scope, chat })` runs before every call, whoever the engine is.

| Effect | What happens |
|---|---|
| `read`, `write-local` | Runs. Never asks. |
| `write-external` | Runs when the connection in `needs` is granted changes (granted when it was connected; Stage 7 adds least access). Refused in words when it isn't. |
| `public` | Runs without a question when the person's own typed message in this chat clearly asked for it (the 0.191 rule, `gate.clearlyAsked`: "email Ana the schedule" lets a send run, not a delete). Otherwise asks the person once in the chat (Allow / Don't), with what and where. No chat to ask in (an unattended run): refused, with "needs the person". Stage 11's outbox replaces the refusal. Since Stage 15 (`stage15.md`, sections 8 and 9): a pipeline's step runs it without a question; a big delete that can't be undone always asks; an email from a step that read outside text always asks. |
| `spends-money` | Always asks (as above), and checks the connection's cap (Stage 7 sets caps; none today). |

- **What the person asked**: the window tells the gate what the person typed in a chat this turn (`tools:said`,
  `assistant.ts` `noteTyped`): their message, what they type while it works, and their typed answers to a question.
  A button's prompt, a pipeline step, Kea's own messages and anything read from an email, page or file never count.
  A stronger action a tool finds mid-run (`ctx.approve`) always asks.

- A tool that finds out mid-run that this call is stronger than its record (`browser_click` on "Delete account";
  since Stage 15 the browser asks only for a big delete, and refuses a click that pays):
  `await ctx.approve({ effect: 'public', what: 'click “Delete account”', where: url })` → `true`/`false`. Window tools
  get the same `ctx.approve`; it goes to the main gate over `tools:approve`.
- **Tools the engine brings itself** (Claude Code's shell and file tools, the person's own Claude connectors) reach the
  gate through the engine's permission tool (`kea_permission`, served only to Claude Code sessions):
  - a command, or a file read or change inside the chat's folder: runs;
  - a file outside the folder: asks;
  - a connector tool: classed by its name (`gate.classify`): reading runs; changing runs; sending, posting, sharing
    or deleting runs when the person's own message asked for it and asks otherwise; paying asks. A connector the
    person switched off in Settings is refused.
- Every call is logged (the last 2,000): `{ at, chat, tool, source, host, effect, ok, ms, inBytes, outBytes, asked }`.
  `tools:stats` reads it (section 7). This is the base of the step-count measurement.
- What a tool the registry doesn't describe does is read from its name (`gate.classify`): a connection's tool that
  says it changes something (`changes: true`, no `effect`) is listed as `by-name` by the window and classified in
  the main process.

Removed with it: `shellPermission.ts` ("Always allow"; its matching of the person's message is `gate.clearlyAsked` now), the window agent's dialog on
every click, `sessionConnectors.ts`'s dialog, the settings `assistant.connectorsAskFirst`, `assistant.shellTools`,
`assistant.askBeforeCommands`, `assistant.shellAllow`.

## 5. Window-hosted tools (B)

```ts
import { provide, type WindowTool, type ToolScope } from '../../core/tools/host';

// A family offers its tools for the scopes it serves, and [] for the others. The returned function takes it back.
const off = provide('sheet-batch', (scope: ToolScope) => (scope.tab === tabId ? tools : []));
```

`WindowTool` is `AssistantTool` (`src/store.ts`), which has the registry's fields as optional ones:

```ts
interface AssistantTool {
  name: string;                 // the record's id
  description: string;
  input_schema: { type: 'object'; properties: Record<string, unknown>; required?: string[] };
  title?: string;
  effect?: ToolEffect;          // default: 'read' when the name starts with a read verb, else 'write-local'
  source?: string;              // default 'core'
  tags?: string[];
  pinned?: boolean;
  undo?: string;
  run(input: any, isStopped?: () => boolean, ctx?: ToolRunCtx): string | Promise<string>;
}
interface ToolRunCtx { approve(a: { effect?: 'public' | 'spends-money'; what: string; where?: string }): Promise<boolean> }
```

- The provider is called each time the tools are listed or one is run, so it reads the editor's current state. Throw
  from `run` with what went wrong; the text goes back to the AI.
- `AssistantTool` (`src/store.ts`) has the same optional fields (`effect`, `title`, `tags`, `pinned`, `undo`), so a
  tool can be marked where it is defined before it moves.
- **Until an editor registers itself**, the `chat` provider in `src/core/tools/families.ts` offers an editor's tools
  from its `AiHooks` (`toolsFor()` in `src/lib/editorTools.ts`: `hooks.tools` plus the shared read, replace, insert,
  comment, look and `apply_edits`), as `write-local` unless the tool says otherwise or its name starts with a read
  verb. An editor that marks its own tools (`effect`, `title`, `tags`, `pinned`) needs nothing else; one that wants a
  family of its own calls `provide()`.
- **Batch tools** are ordinary records an editor registers for its tab: effect `write-local`, tags
  `[<editor>, …, 'batch']`, the main one (`apply_edits`) `pinned`. One call, one undo step, a short result that names
  any edit that failed (the rest are still made), no read-back:
  - spreadsheets (`src/editors/sheet/aiTools.ts`): `apply_edits` (`{op: set | format | insert_rows | delete_rows |
    insert_columns | delete_columns | find_replace | sort | filter | freeze | chart | conditional_format}`), and each
    as a tool of its own: `set_range` (a 2D array, or one formula filled through a range), `format_range` (one range
    or a list of them), `insert_rows`/`delete_rows`/`insert_columns`/`delete_columns`, `find_replace`, `sort_range`,
    `filter_range`. `read_document` gives each sheet as a grid with row numbers, column letters and formulas;
  - documents (`src/editors/doc/aiBatch.ts`): `apply_edits` by ¶ number, heading (its section) or quoted passage
    (`{op: rewrite | insert | delete | join | style | replace}`), and `find_replace`. A rewritten paragraph keeps its
    node, so a save still goes into the Word file it came from (`docxPatch.ts`);
  - presentations (`src/editors/slides/aiBatch.ts`): `apply_edits` whose kinds are the slide and element edits
    (`add_slide`, `set_slide`, `update_element`…, no longer tools of their own) plus `style` (every title, body…)
    and `replace`; `find_replace`. `read_document` lists every element with its id;
  - the other editors keep the shared `apply_edits` (`{tool, input}` pairs, `src/lib/editorTools.ts`).
  A pipeline Module step saved with a tool these replaced still runs (`packs/pipelines/lib/olderActions.ts`).
  `node scripts/measure-steps.cjs` replays everyday edits through the registry and reports calls and tokens.
- How the main process reaches them: `tools:window:req` / `tools:window:res` (section 7), once the page has said
  `tools:window:ready`. With no window open the server opens one hidden.

## 6. The engine adapter

In the main process (`adapter.cjs`):

```
adapter.capabilities(engineId)   → { followUps, toolSearch, streamsText, subAgents, ownFileTools, usageWindows, perRunMcp, asksThroughKea, vision }
adapter.start(spec)              → run { id, on(listener), stop(), done: Promise<Outcome> }
adapter.send(runId, content)     → true when a working run took another message from the person (spec.followUps);
                                   false: it has answered everything or ended, so start a new run with it.
                                   Every engine takes them: Claude Code on its open input, Codex as the next turn
                                   in its open app server, Gemini CLI and Antigravity CLI as the next turn of the
                                   conversation started by the adapter in the same run (stage3.md)
adapter.resume(spec, session)    → start() with spec.resume
adapter.usage(engineId)          → the engine's last usage reading (Claude Code: 5-hour and weekly windows)
```

A run belongs to the main process: it goes on when the window closes, and what it used is recorded in the main
process (`usageTally`), not by the window.

### `spec` (also what the window sends with `aiEngine:run`)
```
{ engine: 'claude-code',
  chat: string,               // the chat it belongs to (today the tab id; "pipeline:<run>:<step>", "grade:<tab>")
  content: ContentBlock[],    // the message, as Anthropic content blocks
  system: string,
  model?, effort?,
  resume?: string, fork?: boolean,
  cwd?: string,               // the chat's folder: the engine's own file tools and commands work there
  web?: boolean | 'search',
  tools?: 'all' | 'own' | 'none',   // all (default): scope { tab: chat }; own: { tab: chat, only: true }; none: no Kea tools
  warmNext?: boolean,
  followUps?: boolean,        // a chat with the person: the run's input stays open until every message is answered
  tags?: { feature, call? } } // usage labels for KeaC: the tally's feature, and the per-call report's fields
                              // (call: { feature, reason, conv, kind, shape })
```
`Outcome`: `{ session, usage: { input, output, cached, cacheWrite }, turns, steps, text, error?, errorKind?: 'limit' |
'signed_out' | 'failed', stopped? }` (`input` counts what was written to the cache; `text`: the whole answer; a run
that took more messages adds its answers' usage and turns up, and sends a `done` event for each).

The person's own connectors load in a run with `tools: 'all'` (the sidebar) unless Settings → AI → Advanced switched
them off; never with `'own'` or `'none'`. Only a `'none'` run may be answered by a spare started ahead (`warmNext`).

### Events (`aiEngine:event` → `{ run, ev }`)
| `ev.type` | Fields | When |
|---|---|---|
| `started` | `engine`, `session` | The engine began; `session` is its id to resume with |
| `text` | `id`, `delta` | Words as they stream (`id`: the message) |
| `thinking` | `id`, `delta` | Reasoning as it streams |
| `message` | `id`, `text?`, `thinking?` | A whole message from an engine that doesn't stream |
| `tool` | `id`, `name`, `title`, `input`, `own` | A tool call began. `name` without the `mcp__kea__` prefix; `own`: true for the engine's own tool or connector |
| `tool-result` | `id`, `ok`, `text`, `image?`, `sub?` | It ended (`image`: a data URL). `sub` (on `tool` too): a step of one of the engine's own sub-agents, with the id of the call that started it |
| `usage` | `id`, `input`, `output`, `cached`, `context` | One model call's tokens (`context`: the whole prompt plus answer, for "how big is this conversation") |
| `limits` | `fiveHour`, `week` | The engine's plan windows changed |
| `done` | `usage: { input, output, cached }`, `turns`, `steps` | The turn finished (`steps`: tool calls) |
| `error` | `kind`, `message` | It failed |
| `stopped` | | The person stopped it |

Unchanged until Stage 3's engine picker: `assistant:plan-status`, `assistant:plan-signin`, `assistant:plan-usage-get`,
`assistant:plan-usage-refresh`, `assistant:plan-usage`, `assistant:connectors`.
Gone: `assistant:plan-send`, `assistant:plan-stop`, `assistant:plan-event`.

## 7. IPC channels

| Channel | Direction | Payload → answer |
|---|---|---|
| `tools:list` | window → main (invoke) | `(scope, { mode? })` → records |
| `tools:find` | window → main (invoke) | `(scope, query)` → records |
| `tools:call` | window → main (invoke) | `(scope, name, input, { chat?, call? })` → `{ ok, text, image? }` (through the gate) |
| `tools:stop` | window → main (invoke) | `(call)` → stops a running `tools:call` |
| `tools:stats` | window → main (invoke) | `(chat?)` → `{ calls, byTool, asked, ms, inBytes, outBytes, log }` |
| `tools:approve` | window → main (invoke) | `(callId, { effect, what, where? })` → `{ allow }` (a window tool asking the gate) |
| `tools:window:req` | main → window (send) | `{ callId, kind: 'list' \| 'call' \| 'resources' \| 'resource' \| 'tabs', scope, name?, input?, uri? }` |
| `tools:window:res` | window → main (send) | `{ callId, ok, result?, error? }` |
| `tools:window:stop` | main → window (send) | `{ callId }` |
| `tools:window:ready` | window → main (send) | the page's tool host has started (only Kea's own window counts) |
| `tools:ask` | main → window (send) | `{ askId, chat, effect, what, where? }` (the gate's question, shown in that chat) |
| `tools:answer` | window → main (send) | `{ askId, allow }` (`allow: null`: no one there to answer) |
| `aiEngine:capabilities` | window → main (invoke) | `()` → `{ [engine]: capabilities }` |
| `aiEngine:run` | window → main (invoke) | `(runId, spec)` → `Outcome`, when the turn ends |
| `aiEngine:stop` | window → main (invoke) | `(runId)` → `true` |
| `aiEngine:send` | window → main (invoke) | `(runId, content)` → `true` when the working run took the message |
| `tools:said` | window → main (send) | `{ chat, text }`: what the person typed in that chat this turn (`''`: nothing of their own) |
| `aiEngine:event` | main → window (send) | `{ run, ev }` |

`control:*` (Settings: other apps using Kea) is unchanged. `kea-control:req` / `kea-control:res` are gone
(`tools:window:*` replaces them).

In the window these are `api.tools` and `api.aiEngine` (`src/lib/api/tools.ts`, `electron/core/ipc/tools.preload.cjs`).
(`api.engine` and `engine:*` are the native picture engine's, from before.)

## 8. Prompts
`systemFor()` in `src/lib/assistant.ts`: the core prompt is `core.md` plus the editor's own guides. School's two files
(`academic.md`, `classes.md`) are added only when the person has classes (`scholar`), `academic.md` only in a
document. In Stage 4 they become the School pack's `prompts` with the same rule.
