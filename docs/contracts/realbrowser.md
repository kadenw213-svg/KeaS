# Signed-in sites and Google: what Kea does, and the real-browser design

Kea's agents were refused by Google's sign-in, and some sites refuse any browser that lives inside an app. This file
says what Kea does about it, what was built on 2026-12-26, and the design for the part that is not built yet: a
Chrome or Edge window that Kea owns.

Sections 1 to 3 describe code that exists. If the code and those sections disagree, the code is right and this file
gets fixed in the same commit. Sections 4 to 8 are a design: nothing in them is built.

## 1. The rule

Kea never defeats a site's bot or security checks.

- It never passes as another browser and never hides that a program drives a page: no changed user agent, no
  changed fingerprint, no `--disable-blink-features=AutomationControlled`, no change to `navigator.webdriver`.
- It never solves a "prove you're human" check. The person does it.
- It never copies cookies or sessions out of the person's Chrome.
- The person signs in themselves. Kea then acts as their own browser, or through the service's official API.

`test/security/noDisguise.test.mjs` fails when shipped code changes a user agent or names one of those switches.

## 2. Why Google refuses Kea's own browser

Kea's browser (`electron/core/logins/keaBrowser.cjs`) is Chromium inside Electron: an embedded browser. Google's
sign-in refuses embedded browsers and automated ones by policy (support.google.com/accounts/answer/7675428). An
embedded browser must name itself in its user agent and must not borrow another browser's.

Until 0.225 Kea broke that rule, and its own, in three places. All three now leave Electron's own user agent alone,
which names both Kea and Electron:

| Where | What it did |
|---|---|
| `electron/core/logins/keaBrowser.cjs` | took `Electron/…` and `Kea/…` out of the user agent |
| `electron/core/connect/drivePicker.cjs` | the same, for Google's file picker window |
| `packs/school/main/browser.cjs` | named the class-site browser plain Chrome |

Checked on 2026-12-26 by loading each page (no sign-in) with the honest user agent and with the old one, in a
throwaway profile. Nothing refused or warned, and each pair of pages was the same:

| Page | With the honest user agent |
|---|---|
| Canvas sign-in (`learn.canvas.net`, `utah.instructure.com`) | the sign-in form |
| Brightspace sign-in (`purdue.brightspace.com`, `mycourses.rit.edu`) | the sign-in form |
| Brightspace's own browser check (`/d2l/systemCheck`, both schools) | "All checks passed"; RIT: "Your browser is fully supported" |
| A school signing in through Microsoft (`elearn.mtsu.edu`) and `login.microsoftonline.com` | Microsoft's sign-in form |
| McGraw Hill Connect sign-in and its compatibility check | the form; "Your browser is up-to-date. Chrome 152" |
| Cengage and WebAssign sign-in, ALEKS, zyBooks | the sign-in form |
| Google's sign-in (`accounts.google.com`) | a sign-in form, but Google's lighter one (`WebLiteSignIn`, where the old user agent got `GlifWebSignIn`): Google sees the embedded browser, as its rule intends |

What that check could not show is in section 8.

## 3. What is built: three ways that need no disguise

### 3.1 Google's own APIs (any AI Kea runs on)

Google Forms and Sheets are worked through Google's APIs on the sign-in Kea already holds. No browser is involved.
Kea's Google connection asks only for `drive.file`, and both APIs accept it for a file the person chose in Google's
file window, so there is no new consent.

| Tool (`electron/core/tools/builtin/google.cjs`) | What it does | Effect for the gate |
|---|---|---|
| `google_form_read` | a form's title, description, settings and every item: kind, required, options, item id | read |
| `google_form_update` | form title and description; a question's wording, required, options (replace, add, remove); a question with options made a dropdown, multiple-choice or checkbox; add and remove questions | write-external |
| `google_sheet_range_read` | a range of cells as it is ("B2:D10"), values or what was typed | read |
| `google_sheet_range_write` | rows of cells from a range's first cell; text never becomes a formula | write-external |
| `google_file_choose` | shows the person Google's file window to choose a file, returns names and ids | read |
| `google_apps_script_read` | a script project's files (code and manifest), by script id or link, or by its sheet or form once Kea has read it | read |
| `google_apps_script_update` | exact edits, whole files, removals; a new script on a file that has none; the old code kept as a version | write-external |

