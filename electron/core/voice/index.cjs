// A call with Claude, from any Kea window (docs/contracts/stage19.md). The call itself is Claude Code's own
// `/voice call` in a terminal nobody sees (call.cjs); this is everything around it:
// - starting it with what a chat's turn gets (Kea's tool server for the chat, the person's connectors, their Chrome
//   when that is on, the folder, the model, Kea's instructions), and ending it;
// - the key (Ctrl+Alt+V), read in every window Kea has open, whatever page it shows;
// - the call button in every window Kea opens beside its own (chip.cjs), and what the call is doing, sent to it and
//   to Kea's own window;
// - what was said: to the gate while the call runs (a send the person asked for out loud runs), and kept as a chat of
//   the project when it ends (core/chats), so it can be opened and carried on.
'use strict';
const path = require('path');
const crypto = require('crypto');
const { app, ipcMain, BrowserWindow } = require('electron');
const { handleApp } = require('../ipc/ipcGuard.cjs');
const settings = require('../settings.cjs');
const { callKey } = require('./hotkey.cjs');
const chip = require('./chip.cjs');
const C = require('./call.cjs');

let getWindow = () => null;
let wakeWindow = null;
let log = () => {};
const OFF = { status: 'off', muted: false, prompt: null };
let state = { ...OFF }; // what the call is doing: { status, muted, prompt }
let current = null; // the call that is on: { chat, tab, project, call }
let starting = false;
let readyId = 0; // the webContents of Kea's window once its voice code is listening
let queued = null; // a "start a call" asked for while Kea's window was closed
const chips = new Map(); // window id → { win, view }
const skipped = new WeakSet();

const mainWin = () => {
  const w = getWindow();
  return w && !w.isDestroyed() ? w : null;
};
const ready = () => {
  const w = mainWin();
  return !!w && w.webContents.id === readyId;
};
const toWindow = (channel, payload) => {
  const w = mainWin();
  if (w) w.webContents.send(channel, payload);
};

/**
 * A command for the voice code in Kea's window: "start a call" (the window knows what is in front, and so what the
 * call is about). It waits for a window that isn't there yet.
 */
function send(cmd) {
  if (ready()) return void mainWin().webContents.send('voice:cmd', cmd);
  queued = { cmd, at: Date.now() };
  if (!mainWin() && wakeWindow) {
    try {
      wakeWindow();
    } catch (e) {
      log('voice: opening Kea’s window', String(e?.message || e));
    }
  }
}
/** The key, or a button in another window: hang up the call that is on, or start one. */
function toggle(away = false) {
  if (current) return void current.call.hangUp();
  if (!starting) send({ type: 'call', away });
}

/**
 * The hidden terminal (node-pty). In an installed Kea it is loaded from its own unpacked folder beside app.asar
 * (package.json, asarUnpack): it starts a worker and loads native files by their paths, which must be real files.
 */
