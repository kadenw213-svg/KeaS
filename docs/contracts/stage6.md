# Stage 6 contract: the vault

What agent A (main process: the vault engine, its tools, folding the old notes in) hands to agent B (window: the
add-anything bar, the Context panel, the notes page and note editor, the about-me page, the "Saved to … · Undo"
line). Plan: Kea Suite `plans/kea/rethink/build-plan.md`, sections 1.1, 1.2 and Stage 6; `ui.md`; `core.md`.

If the code and this file disagree, the code on `stage6-a` is right and this file gets fixed in the same commit.

## 1. Where things are

| Part | File | Owner |
|---|---|---|
| Where the vault's files are (every path, in one place) | `electron/core/vault/layout.cjs` | A |
| Note lines with an id (`- text <!-- {"id":…} -->`), used by about-me, the brief and folded notes | `electron/core/vault/facts.cjs` | A |
| The vault: projects, brief, notes, index, links, search, about-me, site and app memory | `electron/core/vault/vault.cjs` | A |
| Attached context | `electron/core/vault/attached.cjs` | A |
| Filing, with undo | `electron/core/vault/filing.cjs` | A |
| Folding the older notes stores in | `electron/core/vault/fold.cjs` | A |
| The vault on this PC: its root, the IPC, the events, the tools family | `electron/core/vault/index.cjs`, `tools.cjs` | A |
| The window's half of the IPC | `electron/core/ipc/vault.preload.cjs`, `src/lib/api/vault.ts` | A |
| Handing over the notes the window kept in its own storage | `src/core/vault/handOver.ts` | A |
| The picker, Context panel, notes page, note editor, about-me page, filing line | `src/core/vault/*` | B |

Nothing in `vault.cjs`, `attached.cjs`, `filing.cjs`, `fold.cjs`, `facts.cjs` or `layout.cjs` loads Electron: each is
handed its folders, so the tests run them as they are.

## 2. On disk

The vault root is where workspaces already are (`spaces.homeHere()`): Kea cloud › Spaces when Kea cloud is on, else
`Documents\Kea spaces`; `KEA_SPACES_HOME` in tests. A workspace is a project, in place. Nothing of the person's moves.

```
<vault root>\
  _me\about-me.md                 what Kea knows about the person (note lines under subject headings)
  _sites\<host>.md                site memory: one note a site (instagram.com.md)
  _apps\<app>.md                  app memory: one note an app on the PC (roblox-studio.md)
  _home\.kea-vault\…              the Home project: chats and files that are in no workspace
  <project>\                      a workspace: the person's own files, anywhere in it
    .kea-vault\
      brief.md                    short, always loaded
      progress.md                 where things stand: one short note, replaced whole (vault_write, note "progress")
      check.md                    how the project's work is checked before it is called done (note "check"; projectCheck.cjs)
      index.md                    generated: every note in one line (rewritten only when it changes)
      notes\<note>.md             a note; one folder deep at most (notes\sessions\…, notes\pipelines\…, notes\cards\…, notes\files\…)
      sources\attached\<id>.md    the text of an attached item that isn't a file on this PC (a page, an email)
      attached.json               the attached list
      folded.json                 which older notes were folded in (so a note deleted here never comes back)
```

