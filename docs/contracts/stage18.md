# Stage 18 contract: instant "take me to"

"Take me to my exam due tonight", "bring up the budget spreadsheet", "open where I enroll in classes": Kea lands on
the exact place in well under 3 seconds. A list of everything Kea can open answers first, with no AI. Only when more
than one thing fits is the AI asked one small question.

If the code and this file disagree, the code is right and this file gets fixed in the same commit.

## 1. Where things are

| Part | File |
|---|---|
| What was asked, the scoring and the decision (no Electron, no files) | `electron/core/goto/resolve.cjs` |
| The list of candidates, its sources, the one AI call, `window.api.goto` | `electron/core/goto/index.cjs`, `electron/core/ipc/goto.preload.cjs` |
| The window: opening a target, the chat's fast path, the tool | `src/core/goto/go.ts`, types in `src/lib/api/goto.ts` |
| The bar's rows | `src/core/vault/AddBar.tsx` (`goItems`) |
| Tests | `test/goto/goto.test.mjs` (the list, timing, the AI call), `test/goto/goWindow.test.mjs` (the window) |

## 2. What is asked (`parse`)

`parse(text, now)` → `{ go, work, natural, words, kinds, time, due, next }`.

- `go`: it starts the way people ask to be taken somewhere: take me to, bring up, go to, open, show me, pull up, jump
  to, where is, find (with "please", "can you", "Kea," in front).
- `work`: it also asks for something to be made or changed ("open the budget and fix the totals"), or is long. That
  is the chat AI's, never a place to go by itself.
- `words`: the words that name the thing, as stems, without filler ("my", "the", "where", "I").
- `kinds`: kind words: exam/test/quiz, assignment/homework, shift, event, document/file/spreadsheet, chat, note,
  site, settings, workspace. A candidate satisfies one by being that kind of thing or by having the word in its name.
- `time`: tonight, today, tomorrow, yesterday, this week, next week, this weekend, a weekday, overdue → the days
  meant. `due` and `next` prefer what is coming, soonest first.

## 3. A candidate and a target

```
{ id, type, title, also?, hint?, kind?, date?, dateEnd?, done?, at?, same?, target }
```

`type` is `place | setting | workspace | file | tab | chat | date | note | site | link`. `also` holds other words it
answers to (a class's name, a site's address and what Kea wrote down about it, a folder). `same` marks things that
repeat under one name (a class that meets every week): the best of them stands for all.

`target` is what the window opens (`openTarget`):

| `go` | Opens |
|---|---|
| `place` | `goPlace(place, args)`; a pack that is off is turned on for it |
| `settings` | Settings, at `section` |
| `workspace` | `goWorkspace(name, pack)` |
| `file` | the file (the tab it is already open in comes forward) |
| `tab` | an open file that was never saved |
| `chat` | the chat |
| `date` | what the item's pack says (`open: { place, args }`), else the Calendar on its day with the item showing |
| `note` | the project's notes at that note |
| `url` | the page, through `openLink` |

## 4. The sources

Each is a function that lists candidates; `createGoto({ sources })` keeps each list for a short while and rebuilds a
stale one in the background, so an answer never waits on a slow folder. A source that was never built is waited for
once, for at most 1.2 seconds. The list is built once shortly after Kea starts.