const loadPty = () => require(app.isPackaged ? path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', 'node-pty') : 'node-pty');

// ---------- The call ----------
/**
 * A stand-in for Claude Code while developing (never in an installed Kea): KEA_CALL_CLAUDE holds a JSON command,
 * e.g. ["node", "test/voice/fakeCall.cjs"]. Tests and the walk use it, so no real call starts and no microphone opens.
 */
function standIn() {
  if (app.isPackaged || !process.env.KEA_CALL_CLAUDE) return null;
  try {
    const a = JSON.parse(process.env.KEA_CALL_CLAUDE);
    return Array.isArray(a) && a.length ? a.map(String) : null;
  } catch {
    return null;
  }
}

function tell() {
  toWindow('voice:call', { type: 'state', state });
  pushChips();
}

/** What was said, as a chat of the project (core/chats): it is in the list, and opening it carries the talk on. */
function keep(c, said) {
  if (!said.length) return '';
  try {
    const items = said.map((l) => ({ id: crypto.randomBytes(6).toString('hex'), kind: l.who === 'user' ? 'user' : 'assistant', text: l.text, ...(l.who === 'user' ? { feature: 'voice:call' } : {}) }));
    const first = (said.find((l) => l.who === 'user') || said[0]).text.replace(/\s+/g, ' ').trim();
    const m = require('../chats/index.cjs').op('put', { rec: { items }, project: c.project, title: `Call: ${first.length > 50 ? `${first.slice(0, 47).replace(/\s+\S*$/, '')}…` : first}` });
    return m ? m.id : '';
  } catch (e) {
    log('voice: keeping the call', String(e?.message || e));
    return '';
  }
}
/** What the call used, for the usage report (governor/usageTally.cjs): under "voice:call". */
function count(model, ended) {
  try {
    const tally = require('../governor/usageTally.cjs');
    const base = { route: 'plan', engine: 'claude-code', kind: 'voice', feature: 'voice:call', ms: ended.ms, stop: ended.error ? 'error:failed' : 'end' };
    const used = ended.usage && ended.usage.length ? ended.usage : [{ model }];
    for (const u of used) tally.addCall({ ...base, model: u.model || model, input: u.input, output: u.output, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite });
  } catch {}
}

/**
 * Start a call. spec (src/core/voice/call.ts builds it as a chat's message is built): { chat: "call:<id>", tab?
 * (the file or chat in front, whose editor tools the call gets), project, cwd?, system, model?, effort?, web? }.
 * → { ok: true } or { ok: false, error }: one line saying what is needed.
 */
async function start(spec) {
  if (current || starting) return { ok: false, error: 'A call is already on.' };
  const chat = String(spec?.chat || '');
  if (!/^call:[\w-]{6,80}$/.test(chat)) return { ok: false, error: 'That isn’t a call.' };
  starting = true;
  let conn = null;
  try {
    const E = require('../engine/claudeCodeEngine.cjs');
    const off = require('../engine/ownAi.cjs').planOffWords();
    if (off) return { ok: false, error: off };
    const fake = standIn();
    if (!fake) {
      const why = C.notReady(await E.status(), require('../engine/install.cjs'));
      if (why) return { ok: false, error: why };
    }
    const claude = fake || [await E.findClaude()];
    const connectors = require('../connect/claudeConnectors.cjs');
    const claudeChrome = require('../connect/claudeChrome.cjs');
    const tools = require('../tools/index.cjs');
    const session = crypto.randomUUID();
    const run = { chat, cwd: spec.cwd, system: String(spec.system || ''), web: spec.web ?? true, tools: 'all', session, ...(spec.model ? { model: String(spec.model) } : {}), ...(spec.effort ? { effort: String(spec.effort) } : {}) };
    const withConnectors = E.connectorsFor(run, connectors.enabled());
    const withChrome = claudeChrome.usesChrome(run, claudeChrome.enabled());
    const cwd = E.workspaceOf(run);
    conn = await require('../tools/server.cjs').openRun({ scope: { tab: String(spec.tab || chat), call: true }, chat, mode: 'full' });
    const mcp = JSON.stringify({ mcpServers: { kea: { type: 'http', url: conn.url, headers: { Authorization: `Bearer ${conn.token}` } } } });
    // (The listener the project's check posts to: engine/sessionRules.cjs.)
    await require('../engine/sessionRules.cjs').ready();
    const args = E.planArgs(run, mcp, withConnectors, withChrome, true);
    // (Claude Code's own web tools and the person's connectors run in a call without passing Kea's gate, so the call
    // counts as having read text from outside from its start: the password store and sign-in codes stay closed to
    // it, and an email goes only to people the person named. Kea's own sign-ins still work. tools/outsideText.cjs.)
    if (run.web || withConnectors || withChrome) tools.gate.sawOutside(chat, { id: 'voice_call', outside: 'web' });
    const mine = { chat, tab: String(spec.tab || ''), project: String(spec.project || ''), call: null };
    const closeConn = conn.close;
    conn = null;
    const call = C.createCall({
      pty: loadPty(),
      file: claude[0],
      args: [...claude.slice(1), ...args],
      cwd: cwd || E.workDir(),
      env: withConnectors ? E.planEnv() : { ...E.planEnv(), ENABLE_CLAUDEAI_MCP_SERVERS: 'false' },
      session,
      on(ev) {
        if (ev.type === 'state') {
          if (current !== mine) return;
          state = { status: ev.state.status, muted: !!ev.state.muted, prompt: ev.state.prompt };
          tell();
        } else if (ev.type === 'said') {
          // (What the person said out loud is their own message: a send they asked for runs. tools/gate.cjs.)
          if (ev.who === 'user') tools.noteSaid(chat, ev.text);
        } else if (ev.type === 'end') {
          closeConn();
          // (As when a chat's turn ends, tools/index.cjs: its tools stop, what it read from outside is forgotten, and
          // nothing waits on the person any more: a sign-in handed over, a purchase to approve.)
          tools.noteSaid(chat, '');
          tools.release(chat);
          tools.gate.endStep(chat);
          require('../logins/browserTools.cjs').release(chat);
          require('../logins/checkout.cjs').release(chat);
          if (current === mine) current = null;
          state = { ...OFF };
          const kept = keep(mine, ev.said);
          count(run.model, ev);
          toWindow('voice:call', { type: 'ended', chat, tab: mine.tab, error: ev.error || '', said: ev.said, kept });
          tell();
        }
      }
    });
    mine.call = call;
    current = mine;
    state = { status: 'connecting', muted: false, prompt: null };
    tell();
    return { ok: true };
  } catch (e) {
    log('voice: starting a call', String(e?.message || e));
    return { ok: false, error: `The call couldn’t start: ${String(e?.message || e).slice(0, 200)}` };
  } finally {
    starting = false;
    if (conn) conn.close();
  }
}

// ---------- The button in the other windows ----------
const shown = () => ({ on: state.status !== 'off', look: chip.look(state), title: chip.titleOf(state) });
function pushChips() {
  const s = shown();
  for (const { view } of chips.values()) {
    try {
      if (!view.webContents.isDestroyed()) view.webContents.send('voiceChip:state', s);
    } catch {}
  }
}
const theme = () => require('../app/theme.cjs').themeNow();
const pageOf = () => `data:text/html;charset=utf-8,${encodeURIComponent(chip.html(theme().c))}`;

function place(win, view) {
  try {
    const [w, h] = win.getContentSize();
    view.setBounds(chip.boundsIn(w, h));
  } catch {}
}

/** Put the button in a window Kea opened. Kea's own window has it in its header; a window never shown needs none. */
function attach(win) {
  if (!win || win.isDestroyed() || chips.has(win.id) || skipped.has(win) || win === mainWin()) return;
  const { WebContentsView } = require('electron');
  let view;
  try {
    view = new WebContentsView({ webPreferences: { preload: path.join(__dirname, 'chipPreload.cjs'), partition: 'kea-voice-button', sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false } });
    view.setBackgroundColor('#00000000');
    win.contentView.addChildView(view);
  } catch (e) {
    return void log('voice: the button couldn’t be added to a window', String(e?.message || e));
  }
  const id = win.id;
  chips.set(id, { win, view });
  const wc = view.webContents;
  // (The button's page goes nowhere and opens nothing.)
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (e) => e.preventDefault());
  place(win, view);
  const again = () => place(win, view);
  for (const ev of ['resize', 'enter-full-screen', 'leave-full-screen', 'maximize', 'unmaximize', 'restore']) win.on(ev, again);
  win.once('closed', () => {
    chips.delete(id);
    // (A view's page isn't closed with its window.)
    try {
      if (!wc.isDestroyed()) wc.close();
    } catch {}
  });
  wc.loadURL(pageOf()).catch(() => {});
}