- The Forms work is `electron/core/connect/googleForms.cjs`; ranges are in `electron/core/tools/builtin/biz.cjs`,
  beside the row tools that were there (`google_sheet_read`, `google_sheet_append`, `google_sheet_update`).
- A change goes to Google in one `batchUpdate` with the revision Kea read, so a form someone else edited meanwhile
  is not written over.
- Changes follow the rule for every connected service's changes (`write-external` in `core/tools/gate.cjs`): they
  run when the connection may change things, and are refused when the person set it to read only.
- **A file Kea can't open yet.** With `drive.file`, Google answers "not found" for a file the person hasn't chosen.
  Every Google file tool then shows Google's window with just that file, with no question first (since 0.227:
  choosing the file there is the person's yes), and runs the call again. A closed window ends in a plain refusal.
  A run with no one there (a pipeline, a hidden step, no Kea window) never opens a window; it says so instead.
- **A file is named by its id, its link, or its shortcut on this PC** (`G:\My Drive\Schedule.gsheet`, `.gdoc`,
  `.gslides`, `.gform`): `electron/core/connect/googleRef.cjs`. Today's Drive for desktop doesn't hand over a
  shortcut's bytes (every read fails with "Incorrect function"), so when the id can't be read the file is found in
  Drive by its name and kind, and when that doesn't settle it the person chooses it in Google's window, opened
  searching for that name. `vault_read "attached:<id>"` reads an attached Google link or shortcut the same way.
- **Apps Script goes through Google's Apps Script API** (`electron/core/connect/googleScript.cjs`), since 0.227.
  - Its permission (`script.projects`) is added to the Google connection the first time a script tool runs, by
    incremental consent, so nobody else is asked for it. While Google hasn't verified Kea for it, the consent page
    shows the "unverified app" warning and at most 100 people can give it.
  - Each person switches the API on once at `https://script.google.com/home/usersettings`. Until then Google
    answers 403 "User has not enabled the Apps Script API": Kea opens that page and the AI says one line.
  - **A sheet's or form's own script can't be looked up from the file.** A bound script is not a Drive file, and
    the API has no search by container; only `projects.get` answers a script's `parentId`. So the first time the
    script's own id or editor link is needed; Kea remembers the pair (`google-scripts.json` in the profile) and the
    file's link is enough afterwards. `projects.create` with a `parentId` makes a new bound script.
  - Before a change, the code as it was is kept as a version of the project (Project history).
  - `scripts.run` is left out: it needs the script deployed as an API executable in Kea's own Cloud project.
  - For Kea's owner: turn on the Apps Script API in Kea's Google Cloud project and add the scope to its consent
    screen.
- **A person's own YouTube API key** (2026-12-28) is made the same way, through Google's services and never its
  console: `electron/core/connect/googleCloudKey.cjs` (Cloud Resource Manager `projects.create`, Service Usage
  `services:batchEnable`, API Keys `keys.create` restricted to `youtube.googleapis.com`), started by
  `connect/youtubeKey.cjs`.
  - Its permission is `https://www.googleapis.com/auth/cloud-platform` (Google has no narrower one for these
    calls), asked in the person's browser for that setup alone; the token is used once and not kept. While
    Google hasn't verified Kea for it, the consent page shows the "unverified app" warning and at most 100 people
    can give it.
  - A Google account that has never used Google Cloud must agree to its terms once at
    `https://console.cloud.google.com/`: Google takes that only on its own page, so it is the one thing left to
    the person (Kea opens the page when they asked for the setup).
  - For Kea's owner, once: turn on the Cloud Resource Manager API, the Service Usage API and the API Keys API in
    Kea's Google Cloud project, add the scope to its consent screen, then let the Kea account server list the
    feature `youtubeKeySetup` (until it does, the setup runs only when a person asks for it).
  - Not checked against Google itself: `test/connect/youtubeKey.test.mjs` runs it against a stand-in server.