| Source | What |
|---|---|
| `places` | the core's places, Settings, each loaded pack's places, Pipelines |
| `workspaces` | every workspace |
| `chats` | saved chats by title; not a chat that was only someone asking to go somewhere (its title starts as a go-phrase and it has at most two turns): Kea names a chat after its first message, so "open my bank" would otherwise find the chat called that |
| `recent`, `files` | recent files; file names in the workspaces and in Desktop, Documents and Downloads (`KEA_SEARCH_ROOTS` in a development copy). Names only, the kinds Kea opens, no hidden or program folders, at most 6,000 files, 5 folders down and 2.5 seconds |
| `dates` | the dates feed from 30 days back to 120 ahead: School's work and exams, Work's shifts, the person's events |
| `notes` | notes in every project, and links written in notes (Personal's saved links are lines of a note) |
| `sites` | site and app memory (each saved address by its title; the site by its name and what Kea wrote about it), and sites a sign-in is saved for, by address only |
| `offered` | websites a pack offers by what people call them (`ctx.provide('goto.places', () => [{ title, names?, also?, hint?, url }])`): School's class site is "School: Class site", "College site", "Student portal", its platform's name |
| from the window (`extra`) | files open in tabs, each Settings page |

A new kind of thing to go to is a new source here (and, when the window has to open it a new way, a new `go`). What a
pack has reaches the list through the dates feed, its places, the vault and `goto.places`.

Not in the list: programs on the PC (app memory's `path`). Kea doesn't start a program from a remembered path.

## 5. The decision, and the one AI call

`decide(ranked)` → `{ pick, sure, list }`. `sure` when the first candidate has everything asked and the next is
clearly behind (0.12). Otherwise `list` is the few that could be meant (at most 6). A candidate needs at least half of
the naming words: being the right kind of thing is not enough.

`resolve({ text, extra, ai, choose })` → `{ how, sure, pick, list, ms, aiMs?, aiTimedOut?, go, work, natural }`.

- `sure`: go there. `how: 'local'`. No AI.
- Not sure, and `ai` is not false, and Settings → AI → Advanced "When more than one thing fits, let the AI pick"
  (`goto.ai`) is on: **one** call (`askAi`): a two-sentence instruction, what was said, and the numbered names of the
  candidates in `list`. Never the chat, the vault or any file. It runs on the chosen engine with the easy model, low
  effort and no tools, and is stopped after 2.5 seconds (`AI_WAIT_MS`). A number picks (`how: 'ai'`, `sure: true`);
  0, anything else, an error or no answer in time leaves `sure: false` and the list.
- `choose: <id>`: the choice is already made (the person in the bar, the chat's AI from the list). No AI.
- **Usage:** the call is recorded like every AI call, under the feature name `take-me-to` (`tags.feature` and
  `tags.call.feature`, kind `other`, a new `goto-…` conversation id each time), so the Kea account's usage records
  and `/ai-usage` see it.

## 6. Where it is used

- **The bar (Ctrl+K).** Every keystroke asks the list (no AI). A sentence (`natural`) shows where it leads as rows
  under "Take me to", first in the list when it was said as a go-phrase. Enter on the first row goes there. When
  more than one thing fits, Enter on the first row asks the AI's pick first; any other row is the person's choice.
- **A chat message** (`goFromChat`, called from `ask()` for a typed message with nothing attached): a go-phrase that
  is not `work` and resolves `sure` (by itself, or by the AI's one pick) opens the place at once and adds one line,
  "Opened …". No engine run. Anything else goes to the chat's AI as before. Settings → AI → Advanced: "In a chat,
  'take me to …' goes straight there" (`goto.chat`).
- **The AI's tool** `go_to({ what, choose?, url? })` (`electron/core/goto/tool.cjs`; `effect: 'read'`, pinned, in the
  main process, so every engine has it in a chat and in a voice call, with a file in front or not; never in a
  pipeline's step, a background job or an app outside Kea). The person describes where they want to be and never
  gives an address:
  - one thing fits → it opens. A place, file, chat, note, dated item or Settings page opens in Kea's window (the
    main process asks the window: `windowCandidates()` for what only it knows, `openTarget` to open) and the window
    comes forward. A website opens where the AI can go on working in it: a class site in its own signed-in window
    (the pack's `goto.show`), anything else in a tab of Kea's browser brought up for the person
    (`keaBrowser.open` + `show`; a tab already on that address comes forward as it is). The answer names the tab and
    says when a sign-in page shows and whether Kea has the sign-in saved (`browser_sign_in`). With "Open pages in my
    own browser" on (`browser.outside`), the site opens there.
  - the chat that is asking is never the answer (`skip`: a new chat is named after the request itself).
  - several fit → the list, nothing opens; the AI calls again with `choose` or asks which, by name. One close thing
    that may not be it is listed the same way. The AI is the pick, so the tool never makes the small call.
  - nothing fits → the AI is told to work the site out (a service's own address, what it knows about the person) and
    call again with `url`; it never asks the person for an address. An address the AI wrote opens in Kea's browser,
    as `browser_open` would; it loads in a pack's signed-in window only when the person themselves asked to go
    somewhere.
  - In a run that has read text from outside (a voice call counts from its start), a file opens unasked only when
    the person's own last few messages, typed or said, ask to go somewhere (`resolve.cjs asksToGo`, anywhere in the
    sentence); otherwise the gate asks, in the chat or beside the call.
  The bar and `goFromChat` still open a website the way `openLink` does (a class site signed in, anything else in the
  person's browser).

## 7. Timing

`test/goto/goto.test.mjs` measures it over the real sources plus 9,000 stand-in candidates: the first answer
(building the list) and every later one. On 2026-12-24: first answer about 40 ms, later ones 2.4 ms on average and
7 ms at worst. The slow-AI test checks an answer still comes back in under 3 seconds when the AI never answers. The
walk (`scripts/walk.cjs`) times Enter to the place showing in the real window and fails over 3 seconds.
