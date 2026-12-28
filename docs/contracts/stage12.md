# Stage 12 contract: the Pipelines pack, a pipeline is a skill you can see

What a pipeline is since Stage 12, what the Pipelines pack does and what it asks of the core. The code:
`packs/pipelines/main/` (the folder format, the store, running, the AI's tools, the converter), `packs/pipelines/ui/`
(the dashboard, the map, the approve card, Run on another PC, Settings → Pipelines), and in the core
`electron/core/jobs/pipelineTriggers.cjs` (the trigger service), `electron/core/account/pipelineRemote.cjs` (Run on
another PC), `electron/core/vault/pipelineFolders.cjs` (where pipelines are), `electron/core/tools/builtin/sending.cjs`.

It builds on Stage 4 (packs, `stage4.md`), Stage 10 (jobs, the governor, the run log, `stage10.md`) and Stage 11
(interview mode, the outbox, `stage11.md`). The step engine, its 47 step types, the hand editor, templates, blocks,
step skills and the three pipeline tool families are gone: a step is now a background job with instructions.

## 1. A pipeline is a folder

```
<project>/Pipelines/<Name>/
  pipeline.keapipe    the description (JSON)
  PIPELINE.md         the instructions every step works by: what it is for, what good work is, what it never does
  steps/<id>.md       each step's own instructions
  scripts/, …         whatever the AI built for it; Kea never reads these
  memory.md, research/<slug>.md   (a converted pipeline) what an older Kea had learned and researched for it
```

`<project>` is a workspace's folder, or the pipelines folder outside every workspace (Settings → Pipelines, else Kea
cloud › Pipelines, else Documents\Kea pipelines). A pipeline folder anywhere else (a code project) is listed once Kea
has been told of it (it was saved or sent there).

`pipeline.keapipe`:

```
{ "kea": "pipeline", "v": 2, "id": "p…", "name", "about",
  "triggers": [{ "id", "type", "title", "config" }],
  "steps": [{ "id", "title", "about", "engine", "model", "effort"?, "size"?, "after"?: [step ids] }],
  "tools": ["names of saved tools it uses"],
  "builder"?: { "engine", "model" },
  "web"?: { "robots": true | false, "pace": seconds },   // how it reads websites; left out: as a chat does
  "from"?: { "file", "at" },          // converted from an older pipeline file
  "madeAt" }
```

- **Every step names its engine and model** (`claude-code`, `codex`, `gemini-cli`, `antigravity`, `api`,
  `kea-account`; a model of `''` is that engine's own default). A step saved without one gets the AI chosen in Kea at
  that moment, written into the file, so a pipeline never changes AI by itself. The one exception (2026-12-28): a step
  whose AI isn't installed or signed in on this PC any more runs on the AI chosen now, and the run's step says so
  (`note`, shown with the step on the map and in `pipeline_read`). The file isn't changed and the approval holds, so
  the step is back on its own AI once that one is connected again (`stage10.md`, section 1).
- **`builder`** is the AI that builds and repairs what the pipeline needs (Settings → AI → Which AI does what →
  Building), chosen apart from the steps' AIs.
- **`triggers`** use the trigger service's types and settings unchanged (`schedule`, `folder`, `gform`, `gsheet`,
  `email-new`, `calendar`, `school`, `webhook`, `keaform`, `work-trigger`, `pipeline-failed`). No trigger: it runs
  when asked.
- `steps` run in order; `after` lists the steps a step needs (default: the one before it). Instructions must be
  specific: a pipeline's are refused under 40 characters, and so are a step's.