/** A window that gets no button (a presentation on the audience's screen). */
function skip(win) {
  if (!win) return;
  skipped.add(win);
  const c = chips.get(win.id);
  if (!c) return;
  chips.delete(win.id);
  try {
    win.contentView.removeChildView(c.view);
    c.view.webContents.close();
  } catch {}
}

function watchWindow(win) {
  const add = () => setImmediate(() => attach(win));
  win.on('show', add);
  // (Kea's own window closed: its voice code is gone until a new one says hello. A call that is on goes on: it
  // lives here, and the buttons in the other windows still end it.)
  const id = win.webContents.id;
  win.webContents.once('destroyed', () => {
    if (id === readyId) readyId = 0;
  });
  // (A window made visible from the start.)
  setImmediate(() => {
    try {
      if (!win.isDestroyed() && win.isVisible()) attach(win);
    } catch {}
  });
}

function watchKeys(wc) {
  wc.on('before-input-event', (e, input) => {
    const k = callKey(input);
    if (!k) return;
    e.preventDefault();
    if (k === 'toggle') toggle(wc.id !== readyId);
  });
}

const front = () => {
  const w = mainWin();
  if (!w) return false;
  require('../app/window.cjs').bringToFront(w);
  return true;
};

function register(opts = {}) {
  getWindow = opts.getWindow || getWindow;
  wakeWindow = opts.wakeWindow || null;
  log = opts.log || log;

  // Kea's window: its voice code is listening (asked again after every reload). → what the call is doing now.
  handleApp(ipcMain, 'voice:hello', (e) => {
    readyId = e.sender.id;
    const q = queued;
    queued = null;
    // (Asked for from another window while Kea's own was closed: only while it is still fresh.)
    if (q && Date.now() - q.at < 20_000) setImmediate(() => send(q.cmd));
    return { state };
  });
  // Something needs the person in Kea's own window (a question during a call, a download for voice typing).
  handleApp(ipcMain, 'voice:front', () => front());
  handleApp(ipcMain, 'voice:call-start', (_e, spec) => start(spec && typeof spec === 'object' ? spec : {}));
  handleApp(ipcMain, 'voice:call-hangup', () => {
    if (current) current.call.hangUp();
    return true;
  });
  handleApp(ipcMain, 'voice:call-mute', () => {
    if (current) current.call.mute();
    return true;
  });
  // The person's answer to a question Claude Code put on its screen: yes, no, or one of its answers by place.
  handleApp(ipcMain, 'voice:call-answer', (_e, id, how) => !!current && current.call.answer(String(id || ''), typeof how === 'number' ? Math.max(0, Math.round(how)) : how === true));

  // The buttons: only the pages this file made may talk on these channels.
  const mine = (e) => [...chips.values()].some((c) => !c.view.webContents.isDestroyed() && c.view.webContents.id === e.sender.id);
  ipcMain.on('voiceChip:hello', (e) => {
    if (mine(e)) e.sender.send('voiceChip:state', shown());
  });
  ipcMain.on('voiceChip:toggle', (e) => {
    if (!mine(e)) return;
    // (Claude waits for an answer: the question is in Kea's own window.)
    if (state.prompt) return void front();
    toggle(true);
  });

  app.on('web-contents-created', (_e, wc) => watchKeys(wc));
  app.on('browser-window-created', (_e, win) => watchWindow(win));
  // (Windows and pages that were there before this ran.)
  for (const w of BrowserWindow.getAllWindows()) {
    watchWindow(w);
  }
  try {
    for (const wc of require('electron').webContents.getAllWebContents()) watchKeys(wc);
  } catch {}
  // A call never outlives Kea.
  app.on('before-quit', () => {
    if (current) current.call.kill();
  });

  // The look follows Settings.
  let was = theme().id;
  settings.onChange(() => {
    const now = theme().id;
    if (now === was) return;
    was = now;
    for (const { view } of chips.values()) view.webContents.loadURL(pageOf()).catch(() => {});
  });
}

module.exports = { register, skip, _test: { chips, toggle, start, state: () => state, current: () => current } };