- Tests: `test/connect/googleForms.test.mjs`, `test/connect/googleScript.test.mjs`, against a stand-in HTTP server
  for Google.

### 3.2 The person's own Chrome, through Claude in Chrome (their Claude plan only)

Settings → AI → Advanced, "Let Claude use your Chrome (Claude in Chrome extension)". Off unless the person turns it
on. `electron/core/connect/claudeChrome.cjs`.

Checked for real on Claude Code 2.1.358, in Kea's own mode (`-p --input-format stream-json --output-format
stream-json`), with Kea's other flags:

- `--chrome` adds a `claude-in-chrome` server (`"status":"connected","source":"dynamic"`) and 20 tools, also with
  `--strict-mcp-config` and `--tools ToolSearch`. Without the flag there is none.
- **Claude Code runs those tools without asking the permission tool.** A call to `tabs_context_mcp` reached the
  extension and Kea's stand-in permission tool was never asked.
- With `--settings {"permissions":{"ask":["mcp__claude-in-chrome"]}}` the same call was asked of the permission
  tool, and its "no" was kept.

So a run that may use Chrome gets both flags, and every call is judged by Kea's one gate, as the person's
connectors are:

- looking at a page and ordinary work in it (open, click, type) run;
- putting one of the person's files on a site asks them in the chat;
- the step counts as having read the web, so Kea's password store and sign-in codes are closed to it;
- only a chat the person is in gets it: never a background job, a pipeline's step or a worker.

When the extension isn't installed or is signed in to another account, its tools say so, and the AI passes on one
line: install it from claude.ai/chrome, sign in with the same Claude account, ask again.

**What Kea cannot see there:** which button a click presses. In Kea's own browser, code refuses a click that pays.
In the person's Chrome only the AI's instructions and the extension's own rules do. That is why it is opt-in and
off, and it should stay off by default until the owner has used it.

Tests: `test/ownai/claudeChrome.test.mjs`, and the run with a stand-in Claude Code in
`test/ownai/connectors.test.mjs`.

### 3.3 Kea's own browser, honestly named

Everything else stays in Kea's own browser, with its real name. A site that refuses an app's browser refuses it,
and Kea says so instead of working around it.

## 4. Design: a Chrome or Edge window that Kea owns (not built)

For sites that refuse an app's browser and have no API, on any AI: Kea starts the Chrome or Edge that is installed
on the PC, with a profile folder of Kea's own. It is a real browser with a real profile, and the person signs in
there themselves, once.

### 4.1 The parts

| Part | Where it would live |
|---|---|
| Finding Chrome or Edge, the profile folder, starting and stopping | `electron/core/logins/realBrowser.cjs` (new) |
| The DevTools connection over a pipe | `electron/core/logins/cdpPipe.cjs` (new) |
| A tab's driver: one interface for an Electron window and a Chrome tab | in `keaBrowser.cjs` (section 6) |
| The tools | none new: `browser_*` in `browserTools.cjs` work on either kind of tab |
| Settings | `browser.real*` in `src/core/settings/sections/assistant.ts`, Advanced |

### 4.2 Which browser, which profile

- **The program:** Chrome when it is installed, else Edge (on every Windows 11 PC). Found through the registry's App
  Paths (`chrome.exe`, `msedge.exe`) and the usual install folders. The person can choose in Settings.
- **The profile:** `%LOCALAPPDATA%\Kea\RealBrowser\<Chrome|Edge>`, passed as `--user-data-dir`.
  - It is never the person's everyday profile. Kea does not read, copy or open that one.
  - Since Chrome 136 the debugging switches only work on a folder that isn't the default one, which this is.
  - It is on this PC only: not in Kea cloud, not in OneDrive, not synced.
  - "Forget this browser's sign-ins" in Settings deletes the folder.
- **Kea starts it itself** with `child_process.spawn`. Automation libraries add `--enable-automation` on their own;
  Kea uses none, so the switch is never there.

### 4.3 Two ways of starting it, never mixed

Chrome keeps one process per profile folder. A second start with the same folder hands its address to the first and
exits, and its switches are ignored. So Kea always waits for the first to end (the process gone and the folder's
lock released) before starting the other way.

**Signing in: plain Chrome.**

```
chrome.exe --user-data-dir=<profile> --no-first-run --no-default-browser-check <the sign-in address>
```

- No debugging switch of any kind. Kea has no connection to this window: it cannot see the page, the password or
  the code. It is the person in an ordinary browser.
- Kea shows a card in the chat: "Sign in to Google in the window that just opened, then close that window." and
  waits for the process to end. Closing the window is the "done".
- Chrome's own password manager in that profile may offer to save the password. That is between the person and
  Chrome. Kea's password store is not involved.

**Working: the same profile, with a DevTools pipe.**

```
chrome.exe --user-data-dir=<profile> --remote-debugging-pipe --no-first-run --no-default-browser-check
           --disable-background-timer-throttling --disable-renderer-backgrounding
           --disable-backgrounding-occluded-windows --mute-audio --window-position=<x,y> --window-size=<w,h>
           about:blank