- **`web`** is the pipeline's own choice of how it reads websites (owner, 2026-12-28), set by the AI from what
  the person said while designing it and shown in a line on the approve card and the map's approval note.
  `robots: true`: a page a site's robots.txt asks programs not to read is not opened, and the tool says so;
  `false`: pages are read whatever robots.txt says. `pace`: seconds between two pages from one site, 0 to 60
  (0: no pause; a site's Crawl-delay raises it when robots.txt is followed). Kea's own readers keep to it for the
  step's job (`electron/core/logins/webRules.cjs`: `browser_open`, `browser_click`, `read_site`, the page route of
  `youtube_research`); the step is told it too (`run.cjs` `webRule`), for a script or a fetch of its own, which
  Kea can't hold to it. It is part of what is approved: choosing or changing it asks for approval again. A
  pipeline without `web` (every pipeline saved before it existed) reads as a chat does: no robots.txt check, no
  pause; its approval is untouched. **Not a setting, for any pipeline:** no "prove you're human" check is solved,
  no disguise, no getting around a block; a block is said plainly in the run.
- A file written by a newer Kea (`v` above 2) is shown as "made by a newer Kea" and never run or rewritten.
- Footage, sound, renders and archives in the folder are never packed for another PC, whatever their size.

## 2. Designed in chat, approved once

The AI has one family of tools (`find_tools "pipeline"`, on every engine; the pack's prompt `prompts/pipelines.md`
tells it when):

| Tool | What it does |
|---|---|
| `pipeline_save` | Writes or changes a pipeline's folder from a design: name, about, instructions, triggers, steps. |
| `pipeline_list`, `pipeline_read` | What there is, and one pipeline's description, instructions and last runs. |
| `pipeline_run`, `pipeline_stop` | Start a run now, stop one. Refused while the pipeline is not approved as it is. |
| `pipeline_switch` | Turn its triggers on or off. On is refused while it is not approved. |

Interview mode (Stage 11) does the asking: nothing is saved until the person says to build.

**Approval.** A pipeline runs, and its triggers turn on, only when the person approved it exactly as it is now:
- the approval is the hash of the description and every instructions file, kept in the profile
  (`<profile>/packs/pipelines/approved.json`), never in the pipeline's folder, so nothing that can write a file there
  (the AI, a sync, another PC) can approve one;
