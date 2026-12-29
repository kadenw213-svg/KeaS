# Developing Kea

## Run and build

| What | Command |
|---|---|
| Install dependencies (first time) | `npm install` |
| Develop with hot reload | `npm run dev` |
| Run from source (production build) | `npm start` |
| Type-check | `npm run typecheck` |
| Build the Windows installer | `npm run dist` → `release/Kea Setup <version>.exe` |
| Build the Android app | `node scripts/mobile-apk.cjs` → `Kea.apk` |
| Build **and publish** an update (PC and phone) | `npm run release` |
| Scholar engine tests | `cd packs/school/resources/scholar/engine` then `.venv/Scripts/python -m pytest -q` |
| Phone study code on real data | `node mobile/test/run.cjs <kea-data.json> <study folder>` |
| Canvas reader, end to end (no Canvas school needed) | `node packs/school/test/canvas/run.cjs` |
| Tool calls and tokens an everyday edit takes (scripted, no AI) | `npx vite build`, then `node scripts/measure-steps.cjs --name <run>` → `%LOCALAPPDATA%\KeaBuild\stage2-measure\<run>`; `--app <another built checkout>` measures it; `--report <run> <run>` compares two |
| What depends on what (core, editors, packs), by owner | `node scripts/boundaries.cjs` (`--list core` for one rule's list) |
| Build the stored profiles the data moves are tested on | `node scripts/profile-fixtures.cjs --kea <checkout of v0.195.0>` → `%LOCALAPPDATA%\KeaBuild\fixtures` |
| Compatibility with KeaS and KeaC, current and previous releases (needs `../KeaS` and `../KeaC`) | `npm run test:compat` |
| Phone screens at phone size, for checking layouts | `cd mobile && npx vite build`, then `npx electron mobile/test/shots.cjs <out> <kea-data.json> <unpacked library>` |

## Shipping an update

1. Bump `"version"` in `package.json`.
2. Commit.
3. Run `npm run release`. It uses your `gh` login to publish the installer and the Android app to GitHub Releases.
   Installed copies find the update through **Check for updates**.

## Releasing one app on its own

Kea (PC and phone), KeaS and KeaC are released separately, and each release must keep working with the other apps'
versions still in use (`docs/protocol.md` section 0 in KeaS and KeaC is the contract).

- **Add, don't change.** A new field, route or `features` entry is fine at any time: older apps ignore it. Read new
  fields as optional, because the other side may be a release older.
- **Never drop support for the previous release in the same version.** A route or field an older app uses stays until
  a later release, after the apps that use it have updated (check the version the servers see in their logs).
- **Raise `minClients` only when a break is unavoidable**, and only to a version that's already released and has had
  time to update itself (the defaults are in `clients.mjs`: KeaC `server/lib/`, KeaS `hub/lib/`; keep the two files
  the same). Apps below it get a plain 426 telling them to update, never a half-working answer. The owner can also
  change it under Advanced without a release.
- **Raise `protocol` only for a break no older app can follow** (it's one integer for the whole contract). Ship the
  apps that understand the new protocol first, then the server that needs it.
- **Run the compatibility matrix before releasing:** `npm run test:compat` (also part of the normal test run). It
  runs the current app against the current and previous servers, and the previous app against the current server
  (the previous releases are read with `git show` from the sibling repos: Kea 0.145.0 (the oldest Kea the account server serves), KeaS 0.8.0, KeaC 0.3.0 and
  0.2.0). When you release, move the pinned "previous" commits in `test/compat/harness.mjs` forward in all three
  repos.
- **Account jobs across versions** (Kea and KeaC only): `test/compat/shared-claude.test.mjs` with its cell
  `shared-claude-cell.mjs` (the same two files in both repos) runs current Kea x current KeaC, current Kea x KeaC
  0.4.0 and 0.5.1 (no older Kea: one below the server's minimum is told to update): Teach lessons through the Kea account (offered only when `/v1/health`
  `features` has `sharedTeach`; an older Kea never asks, and with no Kea writing lessons the server says 503
  `no_worker`), the locked models, and the worker's usage report (`usageTracking`; an older worker's finish counts as
  one untracked job). Its pinned previous releases are at the top of that file: move them forward when you release.
- **Kea itself never goes stale quietly** (`electron/core/account/updateHealth.cjs`, shown by `src/lib/updateState.ts`
  `staleness`): update checks failing 3 times in a row for 2 days, or an update found or downloaded and not installed
  after 3 days, show in the title-bar pill and Settings → About with the last check time. A server's `latest.kea`
  shows "Update available" even when GitHub can't be reached, and a 426 shows "Update Kea to keep using your Kea
  account" with an Update button (title bar, the account page). The record is `update-health.json` in Kea's profile
  folder. The phone does the same in `mobile/src/update.ts` (`behind`), also comparing with the PC's version in
  `kea-data.json` (`keaVersion`).
- Kea sends `X-Kea-Client: Kea/<version>` to every server, and the phone `Kea-Phone/<version>` (Hub.java).

## Project layout

```
electron/main.cjs    the main process: the short list of what starts, in order (each module registers its own IPC handlers)
electron/core/       general plumbing: app/ (window, links, updates, background running), account/ (Kea account, Kea cloud,
                     sync), connect/ (connections, web, Google, mail), engine/ (the AIs Kea runs: the engine adapter and its engines: Claude Code,
                     Codex, Gemini CLI, Antigravity CLI; `docs/contracts/stage3.md`), tools/ (the tool registry, the permission gate, the one tool server, built-in tools, outbox), logins/ (Kea's browser and its tools, the password store and its sync, two-step codes, the access order, page reading, site rules; `docs/contracts/stage15.md`), jobs/ (triggers, notifications),
                     governor/ (usage), voice/ (a call with Claude: Claude Code's voice call in a hidden terminal, the key and the call button in every window), vault/ (workspaces, the vault: briefs, notes, attached context, site memory; sources), ipc/ (the guard, and each module's half of window.api)
electron/editors/    the editors' main side: open and save, printing, fonts, media, local speech and models
electron/preload.cjs window.api. Generated: one <module>.preload.cjs per module (core ones in electron/core/ipc, the others
                     beside their module), joined by `node scripts/preload.cjs` because a sandboxed preload can't load files.
                     Change a part, run the script, commit both (test/core/preload.test.mjs checks they match)
packs/<id>/          a pack: a part of Kea that is on or off by one switch (School, Personal, Work, Pipelines).
                     pack.json says what it adds; the loader (electron/core/packs) starts and stops it while Kea runs, and
                     the window draws its places and screens from the manifest (src/core/packs). The rules and the whole
                     API: docs/contracts/stage4.md. Its data is in <profile>/packs/<id>/
packs/school/main/   School: class-site browser (D2L, and Canvas through canvas.cjs), daily checks, Claude Code runs,
                     calendar and study data, sync to the phone and other computers (cloud.cjs, devices.cjs), study sets
                     (study.cjs). pack.cjs is where it starts
packs/school/ui/     School's screens (ScholarScreen and its parts); index.tsx is its window entry. lib/: its own rules
packs/school/resources/scholar/   real files on disk: engine/ (the academic_sync engine, Python: class database,
                     calendar extraction, textbooks), skills/ (the Claude Code skills Scholar runs), kea/
packs/work/          Work: organizations run from this computer (main/engine: the organization server and Payroll's
                     pages), the person's shifts and time clock (docs/contracts/stage13.md)
packs/pipelines/     Pipelines: the pipeline editor and runner, triggers, runs on another PC
packs/personal/      Personal: the person's own events on the Calendar, links and quick notes kept as notes, the
                     daily briefing's preferences. No screen or place of its own (docs/contracts/stage14.md)
src/App.tsx          starts the window: the shell, the dialogs, global shortcuts, drag & drop
src/core/shell/      the window (docs/contracts/stage5.md): the left side, the header, the stage; Files, Calendar and
                     Alerts as core places; going places (nav.ts). The core's places are tabs of their own: a pack adds
                     to one through its slots and never takes it over (docs/contracts/stage14.md)
src/core/chat/       the one chat: the conversation's store, keeping it (core/chats), the chat page and the chat beside
                     a file, the AI chip, background jobs' lines, the message box's link and file cards (links.ts)
src/core/vault/      the vault's screens: the bar (Ctrl+K), the Context panel, notes, about me, the "Saved to" line
src/core/voice/      voice: a call with Claude (the header's button and the call's line, its questions), and voice
                     typing (the microphone, the speech model, typing what is said) (docs/contracts/stage19.md)
src/components/      settings, connections, the Files browser
src/core/account/    the Kea account in the window: sign-in, the profile, which AI runs Kea, Kea cloud's state.
                     Kea is free (since 2026-12-24): every AI of the person's own runs with nothing to
                     pay, and Kea's included AI (the Kea account engine) only sets things up: the agent that
                     connects the person's own AI plan and other services (electron/core/engine/includedAi.cjs,
                     setup.cjs; the Kea account server holds the same rule and a one-time allowance per account).
                     Kea installs the AI programs itself (engine/install.cjs). With nothing chosen the chat's
                     first card sets an AI up (src/core/chat/AiSetup.tsx); the window moves to an AI of the
                     person's own as soon as one is ready (EnginePicker.tsx leaveIncluded); a test profile
                     that must stay on it sets "ai.keepIncluded": true in settings.json, as the harness walk does
src/core/connect/    connections: saved keys and sign-ins, MCP servers, saved APIs, services and their prices
src/core/settings/   settings: the registry, the values, the look, and one schema file per section (sections/, listed
                     in order in sections.ts)
src/lib/api.ts       window.api, typed: the list of each module's part (src/lib/api/<module>.ts)
src/editors/pdf      PDF viewer/editor (pdf.js render, pdf-lib save, OCR, passwords)
src/editors/doc      document editor (TipTap) + docx import/export, comments, citations
src/editors/sheet    spreadsheet grid, formula engine, charts, xlsx/csv io
src/editors/slides   presentation editor + pptx import/export, presenting
src/editors/code     text/code editor (CodeMirror)
src/editors/image    image viewer
src/lib/legacy.ts    names Kea's files used before 0.45, still recognized when reading them
mobile/              the Android app (Capacitor), from before the rebuild; what it reads and writes is written down
                     for the Phone stage in docs/contracts/phone-data.md
docs/contracts/      what each stage of the rebuild settled, for the code that builds on it
scripts/             release, licences, bundled assets, icon (build/logo.svg → build/icon.png and icon.ico, `npx electron scripts/make-icon.cjs`), Android build
```

## Boundaries and data moves

- **Boundaries** (`scripts/boundaries.cjs`, `test/boundary/`): core imports no pack; a pack reaches core only through
  the pack API and never another pack; core works with no packs; a pack's tests stay in its folder. Today's breaks are
  listed in `test/boundary/allow.json`. The test fails on a new one, and on a listed one that is gone (take it off with
  `node scripts/boundaries.cjs --prune`). The list may only get shorter.
- **Tools** (`electron/core/tools/`, `src/core/tools/`, contract in `docs/contracts/stage2.md`): every tool the AI
  can call is one record in the registry (`registry.cjs`), whoever the engine is. A tool that runs in the main
  process is a record with `run()` in `builtin/`; one that needs an open editor or a chat is offered from the window
  with `provide()` (`src/core/tools/host.ts`, `families.ts`). Every call goes through the gate (`gate.cjs`), which
  decides by the record's `effect`: reading and changes inside the project run; sending, posting and deleting run
  when the person's own typed message asked for them and ask in the chat otherwise; paying asks (a purchase has its
  own approval card, `logins/checkout.cjs`). Nothing else asks.
  The tool server (`server.cjs`) serves the same records over MCP. An editor's edits go through one batch tool,
  `apply_edits` (every edit that is ready, one call, one undo step, a short result: `src/editors/sheet/aiTools.ts`,
  `doc/aiBatch.ts`, `slides/aiBatch.ts`); add a kind of edit there, not a tool per edit.
