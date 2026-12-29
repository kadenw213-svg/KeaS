// A voice call with Claude (owner, 2026-12-28: "exactly like Claude Code's own /voice call: you just talk, Claude
// talks back, no visible chat", with all of Kea's tools and the project's context).
//
// The call is Claude Code's own: `claude "/voice call" …` started in a terminal nobody sees (node-pty), in the
// project's folder, with the command line a chat's turn gets (claudeCodeEngine.cjs planArgs: Kea's tool server, the
// person's connectors, their Chrome when they turned that on, Kea's instructions added to Claude Code's own). Claude
// Code opens the microphone and speaks with its own voice; Kea only starts it, reads its screen (callScreen.cjs) and
// presses its keys:
//   - what the call is doing (connecting, listening, thinking, speaking) and whether the microphone is muted;
//   - what was said, for the gate (a send the person asked for out loud runs) and, afterwards, for the chat beside the
//     file that was in front (no chat is made for a call).
//     The words are taken from Claude Code's own record of the session when the call ends (each line whole); the
//     screen's lines are used while the call runs, and when that record can't be found;
//   - "Do you trust this folder?": answered yes (it is the folder of the person's own project in Kea);
//   - any other question Claude Code puts on its screen (a permission prompt for one of its own tools or a
//     connector's): handed to Kea's window as Allow / Don't, and the person's answer is pressed here;
//   - muting (`/voice mute`, `/voice unmute`) and hanging up: `/voice hangup`, then ctrl+x h, then the program is
//     closed whatever it answered.
// One call at a time. No Electron in here: the terminal, the program and the timings are handed in, so the tests run
// a stand-in program through a real terminal.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const S = require('./callScreen.cjs');

/** The oldest Claude Code whose `/voice call` Kea was checked against. */
const MIN_VERSION = '2.1.358';
const newer = (a, b) => {
  const x = String(a).split('.').map(Number);
  const y = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return true;
};
/** Why a call can't start on this Claude Code, in one line; '' when it can. `s`: claudeCodeEngine.cjs status(). */
function notReady(s, I = { notSetUp: () => 'Claude Code isn’t set up on this PC yet.', notSignedIn: () => 'Claude Code isn’t signed in.' }) {
  if (!s || !s.installed) return `A call needs Claude Code. ${I.notSetUp('claude-code')}`;
  if (!s.loggedIn) return `A call needs your Claude plan. ${I.notSignedIn('claude-code')}`;
  if (/api[ _-]?key|console/i.test(String(s.method || ''))) return 'A call needs a Claude plan (Pro or Max): Claude Code is signed in with an API key here. Sign it in with your Claude account in Settings → AI.';
  if (s.version && !newer(s.version, MIN_VERSION)) return `A call needs Claude Code ${MIN_VERSION} or newer, and this PC has ${s.version}. Update it (Settings → AI, or run “claude update”), then call again.`;
  return '';
}

/** What went wrong, from Claude Code's own words, in words the person can act on. */
function explain(text, started) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (/unknown (slash )?command|isn.t a command|not a valid command/i.test(t)) return `This Claude Code has no voice calls yet. Update it to ${MIN_VERSION} or newer (Settings → AI, or run “claude update”), then call again.`;
  if (/microphone|\bmic\b|audio (input|device)|recording/i.test(t)) return `Claude Code couldn’t use the microphone: ${t.slice(0, 200)} Check that a microphone is plugged in and that nothing else is holding it, then call again.`;
  if (/not logged in|log ?in|sign ?in|subscription|plan\b/i.test(t)) return `Claude Code wouldn’t start a call: ${t.slice(0, 200)}`;
  if (t) return started ? `The call ended: ${t.slice(0, 240)}` : `The call couldn’t start: ${t.slice(0, 240)}`;
  return started ? 'The call ended unexpectedly. Call again.' : 'The call couldn’t start. Check that Claude Code opens on this PC, then call again.';
}