```

- **A pipe, not a port.** `--remote-debugging-pipe` talks over two handles only Kea holds (the child's fd 3 and 4,
  messages ended by a zero byte). A port on 127.0.0.1 could be used by any program on the PC to drive a browser
  that is signed in as the person.
- **The three `--disable-…` switches** are Chrome's documented switches for a window that isn't in front. Chrome
  slows timers and pauses pages in background, minimized and covered windows; these turn that off so the agent's
  pages keep loading behind Kea's window. They change how fast a background page runs. They don't change what any
  site is told about the browser.
- **Never passed:** `--enable-automation`, `--disable-blink-features=…`, `--user-agent`, `--headless`,
  `--load-extension`, `--disable-web-security`, `--no-sandbox`.
- **What sites can see, left as Chrome reports it.** Chromium is understood to set `navigator.webdriver` to true
  when it is started with `--remote-debugging-pipe`, as it does for `--enable-automation` and headless (not
  confirmed here). Whatever it reports, Kea leaves it. Choosing a port because a port doesn't set it would be
  choosing it to hide automation. The spike in section 7
  reads the value and records what Google does with a session that was signed in plainly and is then driven this
  way.
- A PC whose administrator forbids remote debugging (the `RemoteDebuggingAllowed` policy) refuses the pipe. Kea says
  that plainly and uses section 3 instead.

### 4.4 Which sites go there

Kea's own browser stays the default: it is hidden, quick, blocks ads, fills saved passwords and refuses clicks that
pay. The real browser is used for:

1. Google's own pages when no API covers the task (section 3.1 comes first, and Claude in Chrome when it is on);
2. a site where Kea's browser was refused. Kea knows the refusal pages by their words ("This browser or app may
   not be secure", "Couldn't sign you in", a site's "unsupported browser" page). The first time, it asks in the
   chat: "Google doesn't allow signing in from Kea's own browser. Use a Chrome window that Kea keeps for this? You
   sign in there once." The answer is kept per site.

A background job or a pipeline's step uses a site's kept sign-in. If the sign-in has run out it stops with a plain
line and the person signs in the next time they are there; it never opens a window on an empty desk.

## 5. Where the window sits

The owner (2026-12-26): "visible is okay while the agent works… as long as it's under the other apps so it doesn't
block my Kea window".

- **While the agent works: behind.** The window starts at a set place and size. As soon as the pipe answers, Kea
  finds the window (`Browser.getWindowForTarget`) and puts its own window back above it
  (`BrowserWindow.moveAbove`, with the Chrome window's id from `desktopCapturer`), and takes the keyboard back if
  Chrome took it. The Chrome window is then an ordinary window underneath: in the taskbar, reachable with Alt+Tab,
  never over Kea.
- **Or minimized** (a setting): `Browser.setWindowBounds` with `windowState: 'minimized'`. Kea's page scripts read
  the page's text and controls and need no picture of it, so a minimized window works as long as the three
  switches in 4.3 keep it running. Pages that only load what is on screen may load less; that is why "behind" is
  the default.
- **In front only when the person must act:** a "prove you're human" check, a code Kea can't get, a choice only
  they can make. Kea shows the card in the chat as it does today (`handOver`) and brings the window forward
  (`Target.activateTarget`, `Page.bringToFront`, window state `normal`). When they are done it goes back behind.
- **A sign-in is never done in the driven window.** When a page turns out to need one, Kea closes the driven
  browser, opens the plain one at that address (4.3), waits for the person to close it, and starts the driven one
  again. The page the agent was on is opened again; cookies carry the sign-in.
- Kea's line at the bottom of its own browser windows ("Kea is doing X here") comes from a script Kea loads into
  its own windows. Kea puts nothing of its own into pages in the real browser; the chat card carries the words.
- Kea does not tell the page it has the keyboard or is visible when it isn't (`Emulation.setFocusEmulationEnabled`
  is not used): that would be telling the site something untrue about the browser.

The browser starts when first needed, closes after 10 minutes unused (a setting) and when Kea quits
(`Browser.close`). If the person closes it, its tabs are closed tabs to the AI.

## 6. The same page scripts, through `Runtime.evaluate`

Everything Kea knows about pages is in `keaBrowser.cjs` as scripts that run in the page and hand back plain data:
`PAGE.read`, `find`, `describe`, `click`, `type`, `signIn`, `fillCode`, `highlight` and the rest. They use the
page's own DOM (`el.click()`, `dispatchEvent`), not Electron's input events, so they run unchanged in Chrome.

Today a tab holds an Electron window and calls it directly. The design puts one small interface between them:

| A tab's driver | Electron window (today) | Chrome tab over the pipe |
|---|---|---|
| `eval(js)` | `webContents.executeJavaScript(js, true)` | `Runtime.evaluate` with `returnByValue`, `awaitPromise`, `userGesture` |
| `load(url)` | `loadURL` | `Page.navigate` |
| `url()`, `title()` | `getURL`, `getTitle` | `Target.getTargetInfo` |
| page loaded, moved on | `dom-ready`, `did-navigate-in-page` | `Page.domContentEventFired`, `Page.navigatedWithinDocument` |
| a link opens a new window | `setWindowOpenHandler` → a new tab | `Target.targetCreated` → adopted as a new tab |
| `show()`, `hide()` | `win.show()`, `win.hide()` | section 5 |
| `close()` | `win.destroy()` | `Target.closeTarget` |
| frames | `mainFrame.framesInSubtree` | not offered (see below) |

- A new tab is `Target.createTarget` with `background: true`, attached with `Target.attachToTarget` (`flatten`).
- **The tools don't change.** `browser_open`, `browser_read`, `browser_click`, `browser_type`, `browser_show` and
  the gate's rules sit above this interface: the same questions before a big delete, the same refusal of a click
  that pays, the same `<page-content>` marking, the same outside-text rule.
- **Kept out of the real browser:**
  - paying (`browser_checkout`, the card frames): it stays in Kea's own browser, where Kea's code reads the price
    and fills the card;
  - Kea's password store: Kea fills no password and no code there. The person signed in plainly;
  - seeing what the person types: there is no preload script, by design.
- **Kept the same by other means:**
  - downloads refused: `Browser.setDownloadBehavior` `deny`;
  - nothing on this PC or the local network: the address is checked before `Page.navigate` and again after every
    navigation (`net.checkUrl`), and a tab that lands on one is closed;
  - sound off: `--mute-audio` on the driven start.
- **The AI never gets the DevTools connection.** The driver calls a fixed list of methods. `Network.getCookies`,
  `Storage.getCookies` and anything that reads the profile are not on it.

## 7. The spike that needs the owner

Nothing in sections 4 to 6 is built until this passes, because the one thing that can't be known without a real
Google account is whether Google accepts it. About 20 minutes, with the owner at the PC, on a Google account they
choose.

1. **Plain sign-in.** Start Chrome with a new, empty folder and no debugging switch (the first command in 4.3) at
   `https://accounts.google.com`. The owner signs in and closes the window.
   - *Pass:* the sign-in completes as it does in their everyday Chrome.
   - *Record:* any "this browser may not be secure" page (it would mean a fresh profile alone is refused).