- **Background jobs, the governor and the run log** (`electron/core/jobs/`, `governor/`, `runlog/`, contract in
  `docs/contracts/stage10.md`): a chat hands real work to a job (`job_start`) and keeps talking; the job is its own
  engine run in chat `job:<id>`, reports and asks in the chat that started it, takes changes of mind (`job_send`)
  and carries on after Kea restarts. The governor holds background work only (soft and hard limits per engine,
  budgets, priority); the run log records every run's steps and file changes and undoes a run or a step. All three
  join the engines through `adapter.hook`, so a new engine needs nothing for them. The window's calls:
  `src/lib/api/jobs.ts`.
- **Research, the project brain, the briefing, playbooks and the outbox** (`electron/core/brain/`, `playbooks/`,
  `tools/outbox/outbox.cjs`, contract in `docs/contracts/stage11.md`): research is a job with the role `research`
  whose findings go into a note of the project with their sources; the brain is a background pass that merges
  repeats, flags old research, keeps the brief within its size and files what the project's chats said, each pass a
  run with Undo; `briefing.get` is what is due and what ran; a playbook is the person's rules for answering people
  (draft-only at first, rate limits, a switch that stops it); what everyone can see waits in the outbox for a real
  click. A new feature that learns something writes it to the vault; one that sends for the person goes through
  the gate, never round it. The window's calls: `src/lib/api/brain.ts`.