// ---------- Claude Code's own record of the session ----------
/** Where Claude Code keeps a session's record: <its folder>/projects/<the folder's name>/<session>.jsonl. */
function sessionFile(session, env = process.env) {
  const root = path.join(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
  try {
    for (const d of fs.readdirSync(root)) {
      const f = path.join(root, d, `${session}.jsonl`);
      if (fs.existsSync(f)) return f;
    }
  } catch {}
  return '';
}
/** What was said in a session's record, in order, and what the session used. Lines it can't read are skipped. */
function readSession(file) {
  const said = [];
  let usage = null;
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { said, usage };
  }
  for (const line of text.split('\n')) {
    if (!line.includes('voice_call_talk') && !line.includes('cost-state')) continue;
    let j;
    try {
      j = JSON.parse(line);
    } catch {
      continue;
    }
    if (j.type === 'system' && j.subtype === 'voice_call_talk') {
      const m = /(?:^|\n)(User|Claude) \(voice\):\s*([\s\S]*)$/.exec(String(j.content || ''));
      if (m && m[2].trim()) said.push({ who: m[1] === 'User' ? 'user' : 'claude', text: m[2].trim() });
    } else if (j.type === 'cost-state' && j.modelUsage && typeof j.modelUsage === 'object') {
      usage = Object.entries(j.modelUsage).map(([model, u]) => ({ model, input: Number(u?.inputTokens) || 0, output: Number(u?.outputTokens) || 0, cacheRead: Number(u?.cacheReadInputTokens) || 0, cacheWrite: Number(u?.cacheCreationInputTokens) || 0 }));
    }
  }
  return { said, usage };
}

// ---------- One call ----------
const TIMES = { startMs: 90_000, answerMs: 6000, goneMs: 4000, hangMs: 3000, exitMs: 2500, keyMs: 70, typeMs: 400 };

/**
 * Close the hidden terminal: closing it ends Claude Code and everything Claude Code started in it.
 * (node-pty, before it closes a terminal on Windows, starts a helper program with this program's own file to list the
 * terminal's processes. Kea's installed program can't run as plain Node (scripts/fuses.cjs), so that would start a
 * second Kea. The list isn't needed: Windows ends a closed terminal's processes itself.)
 */
function close(term) {
  try {
    if (term._agent && typeof term._agent._getConsoleProcessList === 'function') term._agent._getConsoleProcessList = () => Promise.resolve([]);
    term.kill();
  } catch {}
  // (Hung up the moment it started, Windows' console can miss the kill: what is still running a moment later is
  // closed by its id, with whatever it started.)
  const pid = term && term.pid;
  if (!(pid > 0)) return;
  const t = setTimeout(() => {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    try {
      if (process.platform === 'win32') require('child_process').execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
      else process.kill(pid, 'SIGKILL');
    } catch {}
  }, 1500);
  t.unref?.();
}

/**
 * Start a call. o: { pty (node-pty), file, args, cwd, env, session, on(event), times? }.
 * Events: { type: 'state', state: { status, muted, prompt } }, { type: 'said', who, text },
 *         { type: 'end', error, said, usage, ms }   (once; error '' when the call was hung up or ended by itself)
 * → { state(), mute(), hangUp(), answer(id, yes), kill() }
 */