2. **Driven start.** Start the same folder with the pipe (the second command in 4.3) from a 40-line script. Over
   the pipe: `Browser.getVersion`, open `https://docs.google.com/forms/`, read `document.title`, the signed-in
   address and `navigator.webdriver`.
   - *Pass:* the forms list shows, still signed in.
   - *Record:* the value of `navigator.webdriver`; any sign-out, re-authentication or warning page; whether the
     pipe works from Node on Windows as it does for Puppeteer's pipe mode.
3. **Work.** Open one form's editor, read its questions with `PAGE.read` through `Runtime.evaluate`, change one
   dropdown option with `PAGE.click` and `PAGE.type`, reload and read it back.
   - *Pass:* the change is there. *Record:* any "unusual activity" prompt, then and over the next day (a security
     email to the account counts).
4. **Behind and minimized.** Repeat step 3 with the window behind Kea's, then minimized.
   - *Pass:* same result, and Kea's window stays in front the whole time. *Record:* which of the two is reliable,
     and whether `moveAbove` keeps Kea on top without flashing the taskbar.
5. **The next day.** Start the driven browser again. *Pass:* still signed in.
6. **Edge.** Steps 1 to 3 once with `msedge.exe`.

If Google refuses the driven session (step 2 or 3), the real browser is still built for other sites that refuse an
app's browser, and Google stays on section 3: its APIs for every AI, Claude in Chrome on the Claude plan. Kea does
not try a port, a changed flag or anything else to get past the refusal.