- **Pipelines** (`packs/pipelines/`, contract in `docs/contracts/stage12.md`): a pipeline is a folder in the project
  (`pipeline.keapipe`, `PIPELINE.md`, `steps/<id>.md`, what the AI built). The AI designs it in a chat and saves it
  with `pipeline_save`; the person approves it once with a real click; each step then runs as a background job on
  the engine and model it names. There is no step engine and there are no step types: a new ability is a tool or
  instructions, never pipeline code. The trigger service and Run on another PC are the core's.
- **Kea acts on its own** (`electron/core/logins/`, `tools/outsideText.cjs`, `engine/watchdog.cjs`, contract in
  `docs/contracts/stage15.md`): one password store, synced between the person's PCs through the Kea account as
  bytes the server can't read; Kea signs in, enters two-step codes (an authenticator it keeps, or the code or link
  the site emails) and makes accounts by itself, and hands a window to the person only for a "prove you're human"
  check or a password it doesn't know yet. `read_site` reads a site by the access order (API, connection, page as
  text, a picture only for pictures), and a saved site adapter that stops fitting is rewritten and tested by
  itself. Any page the person asks for is opened and read: a page is read once it holds still, `browser_read`
  scrolls and lists links, a feed reads as its items, a hidden tab plays nothing, a site's refusal is said with its
  status, and `youtube_research` (`tools/builtin/youtube.cjs`) uses YouTube's API or its pages; Kea sets each
  person up with their own YouTube API key (`connect/youtubeKey.cjs`, `connect/googleCloudKey.cjs`). A pipeline
  says how it reads websites (robots.txt or not, its pace: `logins/webRules.cjs`). No captcha is
  solved and no block is got around. Every tool call has a time limit and a read one retry; the watchdog nudges, restarts and only then ends a
  run that goes quiet. Two rules live in the gate, not in prompts: a step that read outside text (a page, an email,
  a comment) gets no password store, no codes and no email sent by itself; a big delete asks once. Paying happens
  only after the person approved that one purchase in Kea (`logins/checkout.cjs`, `src/core/pay/`; stage 15,
  section 10): `browser_checkout` shows the approval card, and only the person's own press on Approve there lets
  Kea's code fill in a saved card and press the pay button. A new tool that reads outside text or touches a secret says so in its record (`outside`,
  `secret`).