- **Why `.kea-vault` and not the project's top level (the plan's 1.2 shows `brief.md`, `notes\` there):** a workspace is
  the person's own folder, so `index.md`, `notes\` or `sources\` may already be theirs; and a folder shared with other
  people leaves out every path with a `.kea-` part, which keeps notes personal (the standing rule for
  `.kea-memory.md`). It is one constant (`layout.VAULT`); the paths the window shows (`notes/january-plan.md`,
  `_me/about-me.md`) are the same either way. **For the owner to confirm.**
- A project outside the vault root (any folder with a `.kea-project.json`: today's context folders) has the same
  `.kea-vault` in it, made the first time something is written.
- Every file is written only when its text changed, beside the file and swapped in (`.kea-tmp`, which sync skips).
  Nothing in a synced file changes just because time passed (when an attached item was last checked is kept in the
  profile).
- This PC only, in the profile: `core\vault\filing.json` (the last 200 filings, for Undo), `core\vault\state.json`
  (when attached items were last checked, what the fold last saw, which chat is in which project).

### A note (`notes\<id>.md`)
```
---
title: What worked in the fall
kind: note                         note | session | pipeline | card | file | playbook   (file: about one file, `about` names it; playbook: stage11.md)
by: kea                            kea | you
created: 2026-12-01
updated: 2026-12-18
stale: 2027-01-20 The posting times are from before the November change.     (optional: recheck day, then why)
about: Fall launch recap.docx      (optional)
sources:
  - {"title":"Instagram insights","url":"https://…","date":"2026-11-30"}
---
Body in markdown. A link to another note is [[january-plan]] or [[January plan]].
```
- `id`: the file's path under `notes\` without `.md`, lower case, `a-z 0-9 -`, one `/` at most (`sessions/2f6c…`).
- A `.md` file put there by hand with no front matter is a note too (its title: its first heading, else its name).
- A source: `{ title, url?, path?, date?, note? }`.

### Note lines
About-me, the brief and the notes folded from older Keas hold lines Kea can change one at a time:
`- Lessons run Monday to Thursday. <!-- {"id":"n1x9k2","at":"2026-12-11","until":"2027-01-03","src":"chat about …"} -->`
under `## Subject` headings. A line typed by hand with no comment gets its id from its words.

### Site and app memory (`_sites\<host>.md`, `_apps\<app>.md`)
A note whose front matter also has: `site` (the host) or `app` (its name), `urls` (pages Kea can take the person to:
`{"title","url"}`), `connect` (app: how Kea connected, one line), `path` (app: the program), `projects` (which projects
use it). The body is the note Kea writes as it works, under `## Where things are`, `## What worked`, `## Watch for`.
Passwords never go in it (the same filter as every note: section 6).