The same sitting should also check Google's file picker with the honest user agent (section 8, first item).

## 8. What is still unproven

- **Google's file picker with the honest user agent.** The picker runs on the Drive access Kea hands it, and the
  check on 2026-12-26 could not open it without a real Google account. If the picker also asks for a Google
  sign-in in its window, Google may refuse that window now that it names itself. The fix, if so, is not the old
  disguise: the picker page opens in the person's own browser and hands the choice back to Kea on this PC, the
  way Google's sign-in already does. Until checked, this is the one place the change in section 2 could cost
  something that worked.
- **Class sites after sign-in.** The sign-in pages and the sites' own browser checks accept the honest user agent.
  Pages behind a sign-in (a publisher's assignment player, a proctoring service) were not reached. The owner's own
  classes are the check: open each class site and one publisher assignment after updating.
- **Free web search** (`electron/core/tools/builtin/freeSearch.cjs`) still sends a plain Chrome user agent with its
  requests to DuckDuckGo and Bing. It is not a browser and nobody signs in through it, but it is the same borrowing
  of a name. From this PC both user agents got DuckDuckGo's "busy" answer, so the honest one could not be compared.
  Left as it is for the owner to decide.
- **Later routes, not designed here:** Chrome 144's consented attach to the person's everyday Chrome (`chrome://inspect/#remote-debugging`); a Kea
  extension, only if the above fall short.