- only a real click approves (`pipelines:op approve` checks the core's click proof and answers `notUser` otherwise):
  on the card that appears in the chat when the AI saves one, or on the map;
- any change to the description or the instructions makes it unapproved again: its triggers go off until the person
  approves the change, then come back on by themselves. Files under `scripts/` are the pipeline's own tools and may be
  repaired by a step without a new approval.

## 3. Running

A run is the steps in order, each a core background job (`jobs.start`, Stage 10) on the engine and model the step
names, with the pack's rules, `PIPELINE.md`, the step's own instructions, what started the run and what the earlier
steps handed on (a step's last message is its result).

- Feature `pipeline:step` (usage is recorded to KeaC under it, per engine); the pack id on the job; priority `high`
  for a run the person started, `low` for one a trigger started, so the governor runs the person's own work first.
- The governor pauses a job at a limit and carries it on; a paused step shows as paused with why, and the run goes on
  when the job does. A step that fails stops the run and says what failed; `pipeline-failed` triggers of other
  pipelines hear of it.
- Sending, posting and paying follow the gate: with nobody at the chat they wait in the outbox for the person's yes.
  `send_email`, `draft_email` and `post_to_address` (`sending.cjs`) are the core's tools for what the older send
  steps did.
- Runs are kept in `<profile>/packs/pipelines/runs.json` (the last 400): which pipeline, what started it, each step's
  job, state, result, tokens and cost. The cost comes from the run log's figures for the step's job.
- With the pack off nothing is started or kept running for; every pipeline keeps its switch and its approval.

## 4. The trigger service and Run on another PC (core)

`pipelineTriggers.cjs` reads the `triggers` of each description it is told is on, and starts a pipeline through the
runner the pack registered (`setRunner({ run(ev), resumed(id), stop(id) })`). It no longer needs a window. Its state,
log, catch-up rules and the webhook and form queue are unchanged.

**Run on another PC** sends the pipeline's folder (`pipelineRemote.cjs sendRun`): every text file of the folder, at
most 8 MB, as a job of `form: 2`. The other PC writes the folder in the same place relative to Kea cloud when it has
it, else under `Documents\Kea pipelines\Sent from other PCs\<name>`, and runs it. The approval travels as the hash
the person approved on the sending PC: the run starts only if the folder that arrived has that hash. That counts for
this run only: the pipeline is not approved on the other PC, and its triggers are not turned on there.

Compatibility (KeaC `docs/protocol.md`, feature `pipelineJobs2`):
- a runner says which forms it takes (`forms: 2` when it registers; `/next?jobs=2`); KeaC hands a form-2 job only to a
  runner that takes it, and refuses a form-2 job for an older runner with `409 { oldKea: true }` and "The Kea on <PC>
  is too old to run this pipeline. Update Kea on that PC, then send it again.";
- a KeaC without `pipelineJobs2` gets no folder: Kea says the account server needs updating;
- form-1 jobs (an older Kea sending an old step-graph pipeline) still arrive: this Kea converts what it was sent
  (section 5) and runs it, so older Keas keep working against a newer runner.

## 5. The converter

Pack data move `pipelines-0001-pipeline-folders` (`packs/pipelines/main/moves/`) leaves an order
(`<profile>/packs/pipelines/convert.json`); when the pack is next on it brings every older pipeline over
(`old.cjs`, `convert.cjs`), and an older file opened by hand is converted on the spot:

- `<Name>.keaflow` becomes the folder `<Name>/`: the trigger steps become `triggers` with their settings kept; the
  other steps are grouped into AI steps in order, each with instructions written from what the old steps did and
  their settings (`oldSteps.json` holds the plain description of each of the 47 old types), on the AI each old step
  named;
- `<Name>.keamemory.md` becomes `memory.md` in the folder (the instructions point at it); `<Name>.kearesearch/` reports go into `research/` and into the
  project's vault as research notes;
- the old files move to `<profile>/backups/pipelines-<stamp>/` with their run history (`.kearuns`); nothing is
  deleted;
- a converted pipeline is **not approved**: a pipeline that was on is remembered, and its triggers come back on when
  the person approves the new form. What Kea could not carry over is listed as notes on its map.

## 6. The window

- **Pipelines** (the pack's `studio` screen, on a workspace's bar): the dashboard. Each pipeline with what starts it,
  whether it is on, its last run, runs and cost (this month, per run); the latest runs across all of them. What is
  typed under it starts an ordinary chat, where the AI designs the pipeline.
- **The map** (the editor for `pipeline.keapipe`): drawn from the description and the run log; what starts it, then
  each step with its AI, state, time and cost in the run shown; a step's instructions and result on a click. Nothing
  is edited by hand: the chat beside it changes the pipeline. The person's own controls: Approve, the switch, Run,
  Stop, Run on another PC, rename, remove.
- **Posts that wait** are in the outbox (Stage 11) with reschedule and approving a day's posts; `SocialQueue` is gone.
- `window.api.pipelinesPack.op(name, args)` → `{ ok, value }` or `{ ok: false, error, notUser? }`: `list`, `get`,
  `runs`, `run`, `stop`, `carryOn`, `setOn`, `approve`, `rename`, `remove`, `convert`, `folder`, `builder`.
  `onEvent`: `changed`, `run`, `saved` (the approve card).

## 7. What stayed, and why

- The trigger service, Run on another PC, the PCs list, the trigger log and Models on this PC: still what starts and
  carries pipelines; Settings → Pipelines keeps them.
- The core's web, mail, generate, Google and sending services: they are the AI's tools now, not step code.
- `agentTools`, `genCustom`, `localModels`, `remoteRuns` moved into the core (`src/lib`, `src/core/connect`): the
  connections, the generation services and Settings use them.
- The Work pack keeps its approval card for runs that an organization's older runner PCs still send.