### An attached item (`attached.json` → `{ v: 1, items: [...] }`)
```
{ id          "a" + 8 characters, made by the vault
  kind        "file" | "folder" | "cloud" | "url" | "email" | "class-item" | "chat" | "note" | "pipeline" | any [a-z-]+ a pack adds
  title       what the list shows
  ref         where it really is (below)
  where       the grey words after the title ("Google Drive", "rei.com", "Gmail · Dana Whitfield · Jan 8")
  linked      true: it follows its source (a file, a cloud file, a page); false: a copy taken once (an email, a chat)
  addedAt     ISO time
  stamp       the source's cheap fingerprint when last read ("<mtime>:<size>", an ETag, a provider's version)
  changedAt   when the vault last saw it change
  text        true when sources\attached\<id>.md holds its text
  gone?       true: the source wasn't there at the last check (the row stays, so nothing vanishes by itself) }
```
`ref` by kind:
| kind | ref |
|---|---|
| `file`, `folder` | `{ path }`: inside the project, relative with `/`; elsewhere, the full path |
| `cloud` | `{ provider: "google" \| "microsoft" \| "dropbox", id, url?, mime?, account? }` |
| `url` | `{ url }` |
| `email` | `{ provider, id, thread?, from?, date? }` |
| `class-item` | `{ pack: "school", id, course? }` (a pack's kind: `{ pack, id, … }`) |
| `chat` | `{ chat }` |
| `note` | `{ project, note }` |
| `pipeline` | `{ path }` |
The same thing attached twice is one item (same kind and ref).

## 3. `window.api.vault(op, args)` (IPC `vault:op`)

Answers `{ ok: true, value } | { ok: false, error }`. `src/lib/api/vault.ts` has the types and `vault.<op>()` helpers
that throw the error. `project` is always: `''` (Home), a workspace's name, or the full path of a folder with a
`.kea-project.json`. Left out, it is the chat's project (`chat`), else the picked workspace, else Home.

| op | args → value |
|---|---|
| `projects` | → `[{ id, name, dir, builtin?, notes, attached }]` (Home first) |
| `context` | `{ project?, chat? }` → `{ project, brief: { text, updated }, attached: Item[] (with `checkedAt`), notes: NoteMeta[] (newest first; the topic notes and the notes about files), noteCount (every kind), sites: MemoryMeta[] (the sites and apps this project uses), capture (false: automatic notes were switched off for this folder in an older Kea) }`: the Context panel in one call. Linked items due a check are checked first (section 5). |
| `prompt` | `{ project?, chat? }` → `{ text }`: what goes in the chat's instructions: the brief, the attached titles, the note titles (at most 4,000 characters) |
| `brief:read` / `brief:write` | `{ project }` → `{ text, updated }` / `{ project, text }` → same |
| `notes:list` | `{ project, kind? }` → `NoteMeta[]`: `{ id, title, kind, by, updated, sources (how many), stale?, about?, path }` |
| `notes:read` | `{ project, note }` → `Note`: NoteMeta + `{ body, created, sourceList, links: [{ id, title, missing? }], backlinks: [{ id, title }] }` |
| `notes:write` | `{ project, note?, title?, body, sources?, kind?, by?, stale?, about? }` → NoteMeta (`note` left out: a new note named from `title`) |
| `notes:append` | `{ project, note, text, source? }` → NoteMeta |
| `notes:rename` | `{ project, note, title }` → NoteMeta (the file is renamed and links to it in other notes follow) |
| `notes:remove` | `{ project, note }` → `true` |
| `search` | `{ project?, query, whole?, limit? }` → `[{ project, kind: "note" \| "brief" \| "attached" \| "site" \| "app" \| "me", id, title, snippet, score }]` (`whole`: every project, the sites, the apps and about-me; default: the project, with what its notes link to) |
| `attach` | `{ project, kind, ref, title?, where?, linked?, text?, stamp? }` → Item (`text`: what the AI reads for an item that isn't a file here) |
| `detach` | `{ project, id }` → `true` |
| `attached` | `{ project }` → Item[] |
| `attached:read` | `{ project, id }` → `{ item, text }` (a file: its path in `item.path`, no text) |
| `refresh` | `{ project, id?, force? }` → `{ checked, changed: [id] }` |
| `file` | `{ project?, chat?, text, note?, title?, source? }` → Filing (section 4) |
| `filings` | `{ chat? }` → Filing[] (newest first) |
| `undo` | `{ id }` → Filing with `undone: true` |
| `me:read` / `me:write` | → `{ text, path: "_me/about-me.md", lines: [{ id, subject, text, at? }] }` / `{ text }` → same |
| `me:set` | `{ id?, subject?, text }` → same (`id` left out: a new line under `subject`; `text` empty: the line is deleted) |
| `memory:list` | `{ kind: "site" \| "app", project? }` → `MemoryMeta[]`: `{ kind, key, title, updated, urls (how many), projects }` |
| `memory:read` | `{ kind, key }` → `{ kind, key, title, body, urls, connect?, path?, projects, updated, file }` (`key`: a host or an address for a site, a name for an app; none yet: an empty one) |
| `memory:write` | `{ kind, key, body?, urls?, connect?, path?, title? }` → same (what is given replaces; the rest stays) |
| `memory:remove` | `{ kind, key }` → `true` |
| `chat:project` | `{ chat, project }` → `true`: this chat is in that project (the tools then act there). The chat list of Stage 5 sets it; until then a chat is in the picked workspace. |
| `fold` | `{ dirs?, local?, force? }` → `{ projects, notes, lines, skipped }` (section 7; `local`: the window's own stored notes) |

### Events (`vault:event`, `window.api.onVault(cb)`)
| `type` | Fields | When |
|---|---|---|
| `changed` | `project`, `what`: `"brief" \| "notes" \| "attached" \| "me" \| "memory"`, `id?` | Anything in the vault changed, whoever changed it (the window, a tool, a refresh) |
| `filed` | `chat`, `filing` | Something was filed during a chat: draw "Saved to notes/january-plan.md · Undo" under that reply |

## 4. Filing

`file` puts `text` where it belongs and remembers how to take it back.
- `note` given: that note (made when it isn't there). Else the note titled `title`; else the note that already talks about most of what the text says (at least
  three of its words and 40% of them); no such note:
  a new note named from `title`, else from the text's first words. `note: "about-me"`: `_me/about-me.md`
  (`title`: the subject heading). `note: "brief"`: the brief.
- The text is added at the end of the note with its source and the day: `… (Instagram insights, 2026-12-18)`.
- The same text already in the note: nothing is written and the answer says so (`same: true`).
- Passwords, codes, keys and card numbers are refused (section 6).

```
Filing: { id, at, project, note, title, path ("notes/january-plan.md", "_me/about-me.md"), created (a new note),
          chat?, text, line ("Saved to notes/january-plan.md"), same?, undone? }
```
`undo`: a note made by the filing and not changed since is deleted; otherwise only what was added is taken out, and
if the person has since changed those very lines, it says so and changes nothing.

## 5. Attached items and their sources

- `context` and the tool `vault_attached` check linked items that are due: a file or note on every call (one `stat`);
  a page at most once an hour (`HEAD`, falling back to `GET` with `If-None-Match`); a cloud file at most every 10
  minutes. `refresh` with `force` checks now. When the fingerprint changed, `changedAt` and `stamp` are written, the
  kept text is read again, and `changed` goes out; when it didn't, nothing is written.
- Who knows how to check a kind: `require('electron/core/vault/attached.cjs').probes.set(kind, async (item, ctx) =>
  ({ stamp, text?, title?, where? } | { gone: true } | null))`. Built in: `file`, `folder`, `note`, `pipeline`, `url`.
  `cloud` (Google, Microsoft, Dropbox), `email` and a pack's kinds are registered by their connector or pack
  (Stage 7, Stage 9); until one is, the item keeps what it was attached with.
- B's bar creates the record with `attach`. For a page, an email or a cloud file it passes the `text` it has (or
  none: the first `refresh` reads a page's text itself).

## 6. The tools (family `vault`, source `core`, host `main`)

Offered to an ordinary chat and to a project's scope; never to a chat limited to its own tools or an outside app.
Every one takes `project?` (default: the chat's project). Results are short: what changed and where.

| Tool | Effect | Pinned | What |
|---|---|---|---|
| `vault_search` | read | yes | `{ query, whole? }`: the best notes, attached items and site notes, each with a few lines. Empty `query`: the brief and the list of notes and attached items. |
| `vault_save` | write-local | yes | `{ text, note?, title?, source? }`: filing (section 4). Answers `Saved to notes/…` with the undo id. Undo: `vault_undo`. |
| `vault_brief` | read | | The brief, the attached titles, the note titles. |
| `vault_read` | read | | `{ note }`: a note whole (`attached:<id>`: an attached item's text; `brief`; `about-me`). |
| `vault_write` | write-local | | `{ note?, title?, body, sources? }`: make or replace a note (`note: "brief"`: the brief). |
| `vault_attach` | write-local | | `{ kind?, path?, url?, ref?, title? }`: attach a file, a page or anything else to the project. |
| `vault_detach` | write-local | | `{ id }` |
| `vault_attached` | read | | The attached list, with how to read each. |
| `site_memory_get` | read | | `{ site? \| app? }`: the note for a site or an app (none named: the list). |
| `site_memory_update` | write-local | | `{ site? \| app?, note?, section?, url?, title?, connect?, path?, body? }`: add a line under a section, a page, how Kea connected; `body` replaces the note. |
| `vault_undo` | write-local | | `{ id? }`: take back a filing (none named: this chat's last). |

What notes never keep (`facts.privateReason`): passwords, sign-in codes, API keys and tokens, card and bank numbers.

## 7. Folding the older notes in

`fold` copies what older Keas kept into the vault. It runs a few seconds after Kea starts, when the window hands over
its stored notes, and the first time a project outside the root is used. It is safe to run any number of times: what
was folded is listed in the project's `folded.json` (by note id and by file), so a second run writes nothing, and a
note the person deleted in the vault doesn't come back.

| Older store | Becomes |
|---|---|
| A folder's `.kea-memory.md`: the folder's notes | `notes\<category>.md` (people-and-availability, decisions, design, preferences, facts), one line each, ids and dates kept; replaced notes under `## Earlier versions` |
| …its pinned notes | lines in `brief.md` under `## Always` |
| …its notes about one file (`doc`) | `notes\files\<file>.md`, `kind: file`, `about: <path in the folder>` |
| …"automatic notes off" for the folder | `capture: false` in `folded.json` (`context` gives it as `capture`) |
| A folder's knowledge cards (`.kea-context\<id>.md`) | `notes\cards\<id>.md`, `kind: card`, the card's text whole |
| A single file's knowledge cards (profile `context-cards\<key>\cards\`) | Home: `notes\cards\<key 8>-<id>.md` |
| A workspace's session notes (`.kea\log\<session>.md`) | `notes\sessions\<session>.md`, `kind: session`, the note whole |
| A pipeline's memory (`<name>.keamemory.md`, anywhere in the project) | `notes\pipelines\<name>.md`, `kind: pipeline`, the memory whole |
| The person's own notes (window storage `kea.personalNotes`) | `_me\about-me.md`, one line each under its category |
| Notes about files outside any folder (window storage `kea.docFacts`) | Home: `notes\files\<file>.md`, `about: <the file's key>` |

- **The older stores are retired once folded** (since Stage 5's last part: nothing reads or writes them any more).
  `fold.retire(project, { profile })` copies `.kea-memory.md` and `.kea-context\` into the profile's
  `backups\<date>\vault-fold\…` and deletes them. It runs after the fold: for every project a little after Kea
  starts, and for a folder outside the workspaces the first time it is used as a project.
- **One-line notes** (`lines.cjs`; ops `lines:add`, `lines:read`, `lines:forget`, each with `dir` or `project`): what
  the project builder, the pipelines step "Update the folder's notes" and the weekly social numbers write. A line
  goes into its category's note (people-and-availability, decisions, design, preferences, facts), a pinned one under
  "Always" in the brief; one that says the same again is dropped, one that replaces another moves the older one
  under "Earlier versions". `lines.at(dir)` is the nearest project at or above a folder, else Home.
- Not folded now: School's scrape data (Stage 9), the cards' map caches (rebuilt from the material, never content).

## 8. What B builds, and what is left to delete

B (window):
- `src/core/vault/`: the add-anything bar (`attach`), the Context panel (`context`, `detach`), the notes page and
  note editor (`notes:*`, `memory:*`, `search`), the about-me page (`me:*`), the filing line (`filed`, `undo`).
- The chat's instructions take `prompt` instead of `notesForTurn`/the cards directory; the `<kea-notes>` tail and
  `guidelines/memory.md`, `notes.md` go (the AI files with `vault_save`).
- `chat:project` when a chat is opened in a project.
- Cloud, email and class-item probes come with their connectors (Stage 7, Stage 9): until then B passes `text` when it
  attaches one.

Gone since (Stage 5): `src/lib/contextNotes.ts`, `notesCore.ts`, `projectMemory.ts`, `projectBrief.ts`,
`docNotes.ts`, `contextCards*.ts`, `DocNotesDialog`, `NotesList`, `FolderNotes`, `ContextFolder`,
`guidelines/memory.md`, `notes.md`, `electron/core/vault/contextCards.cjs` with its preload and the `cards:*`
channels, `electron/sessions/spaceLog.cjs`. Still there: `src/core/vault/handOver.ts` (the one-time move of what
older Keas kept in the window's storage) and `packs/pipelines/lib/memory.ts` (Stage 12).
`spaces.cjs` and `spaces:op` stay until Stage 5's project list.
