# Stage 19 contract: voice

Two things on one microphone button:

- **A call with Claude.** The person presses the button (or Ctrl+Alt+V) in any Kea window and talks; Claude talks back
  and works in Kea with what a chat has: the project's context, Kea's tools, Kea's browser, the person's connections.
  A call is its own thing, not a chat: none opens, none is saved, and nothing that is said is shown. It is Claude
  Code's own voice call, so it runs on the person's
  Claude plan and sounds like Claude.
- **Voice typing.** From a document's menu: Kea types what is said where the cursor is, with a speech model on this
  PC. It works on any AI.

If the code and this file disagree, the code is right and this file gets fixed in the same commit.

## 1. Where things are

| Part | File |
|---|---|
| The call: Claude Code in a hidden terminal, its state, its questions, hanging up | `electron/core/voice/call.cjs` |
| Reading that terminal's screen (no Electron, no terminal) | `electron/core/voice/callScreen.cjs` |
| Starting a call with a chat's command line, the key in every window, the button in the windows Kea opens, `window.api.voice` | `electron/core/voice/index.cjs`, `electron/core/ipc/voice.preload.cjs`, types in `src/lib/api/voice.ts` |
| The call's command line (the chat's, opened with `/voice call`) | `planArgs(..., call = true)` in `electron/core/engine/claudeCodeEngine.cjs` |
| The key (Ctrl+Alt+V), with no Electron | `electron/core/voice/hotkey.cjs` |
| The button in the other windows: its page, words and place | `electron/core/voice/chip.cjs`, `chipPreload.cjs` |
| The call in Kea's window: starting it, its questions, its end | `src/core/voice/call.ts` |
| What the call is about (Kea's instructions, as a chat's message gets them) | `callSpec`, `noteCall` in `src/lib/assistant.ts` |
| The header's button and the call's line, the one card; Settings' extras | `src/core/voice/VoiceButton.tsx`, `VoiceSettings.tsx` |
| Voice typing: on and off, the microphone and the speech model, typing at the cursor, the rules about words | `src/core/voice/index.ts`, `engine.ts` (the worker is `src/lib/speechWorker.ts`; models are `electron/editors/speech.cjs`), `typing.ts`, `text.ts` |
| What voice is doing now | `src/core/voice/store.ts` |
| Settings | `src/core/settings/sections/voice.ts` |
| Tests | `test/voice/call.test.mjs` (with the stand-in `fakeCall.cjs`), `keys.test.mjs`, `text.test.mjs`; the walk |

## 2. The call is Claude Code's

`call.cjs` runs `claude "/voice call" <options>` in a terminal nobody sees (node-pty, ConPTY). Claude Code opens the
microphone and the speaker, hears, thinks and speaks; Kea adds nothing to the sound. The slash command comes before
every option.

**Reading it.** Claude Code redraws only the characters that change ("spea" over "thin" makes "speaking"), so the
output is drawn on a terminal in memory (`@xterm/headless`, 400 × 50) and the *lines* are read (`callScreen.read`):

| On the screen | Means |
|---|---|
| `Call · connecting… · ctrl+x m to mute · ctrl+x h to hang up` | `connecting` |
| `Call · listening · …`, `thinking`, `speaking` | that state; `to unmute` in the hint: the microphone is muted |
| `User (voice): …`, `Claude (voice): …` | what was said (one line of it) |
| `⎿ Started a call with Claude.`, `⎿ Ended the call.`, `⎿ <anything else>` | what a command answered; the last one explains a call that didn't start |
| A line with the `❯` arrow and more lines starting in the same column | a question with answers to pick from |

The state Kea keeps: `{ status: 'connecting' | 'listening' | 'thinking' | 'speaking' | 'ended', muted, prompt }`
(`'off'` in `index.cjs` and the window when there is no call).

**Keys Kea presses.** "Trust this folder?" is answered yes by Kea (the arrow starts on "No, exit": arrow down, then
Enter). Mute is `/voice mute` / `/voice unmute` typed and entered; what the screen then says is what Kea shows. Hang
up is `/voice hangup`, then ctrl+x h if the call's line is still there after 3 s, then the terminal is closed. The
terminal is always closed at the end, and with it Claude Code and anything it started. `close()` in `call.cjs` keeps
node-pty from starting its helper program first: an installed Kea can't run as plain Node (`scripts/fuses.cjs`), so
that helper would be a second Kea.

**In the installer** (`package.json`, `build`): node-pty ships its own ready-made Windows files, so only `lib/` and
`prebuilds/win32-x64` go in (about 1.6 MB, unpacked beside app.asar, and loaded from there: `loadPty` in
`index.cjs`). `npmRebuild` is off: with it on, electron-builder tries to compile node-pty from source, which needs
Visual Studio and fails the build without it. No other dependency is compiled.

**One call at a time.** A second start is refused. The call ends when Kea quits (`before-quit`).