function createCall(o) {
  const T = { ...TIMES, ...(o.times || {}) };
  const screen = S.createScreen();
  const began = Date.now();
  const state = { status: 'connecting', muted: false, prompt: null };
  const said = [];
  let started = false; // the call's line has shown
  let done = false;
  let hanging = false;
  let menu = null; // the question on Claude Code's screen now
  let menuKey = '';
  let promptN = 0;
  let lastAnswer = '';
  let goneAt = 0;
  let failing = null; // `/voice call` answered with something that isn't a call: the wait before saying so
  const timers = new Set();
  const later = (fn, ms) => {
    const t = setTimeout(() => {
      timers.delete(t);
      fn();
    }, ms);
    timers.add(t);
    return t;
  };
  const emit = (ev) => {
    try {
      o.on(ev);
    } catch {}
  };
  let sent = '';
  const tell = () => {
    const now = JSON.stringify(state);
    if (now === sent) return;
    sent = now;
    emit({ type: 'state', state: { ...state, prompt: state.prompt ? { ...state.prompt } : null } });
  };

  let term;
  try {
    term = o.pty.spawn(o.file, o.args, { name: 'xterm-256color', cols: screen.cols, rows: screen.rows, cwd: o.cwd, env: o.env });
  } catch (e) {
    screen.dispose();
    later(() => emit({ type: 'end', error: `Claude Code couldn’t start: ${String(e?.message || e)}`, said: [], usage: null, ms: 0 }), 0);
    return { state: () => ({ status: 'ended', muted: false, prompt: null }), mute() {}, hangUp() {}, answer() {}, kill() {} };
  }
  const write = (s) => {
    try {
      if (!done) term.write(s);
    } catch {}
  };
  /** Keys one after another, with a moment between (Claude Code reads a burst as pasted text). */
  const press = (keys, gap = T.keyMs) => keys.forEach((k, i) => later(() => write(k), i * gap));

  /** A command typed into Claude Code: its words, then Enter a moment later (at once, Enter picks from its list of commands). */
  const type = (cmd) => {
    write(cmd);
    later(() => write('\r'), T.typeMs);
  };

  function finish(error) {
    if (done) return;
    done = true;
    for (const t of timers) clearTimeout(t);
    timers.clear();
    close(term);
    // (Claude Code's own record has every line whole; the screen's lines stand in when there is none.)
    const rec = o.session ? readSession(sessionFile(o.session, o.env)) : { said: [], usage: null };
    state.status = 'ended';
    state.prompt = null;
    try {
      screen.dispose();
    } catch {}
    emit({ type: 'end', error: error || '', said: rec.said.length ? rec.said : said.slice(), usage: rec.usage, ms: Date.now() - began });
  }

  function look() {
    if (done) return;
    const r = screen.read();
    if (r.answers.length) lastAnswer = r.answers[r.answers.length - 1];
    for (const line of r.said.slice(said.length)) {
      said.push(line);
      emit({ type: 'said', ...line });
    }
    // A question on the screen: Kea answers "trust this folder" itself; anything else is the person's.
    const key = r.menu ? JSON.stringify([r.menu.text, r.menu.options.map((x) => x.label)]) : '';
    menu = r.menu;
    if (key !== menuKey) {
      menuKey = key;
      state.prompt = null;
      if (r.menu) {
        const kind = S.kindOf(r.menu);
        const yes = S.yesOf(r.menu);
        if (kind === 'trust' && yes >= 0) press(S.keysFor(r.menu, yes));
        else state.prompt = { id: `p${++promptN}`, kind, text: r.menu.text.slice(0, 600), options: r.menu.options.map((x) => x.label.slice(0, 120)) };
      }
    }
    if (r.onCall) {
      started = true;
      goneAt = 0;
      if (r.status) state.status = r.status;
      state.muted = r.muted;
      // (Claude Code names a state Kea doesn't know, and it reads like a failure: the call is over.)
      if (!r.status && /fail|error|unavailable|denied|lost|disconnected/i.test(r.word)) return finish(explain(r.word, true));
    } else if (started && !r.menu) {
      // The call's line is gone: hung up, or it ended by itself.
      if (/^Ended the call/i.test(lastAnswer)) return finish('');
      if (!goneAt) {
        goneAt = Date.now();
        later(look, T.goneMs + 50);
      } else if (Date.now() - goneAt >= T.goneMs) return finish(hanging ? '' : explain(/^Started a call/i.test(lastAnswer) ? '' : lastAnswer, true));
    } else if (!started && lastAnswer && !/^Started a call/i.test(lastAnswer) && !failing) {
      // `/voice call` answered with something else: why it can't. (A moment more, in case the call's line follows.)
      failing = later(() => !started && finish(explain(lastAnswer, false)), T.answerMs);
    }
    tell();
  }
  let chain = Promise.resolve();
  let pending = false;
  term.onData((d) => {
    chain = chain.then(() => screen.write(d)).then(() => {
      if (pending) return;
      pending = true;
      later(() => {
        pending = false;
        look();
      }, 40);
    });
  });
  term.onExit(() => {
    // (Everything it wrote is on the screen before the end is judged.)
    chain.then(() => {
      if (done) return;
      const r = screen.read();
      if (r.answers.length) lastAnswer = r.answers[r.answers.length - 1];
      const clean = hanging || /^Ended the call/i.test(lastAnswer);
      finish(clean ? '' : explain(/^Started a call/i.test(lastAnswer) ? '' : lastAnswer, started));
    });
  });
  later(() => !started && finish(explain(lastAnswer && !/^Started a call/i.test(lastAnswer) ? lastAnswer : 'Claude Code didn’t start the call in time.', false)), T.startMs);
  tell();

  return {
    state: () => ({ ...state }),
    said: () => said.slice(),
    /** The microphone off or on again (Claude Code's own `/voice mute` and `/voice unmute`). What its screen says next is what shows. */
    mute() {
      if (started && !done && !hanging) type(state.muted ? '/voice unmute' : '/voice mute');
    },
    /** Answer the question on the screen: yes (true), no (false), or one of its answers by place. */
    answer(id, how) {
      if (done || !menu || !state.prompt || state.prompt.id !== id) return false;
      const at = typeof how === 'number' ? how : how ? S.yesOf(menu) : S.noOf(menu);
      if (at >= 0 && at < menu.options.length) press(S.keysFor(menu, at));
      else if (how === false) write('\x1b');
      else return false;
      state.prompt = null;
      tell();
      return true;
    },
    /** End the call: Claude Code's own hang-up, and the program closed whatever it answers. */
    hangUp() {
      if (done || hanging) return;
      hanging = true;
      if (!started) return finish('');
      type('/voice hangup');
      later(() => !done && press(['\x18', 'h']), T.hangMs);
      later(() => finish(''), T.hangMs + T.exitMs);
    },
    kill: () => finish('')
  };
}

module.exports = { createCall, notReady, explain, readSession, sessionFile, MIN_VERSION, TIMES };