- **Tools the AI builds, connection limits, gap reports** (`electron/core/tools/saved/`, `connect/caps.cjs`,
  `tools/gaps.cjs`, contract in `docs/contracts/stage7.md`): with no tool for a request, the AI writes one
  (`save_tool`): a folder in the vault's `_tools` with a manifest, code and a test. Kea runs the test in a hidden
  sandboxed page (`saved/sandbox.cjs`) whose only way out is the bridge in the main process (`saved/bridge.cjs`:
  declared hosts only, the tool's own folder only, connections signed in main so the code never sees a secret);
  once it passes, every chat on every engine has the tool through the registry. Each connection has what it may do
  (read, change, public) and a spending cap the person sets once; the gate refuses a call past either. A request
  that ends in "couldn't" is kept as a gap, and shared with Kea's developer for the owner's account or when the
  person switched that on. The window's calls: `src/lib/api/savedTools.ts`.
- **The AI works inside every tab** (`electron/core/logins/frontPage.cjs`, contract in `docs/contracts/stage17.md`):
  every web page Kea shows is a tab of the Kea browser, the person's own class-site and library windows included
  (`frontPage.track`). A chat is told which page is in front (its tab and address, never the page's words) and the
  official way to work with that site when Kea has one, and reads and works in it with the same `browser_*`
  tools. In the person's own window a click that hands in, sends or deletes asks them first; a background job or
  a pipeline's step never reaches it.
- **Signed-in sites and Google, with no disguise** (contract and design in `docs/contracts/realbrowser.md`): Kea's
  browsers keep Electron's own user agent and never hide automation (`test/security/noDisguise.test.mjs`). Google
  Forms and Sheets are worked through Google's APIs on the `drive.file` consent (`electron/core/connect/googleForms.cjs`,
  `tools/builtin/google.cjs`); a file the person hasn't chosen is asked for in the chat, then in Google's picker.
  On the person's Claude plan, an Advanced switch lets a chat use their own Chrome through the Claude in Chrome
  extension, every call judged by the gate (`electron/core/connect/claudeChrome.cjs`). A Chrome or Edge window that
  Kea owns is designed there and not built.
- **"Take me to …"** (`electron/core/goto/`, `src/core/goto/go.ts`, contract in `docs/contracts/stage18.md`): what the
  person said is matched against a list of everything Kea can open (places, files, chats, dated items, notes, saved
  links and sites, workspaces, Settings pages) with no AI, in a few milliseconds. Only when more than one thing fits
  is the AI asked one small question (the candidates' names, nothing else; recorded under the feature `take-me-to`).
  It is used by the bar, by a chat message that only asks to go somewhere, and by the AI's tool `go_to`
  (`goto/tool.cjs`, in chats and voice calls: the person describes where they want to be, never an address; a
  website opens in a tab of Kea's browser they can see). A new kind of thing to go to is a new source in
  `goto/index.cjs`; a pack offers its sites with `goto.places`.
- **Voice** (`electron/core/voice/`, `src/core/voice/`, contract in `docs/contracts/stage19.md`): the microphone
  button (in the header and in every window Kea opens, or Ctrl+Alt+V) calls Claude. The call is Claude Code's own
  `/voice call` in a hidden terminal (`call.cjs`, node-pty; the screen is read by `callScreen.cjs`), started with a
  chat turn's command line (`planArgs(..., true)`: Kea's tool server, the project's instructions, connectors, their
  Chrome), so it has every tool a chat has. A call makes no chat: none opens and none is saved. Kea's gate
  decides for Kea's tools; a question Claude Code draws on its screen shows as Allow / Don't beside the call. Voice
  typing (a document's menu) is separate: Whisper on this PC, typed at the cursor. Tests run calls on a stand-in
  (`test/voice/fakeCall.cjs`, `KEA_CALL_CLAUDE`): no microphone, no AI.
- **The terms** people agree to are the Kea account server's (`server/terms/terms.json` in KeaC, numbered there
  each time the file changes; Kea shows only what changed and the person agrees once). `site/terms/index.html` is the
  same text for the web: change both together (`test/repo/terms.test.mjs` compares them when KeaC is beside this
  repo). `node scripts/walk.cjs --account-server <KeaC folder>` shows the "terms have changed" screen on a scratch
  account server.
- **The vault** (`electron/core/vault/`, contract in `docs/contracts/stage6.md`): one memory as plain markdown. A
  workspace is a project; its `.kea-vault\` holds a brief that is always loaded, notes with sources and links, a
  generated index and the attached list (`vault.cjs`, `attached.cjs`). Above the projects: `_me\about-me.md`, and a
  note a site and an app (`_sites`, `_apps`). Filing with undo is `filing.cjs`; the AI's tools are the `vault` family
  (`tools.cjs`); the window calls `window.api.vault(op, args)`. Every file is written only when it changed. The notes
  stores of older Keas are copied in by `fold.cjs`, which is safe to run again; once folded they are retired
  (`fold.retire`: a copy in the profile's `backups\`, then removed). One-line notes from tools are `lines.cjs`. Their data is outside the profile, so this is not a numbered data move.
- **Guidelines for Claude Code and Codex runs** (`electron/core/engine/sessionRules.cjs`, one builder for every such
  run; tests in `test/sessions/rules.test.mjs`, and `rulesReal.test.mjs` against the real Claude Code with a stand-in
  API). A project keeps two more files beside its brief: `progress.md` (where things stand, replaced whole, at most
  2,000 characters) and `check.md` (how its work is checked: a test or build command from a list of tools, with plain
  arguments, or `file: <path>`; `vault/projectCheck.cjs`). The AI writes both with `vault_write`. Every engine's chat
  gets them with the brief (`vault/tools.cjs` `promptText`), and a job in its first message. A run on Claude Code or
  Codex that works in a folder also gets the project's lines after Kea's own instructions (an adapter hook). Claude
  Code gets the rest as one `--settings` for the run (it reads only one: `mergeSettings`): permission rules that
  refuse secrets files and Kea's own store, and, when the project has a check, a Stop hook that posts to a listener
  in Kea on this PC. Kea runs the check only if the session changed something, sends it back with what failed twice
  at most, and never holds a session on a check that doesn't finish. A session started through `cli.cjs` (`claudeArgs`
  and `codexArgs` with `folder`) gets the whole preamble; Codex takes it as `-c developer_instructions=…`. Off with
  Settings → AI & tools → Advanced, "Project guidelines for Claude Code and Codex" (`assistant.sessionRules`).
- **Link cards and listed documents.** A link or a file in the chat's message box is a card
  (`src/core/chat/links.ts`, `LinkCards.tsx`); what it is and its text come from `electron/core/vault/linkCards.cjs`
  (`window.api.links(op, args)`): a public page fetched without the person's cookies, a Google Drive, Microsoft 365
  or Dropbox document through the person's connection, a file on this PC through `tools/builtin/docText.cjs`. A
  service that isn't connected is never asked: the card says "Connect … to let Kea read this" and its button runs
  the connect flow Kea already has (`lib/cloudFiles.ts connectProvider`). On send, `lib/assistant.ts` puts each
  card's text in the message (`AskOpts.refs`) and marks the step as having read outside text. A workspace's
  **listed documents** (Files → ⋯ → Add to workspace, `src/core/vault/listed.ts`) are the vault's attached list
  under another name: a reference, never a copy or a move; a click on one makes a card. A development copy reads
  stand-ins from `KEA_LINKS_STANDIN=<json file>` (the walk does), so nothing is fetched.
- **Data moves** (`electron/core/dataMoves.cjs`, one file per move in `electron/core/dataMoves/`): how a profile from an
  older Kea is brought up to date. They run once each, in order, when Kea starts, before the settings are read. What
  ran is in the profile's `migrations.json`; a copy of what each move touches is saved first in the profile's
  `backups/<date>/<number-name>/`. A move that fails is undone from that copy and tried again at the next start.
  A pack has its own, in `packs/<id>/main/moves/`, numbered within the pack: they run after the core's, are recorded
  with the pack's id, and may touch only the pack's folder in the profile (`docs/contracts/stage9.md`).
- **School on the core** (`docs/contracts/stage9.md`): the class sync reads each class site through a saved adapter
  (D2L, Canvas, any other site) over the core's access order (`electron/core/logins/ladder.cjs`), and only what
  changed is read again. Each class is a project in the School workspace with its work, rubrics, readings and pages
  as linked notes. Linking a class site is a Connect, and its password is in the password vault. School's own AI
  calls run on every engine; on Codex, Gemini CLI and Antigravity CLI each call is one adapter run
  (`electron/core/engine/engineChat.cjs`). The Python scan engine still writes the class database the calendar
  reads; `node scripts/school-sync-compare.cjs --profile <copy>` is the side-by-side check that decides when it
  can go. School's tests are in `packs/school/test/`.
  Add a move as the next number; never renumber or change one that has shipped.
- **Stored profiles** (`test/profileFixture.mjs`): profiles made by a released Kea with stand-in data, kept outside the
  repo in `KEA_FIXTURES_DIR` (`npm test` sets it to `%LOCALAPPDATA%\KeaBuild\fixtures` when that folder is there).
  Every data move is tested on them. Without them those tests are skipped, which stops a release
  (`KEA_TEST_STRICT=1`); build them with `scripts/profile-fixtures.cjs`.

## Built-in sign-in clients (Google, Microsoft)

"Sign in with Google / Microsoft" and Google Drive (Docs, Sheets, Slides) use Kea's own OAuth clients. Their ids are
never in this repo. The build reads them from a file on the owner's PC, outside the repo:

`%LOCALAPPDATA%\KeaBuild\oauth-clients.json` (or the path in `KEA_OAUTH_CLIENTS`)

```json
{ "google": { "desktopClientId": "…", "desktopClientSecret": "…", "androidClientId": "…" }, "microsoft": { "clientId": "…" } }
```

- `npm run build`, `npm start`, `npm run dist` and `npm run release` run `scripts/oauth-clients.cjs` first. It writes
  `electron/buildConfig.json` (git-ignored, packaged with the app) with the desktop Google client and Microsoft's.
- The phone app's build (`mobile/vite.config.mjs`, so also `scripts/mobile-apk.cjs`) gets `VITE_KEA_GOOGLE_CLIENT_ID`
  (the Android client) and `VITE_KEA_MICROSOFT_CLIENT_ID` from the same file. Ones already in the environment win.
- At run time Kea on the computer uses, first found: `hub.googleClientId` / `hub.googleClientSecret` /
  `hub.microsoftClientId` in settings.json, then `KEA_GOOGLE_CLIENT_ID` / `KEA_GOOGLE_CLIENT_SECRET` /
  `KEA_MICROSOFT_CLIENT_ID`, then `electron/buildConfig.json`.
- Without the file the build still works and prints a warning: that build has no sign-in (Kea says so plainly) and
  Google files open in the browser.
- A Google "Desktop app" client secret isn't confidential for installed apps (Google says so), but it still never goes
  in this public repo.
- Until Google reviews Kea for the Drive scope, only the test users listed on the OAuth consent screen can connect
  Drive; everyone else is told plainly and offered "Open in browser instead".