**When it can't start** (one plain line, as a toast): Claude Code isn't installed; it isn't signed in; it is signed in
with an API key and not a plan; it is older than 2.1.358 (the version is checked before starting, and "Unknown
command" is read as too old); the microphone couldn't be used (Claude Code's own words are passed on); it didn't
start in 90 s; it ended unexpectedly. `notReady` and `explain` in `call.cjs`.

## 3. What the call has: a chat's turn

`index.cjs start(spec)` builds the call the way the engine builds a chat's turn, with the same builders:

- **Kea's tools:** `tools/server.cjs openRun({ scope: { tab, call: true }, chat })` and `--mcp-config`. `tab` is the
  file or chat in front when the call started (its editor tools are the call's); `chat` is `call:<id>`, the call's
  own name for the gate and the usage record (no chat is made under it). `scope.call` leaves `ask_person` out: a
  call asks out loud.
- **Going somewhere by description.** The person says where they want to be ("open my school site", "go to my
  Instagram page", "show me my calendar") and never reads an address out. The call has `go_to`
  (`electron/core/goto/tool.cjs`, `docs/contracts/stage18.md` section 6) like every chat, kept loaded, also when
  nothing is in front: a place, file or chat opens in Kea's window (which comes forward), a website in a tab of
  Kea's browser the person can see, where the AI goes on with the `browser_*` tools. When Kea's list has nothing,
  the AI works the site out and gives `go_to` the address; it never asks the person for one.
- **The command line:** `planArgs(run, mcp, connectors, chrome, true)`. With `call`, it starts with `/voice call` and
  has no `-p`, no stream-json and no `--permission-prompt-tool` (those are for a turn that isn't on a screen);
  Kea's instructions go in `--append-system-prompt` (Claude Code's own instructions run its call) and
  `--session-id` names the session so Kea can find its record. Everything else is the turn's: `--tools`,
  `--allowedTools mcp__kea,…`, `--restricted` in a project folder, `--setting-sources project`, the model and effort,
  the person's connectors (`--strict-mcp-config` when they are off), and their own Chrome when that is on
  (`claudeChrome.ARGS`, and `GATE`, which makes its tools ask).
- **Kea's instructions:** `callSpec(tab, chat, project)` in `assistant.ts`: what a chat's message gets (the guide, the
  project's brief and notes, about me, the date, the page or file in front, the folder and connections paragraphs)
  plus `CALL_NOTES`: it is a call, so say little and put anything long in a file; where they want to be is `go_to`
  with their words, never a question about an address; "open a tab", "open Instagram and log in", "look at this"
  are Kea's browser; questions are asked out loud.
- **Only on Claude Code.** With another AI picked in Settings → AI, the button says "A call runs on your own Claude
  plan. Choose Claude Code in Settings → AI, then call again." and nothing starts.

## 4. Permission: nothing hangs, and nothing is said yes to by voice alone

- **Kea's tools** (everything under `mcp__kea`) are allowed on the command line and go through Kea's gate
  (`tools/gate.cjs`) as in a chat. What the person said out loud is their own message for the gate
  (`tools.noteSaid(chat, text)` at each `User (voice)` line), so a send they asked for runs. When the gate has to
  ask, the question shows beside the call (the card under the header, **Allow** / **Don't**): `families.ts` sends a
  `call:` chat's question to `askInCall` (`call.ts`). With no call on, the answer is no.
- **Claude Code's own questions** (a tool that isn't allowed, a connector's send, a tool of their Chrome, a new MCP
  server): Claude Code draws them in the terminal. Kea reads the question and shows it on the same card; **Allow**
  presses the answer that says yes *this once* (never "yes, and don't ask again"), **Don't** presses the one that
  says no (or Esc). A question that isn't a permission shows with its own answers as buttons. While one waits, the
  buttons in Kea's other windows turn red and a press there brings Kea's window forward.
- **Buying** is only ever Kea's approval card (`docs/contracts/stage15.md`, section 10). A purchase asked for in a
  call shows that card under the header (`core/pay/store.ts`), and only the person's own press on Approve pays.
  Nothing said approves it. When the call ends first, the purchase is over.
- **Text from outside.** Claude Code's own web tools and the person's connectors don't pass Kea's gate, so a call
  counts as having read outside text from its start (`gate.sawOutside`): the password store and sign-in codes stay
  closed to it and an email goes only to people the person named, as in a chat that has read a page
  (`tools/outsideText.cjs`). Kea's browser still signs in with saved sign-ins.
- When the call ends, what it was waiting on the person for stops waiting (as when a chat's turn ends).

## 5. What the person sees

- **Kea's own window:** the microphone button in the header (`data-testid="voice-button"`). On a call it becomes one
  quiet line (`call-pill`, `data-call`: `connecting`, `listening`, `thinking`, `speaking`, `muted`): a dot, a word
  (Calling…, Listening, Working…, Talking, Muted), mute (`call-mute`) and hang up (`call-hangup`). In a narrow window
  the word goes and the dot stays. No chat opens. Nothing that is said is shown.
- **Every window Kea opens beside its own:** a 34 px round button near the bottom-left corner, above the line Kea's
  browser draws along the bottom. It is a view of its own over the page (`WebContentsView`, its own session, a page
  with no script and a preload with two channels), added when a window is first shown, so the site under it can't
  see, move or press it. It starts a call and hangs up, and shows what the call is doing. `voice.skip(win)` leaves a
  window out (the audience's screen while presenting).
- **Ctrl+Alt+V** in any Kea window, whatever page it shows (`before-input-event` on every page Kea has): start a
  call, or hang up. When Kea's window is closed (Kea in the notification area), it is opened hidden and the call
  starts once its voice code says hello.
- **The one card** (`VoiceNotice`): during a call, a purchase to approve or a question (section 4); otherwise voice
  typing's one-time download of the speech model, or why its microphone couldn't start.

## 6. A call makes no chat

Nothing is shown during the call, and nothing is saved as a chat when it ends: no "Call: …" entry in a project's
chats, no tab, no transcript to open (the owner, 2026-12-28: "a separate tool … shouldn't make a chat at all").

When the call ends, what was said is read from Claude Code's own record of the session
(`<Claude Code's folder>/projects/<folder>/<session>.jsonl`, the `voice_call_talk` lines: every line whole), or,
when there is none, from the lines the screen showed. It is used for one thing: when a file or a chat was in front,
the chat beside it is told with its next message (`noteCall`; the last 6,000 characters, once, held in the window's
memory only). That chat shows nothing of it. It is there because the call works in the same file: the chat has to
know the file may have changed and what was agreed, so "do what we talked about" works and it reads the file again
before changing it. With nothing in front, what was said goes nowhere.

Usage is recorded as `voice:call` (`usageTally`), with the tokens when Claude Code's record has them, else as one
call with its length.

## 7. Voice typing

A document's menu → Voice typing (`toggleTyping`). The microphone is cut into phrases at pauses; each is turned into
text on this PC (Whisper) and typed where the cursor is, with "new line", "new paragraph" and "stop listening" as
commands. While it is on, the header's button is lit and a press turns it off. It is off at every start of Kea, it
stops when a call starts, and it can't be turned on during one (it would type what is said to Claude).

## 8. Settings (Settings → AI & tools → Voice)

A call has no settings: it uses the model and effort picked in Settings → AI, the microphone and speaker Windows has
as its defaults, and Claude's own voice. The settings are voice typing's:

| Setting | Default | |
|---|---|---|
| `voice.model`, `voice.language` | `base`, `auto` | The speech model (Whisper, on this PC) |
| `voice.idleStop` (Advanced) | 0 | Turn voice typing off after this much silence (0: never) |
| `voice.commands`, `voice.filterFillers`, `voice.pause`, `voice.maxPhrase`, `voice.sensitivity`, `voice.noiseSuppression` (Advanced) | | Typing commands, and how phrases are heard |
| `voice.mic` | Windows default | Picked under the options |

## 9. Tests and stand-ins

- `test/voice/fakeCall.cjs` stands in for Claude Code: it draws the call's screens the way Claude Code 2.1.358 draws
  them (the trust question, connecting, listening, a partial redraw to speaking, what was said, a permission prompt)
  and answers the keys. `test/voice/call.test.mjs` runs calls on it through a real hidden terminal: the states, what
  was said, Allow and Don't, mute, hanging up, nothing left running, the errors, and the whole of `index.cjs` (the
  tool server and what it offers the call over MCP (`go_to`), the command line the program really got, the gate, no
  chat made).
- `KEA_CALL_CLAUDE=<JSON command>` (a development copy only, never an installed Kea): the program a call runs in
  place of Claude Code. The walk sets it to the stand-in.
- `window.__keaVoice`: `call({ standIn: true })` is the header's button without the "which AI" check (the main
  process still runs a stand-in only in a development copy); for voice typing, `standIn(true)`, `say(text)`,
  `hear(audio)`; `state()`.
- The walk (`scripts/walk.cjs`): the line saying what a call needs; a call listening; Claude Code's question on the
  card and Allow; muted; the call's line in a narrow window; a tab of Kea's browser with its button lit, pressed for
  real to hang up (`[walk:window]` in `devWalk.cjs`); and that no tab opened and nothing said is on the screen.

## 10. What went (2026-12-28)

The talk mode this replaced: voice on/off as a switch that sent what Whisper heard to a chat as a message
(`src/core/voice/talk.ts`, `ask(..., { spoken: true })`, `spokenHint`), the answer read aloud with Windows' voices,
the hold-to-talk key (`createKeys`, `voice.hotkey`), "Kea, …" (`voice.wake`), "take me to" by voice
(`goBySaying`), and the settings `voice.to`, `voice.speak`, `voice.speakRate`, `voice.speakVoice`. Reading a document
aloud (`electron/editors/tts.cjs`) is the editors' and stays.

## 11. Not here

- Calls on another AI: Codex, Gemini and API keys have no voice call of their own to run.
- The phone, and a key for the whole PC (Ctrl+Alt+V is Kea's windows' key).
- Choosing the call's microphone or voice in Kea: they are Claude Code's and Windows'.
- A question Claude Code asks on its screen is answered by a press on the card, not through Kea's gate: Kea decides
  only for its own tools.
