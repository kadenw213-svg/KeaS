// A call with Claude (electron/core/voice/call.cjs, callScreen.cjs, index.cjs; docs/contracts/stage19.md). No real
// call, no microphone and no AI: a stand-in for Claude Code (fakeCall.cjs) draws the call's screens in a real hidden
// terminal (node-pty), the way Claude Code draws them, and answers the keys Kea presses.
import { test, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const S = require('../../electron/core/voice/callScreen.cjs');
const C = require('../../electron/core/voice/call.cjs');
const pty = require('node-pty');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kea-call-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));
const FAKE = path.join(here, 'fakeCall.cjs');
const until = async (fn, what, ms = 15000) => {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
};
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

let n = 0;
// Every call a test starts is shut down after it, pass or fail: a failed check must never leave a terminal open,
// because an open terminal keeps this file (and the whole test run) from ever finishing.
const live = [];
afterEach(() => {
  for (const c of live.splice(0)) {
    try {
      c.call.kill();
    } catch {}
  }
});
/** A call on the stand-in. → what happened: every state, what was said, the end, and the stand-in's own log. */
function call(env = {}, o = {}) {
  const dir = path.join(scratch, `run${++n}`);
  const work = path.join(dir, 'work');
  fs.mkdirSync(work, { recursive: true });
  const log = path.join(dir, 'log.txt');
  const seen = { states: [], said: [], end: null, log: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : []), pids: [] };
  const spawn = (...a) => {
    const p = pty.spawn(...a);
    seen.pids.push(p.pid);
    return p;
  };
  seen.call = C.createCall({
    pty: { spawn },
    file: process.execPath,
    args: [FAKE, '/voice call', '--session-id', '11111111-2222-4333-8444-555555555555'],
    cwd: work,
    env: { ...process.env, CLAUDE_CONFIG_DIR: path.join(dir, 'claude'), FAKE_CALL_LOG: log, FAKE_CALL_STEP_MS: '60', ...env },
    session: '11111111-2222-4333-8444-555555555555',
    times: { typeMs: 80, hangMs: 1500, exitMs: 800, goneMs: 600, answerMs: 500, ...(o.times || {}) },
    on(ev) {
      if (ev.type === 'state') seen.states.push(ev.state);
      else if (ev.type === 'said') seen.said.push([ev.who, ev.text]);
      else seen.end = ev;
    }
  });
  live.push(seen);
  return seen;
}

// ---------- Reading the screen ----------
const HINT = 'ctrl+x m to mute · ctrl+x h to hang up';

test('the call’s line says what the call is doing, and whether the microphone is muted', () => {
  const at = (line) => S.read(['❯ ', '────', `  ${line}`]);
  assert.deepEqual([at(`… Call · connecting… · ${HINT}`).status, at(`✔ Call · listening · ${HINT}`).status, at(`✔ Call · thinking · ${HINT}`).status, at(`✔ Call · speaking · ${HINT}`).status], ['connecting', 'listening', 'thinking', 'speaking']);
  assert.equal(at(`✔ Call · listening · ${HINT}`).muted, false);
  assert.equal(at('✔ Call · listening · ctrl+x m to unmute · ctrl+x h to hang up').muted, true);
  assert.equal(at('✔ Call · muted · ctrl+x m to unmute · ctrl+x h to hang up').status, 'listening');
  // (A word Kea doesn't know: the call is on, and what it was doing stays.)
  const odd = at(`✔ Call · reticulating · ${HINT}`);
  assert.deepEqual([odd.onCall, odd.status, odd.word], [true, '', 'reticulating']);
  assert.equal(S.read(['❯ ', '  ⏸ manual mode on']).onCall, false);
  // (Only the part that shows now counts: an old line further up is history.)
  assert.equal(S.read([`  ✔ Call · speaking · ${HINT}`, 'more', `  ✔ Call · listening · ${HINT}`], 1).status, 'listening');
  assert.equal(S.read([`  ✔ Call · speaking · ${HINT}`, 'more', 'and more'], 1).onCall, false);
});

test('what was said and what a command answered are read from every line', () => {
  const r = S.read(['❯ /voice call', '  ⎿  Started a call with Claude.', 'User (voice): Open a tab.', '✢ Orbiting…', '  ⎿  Tip: alt+v to paste images', 'Claude (voice): Opening it now.', '  ⎿  Ended the call.']);
  assert.deepEqual(r.said, [{ who: 'user', text: 'Open a tab.' }, { who: 'claude', text: 'Opening it now.' }]);
  assert.deepEqual(r.answers, ['Started a call with Claude.', 'Ended the call.'], 'a tip is not an answer');
});

test('a question on the screen: its words, its answers and where the arrow is; the message box and a list are not one', () => {
  const trust = S.read(['────', ' Trust this folder?', ' C:\\Projects\\Media', ' Files here can run code without asking. Learn more', ' ❯ No, exit', '   Yes, I trust this folder', ' enter to confirm · esc to cancel']).menu;
  assert.deepEqual(trust.options, [{ label: 'No, exit', picked: true }, { label: 'Yes, I trust this folder', picked: false }]);
  assert.equal(S.kindOf(trust), 'trust');
  assert.equal(S.yesOf(trust), 1);
  assert.deepEqual(S.keysFor(trust, 1), ['\x1b[B', '\r'], 'down to "Yes", then Enter: Enter alone would be "No, exit"');
  const perm = S.read(['────', ' Bash command', '   git push', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. Yes, and don’t ask again for git push', '   3. No, and tell Claude what to do differently (esc)']).menu;
  assert.equal(S.kindOf(perm), 'permission');
  assert.deepEqual(perm.options.map((o) => o.label), ['Yes', 'Yes, and don’t ask again for git push', 'No, and tell Claude what to do differently (esc)']);
  assert.match(perm.text, /Bash command\n\s*git push\nDo you want to proceed\?/);
  assert.deepEqual([S.yesOf(perm), S.noOf(perm)], [0, 2], '"yes, and don’t ask again" is never Kea’s yes');
  assert.deepEqual(S.keysFor(perm, 0), ['\r']);
  assert.deepEqual(S.keysFor(perm, 2), ['\x1b[B', '\x1b[B', '\r']);
  const moved = S.read([' Do you want to proceed?', '   1. Yes', ' ❯ 2. No']).menu;
  assert.deepEqual(S.keysFor(moved, 0), ['\x1b[A', '\r']);
  // (The message box has an arrow too, and a command's echo has its answer under it.)
  assert.equal(S.read(['────', '❯ Try "refactor <filepath>"', '────', '  ⏸ manual mode on']).menu, null);
  assert.equal(S.read(['❯ /voice call', '  ⎿  Started a call with Claude.', '', '────', '❯ ', '────']).menu, null);
  assert.equal(S.read(['Claude (voice): Here is the plan:', '  1. Open the site', '  2. Sign in']).menu, null, 'a numbered list Claude wrote has no arrow');
  const other = S.read([' New MCP server found in .mcp.json: notes', ' ❯ 1. Use this MCP server', '   2. Continue without it']).menu;
  assert.equal(S.kindOf(other), 'other');
});

test('the terminal draws what changed: "spea" written over "thin" reads as speaking', async () => {
  const screen = S.createScreen();
  await screen.write(`  ✔ Call · thinking · ${HINT}`);
  assert.equal(screen.read().status, 'thinking');
  await screen.write('\x1b[12Gspea');
  assert.equal(screen.read().status, 'speaking');
  screen.dispose();
});

// ---------- A whole call, on the stand-in ----------
test('a call: trusted, connecting, listening, what was said, a permission prompt answered, mute, hang up, and nothing left running', async () => {
  const c = call();
  // "Trust this folder?" is answered yes by Kea itself (the arrow starts on "No, exit"); it is never shown as a question.
  await until(() => c.states.some((s) => s.status === 'listening'), 'the call to be listening');
  assert.ok(c.log().includes('trust yes'));
  assert.ok(!c.states.some((s) => s.prompt && s.prompt.kind === 'trust'));
  assert.equal(c.states[0].status, 'connecting');
  // The permission prompt Claude Code put on its screen reaches Kea as a question, with what it is about.
  const asked = await until(() => c.call.state().prompt, 'the permission prompt');
  assert.equal(asked.kind, 'permission');
  assert.match(asked.text, /Gmail - send_message\(to: "dana@example\.com"\)/);
  assert.match(asked.text, /Do you want to proceed\?/);
  assert.deepEqual(c.said.slice(0, 3), [['user', 'Open Instagram and log in.'], ['claude', 'Opening Instagram now.'], ['user', 'Then email Dana the notes.']]);
  const words = c.states.map((s) => s.status);
  // (Connecting and listening last until something happens; thinking and speaking can be drawn over within a moment on
  // a busy PC, so one of them is enough here. Reading each word is checked on its own above.)
  for (const w of ['connecting', 'listening']) assert.ok(words.includes(w), `${w} was shown (${[...new Set(words)]})`);
  assert.ok(words.includes('thinking') || words.includes('speaking'), `thinking or speaking was shown (${[...new Set(words)]})`);
  // Allow: Kea presses "Yes" (never "yes, and don't ask again").
  assert.equal(c.call.answer('nope', true), false, 'an answer to a question that isn’t on the screen does nothing');
  assert.equal(c.call.answer(asked.id, true), true);
  await until(() => c.log().includes('permission yes'), 'the answer to reach Claude Code');
  await until(() => c.log().includes('idle'), 'the call to listen again');
  await until(() => c.call.state().status === 'listening' && !c.call.state().prompt, 'listening again');
  // Mute and unmute are Claude Code's own commands; what its screen says is what Kea shows.
  c.call.mute();
  await until(() => c.call.state().muted, 'muted');
  assert.ok(c.log().includes('typed /voice mute'));
  c.call.mute();
  await until(() => !c.call.state().muted, 'unmuted');
  assert.ok(c.log().includes('typed /voice unmute'));
  // Hang up: Claude Code's own command, then the program is closed.
  c.call.hangUp();
  const end = await until(() => c.end, 'the end of the call');
  assert.equal(end.error, '');
  assert.ok(c.log().includes('typed /voice hangup') && c.log().includes('hung up'));
  // What was said is taken from Claude Code's own record of the session: every line whole (the screen had one line of this answer).
  assert.deepEqual(end.said, [
    { who: 'user', text: 'Open Instagram and log in.' },
    { who: 'claude', text: 'Opening Instagram now.\nI’ll tell you when you are signed in.' },
    { who: 'user', text: 'Then email Dana the notes.' },
    { who: 'claude', text: 'Sent.' }
  ]);
  assert.equal(c.call.state().status, 'ended');
  await until(() => !alive(c.pids[0]), 'the program to be gone');
  // (Nothing more is sent once it has ended.)
  const count = c.states.length;
  c.call.mute();
  c.call.hangUp();
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(c.states.length, count);
});

test('Don’t: Kea picks "No", and Claude Code hears it', async () => {
  const c = call();
  const asked = await until(() => c.call.state().prompt, 'the permission prompt');
  assert.equal(c.call.answer(asked.id, false), true);
  await until(() => c.log().includes('permission no'), 'the answer');
  assert.ok(!c.log().includes('permission always'));
  await until(() => c.said.some(([, t]) => /won’t send/.test(t)), 'what Claude said next');
  c.call.kill();
  await until(() => c.end, 'the end');
  await until(() => !alive(c.pids[0]), 'the program to be gone');
});

test('with no record of the session, what was said is what the screen showed', async () => {
  const c = call({ FAKE_CALL_RECORD: '0', FAKE_CALL_TRUST: '0' });
  const asked = await until(() => c.call.state().prompt, 'the permission prompt');
  c.call.answer(asked.id, true);
  await until(() => c.log().includes('idle'), 'idle');
  c.call.hangUp();
  const end = await until(() => c.end, 'the end');
  assert.deepEqual(end.said.map((l) => l.text), ['Open Instagram and log in.', 'Opening Instagram now.', 'Then email Dana the notes.', 'Sent.']);
});

test('a call that can’t start, or drops, ends with words the person can act on', async () => {
  const old = call({ FAKE_CALL_MODE: 'old' });
  assert.match((await until(() => old.end, 'the end')).error, /no voice calls yet\. Update it to 2\.1\.358 or newer/);
  const mic = call({ FAKE_CALL_MODE: 'nomic' });
  assert.match((await until(() => mic.end, 'the end')).error, /^Claude Code couldn’t use the microphone: .*no microphone was found.*call again\.$/);
  const drop = call({ FAKE_CALL_MODE: 'drop' });
  assert.equal((await until(() => drop.end, 'the end')).error, 'The call ended unexpectedly. Call again.');
  for (const c of [old, mic, drop]) await until(() => !alive(c.pids[0]), 'the program to be gone');
  // (A program that can't be started at all.)
  let end = null;
  C.createCall({ pty: { spawn: () => { throw new Error('File not found'); } }, file: 'nope', args: [], cwd: scratch, env: {}, on: (ev) => ev.type === 'end' && (end = ev) });
  assert.match((await until(() => end, 'the end')).error, /^Claude Code couldn’t start: File not found/);
  // (One that never opens the call.)
  const slow = call({ FAKE_CALL_MODE: 'quiet', FAKE_CALL_STEP_MS: '60000', FAKE_CALL_TRUST: '0' }, { times: { startMs: 700 } });
  assert.match((await until(() => slow.end, 'the end')).error, /^The call couldn’t start: Claude Code didn’t start the call in time\./);
  await until(() => !alive(slow.pids[0]), 'the program to be gone');
});

test('hanging up while it is still connecting just closes it', async () => {
  const c = call({ FAKE_CALL_STEP_MS: '60000', FAKE_CALL_TRUST: '0' });
  c.call.hangUp();
  assert.equal((await until(() => c.end, 'the end')).error, '');
  await until(() => !alive(c.pids[0]), 'the program to be gone');
});

test('what a call needs, in one line', () => {
  const ok = { installed: true, loggedIn: true, method: 'claude.ai', version: '2.1.358' };
  assert.equal(C.notReady(ok), '');
  assert.equal(C.notReady({ ...ok, version: '2.3.0' }), '');
  assert.equal(C.notReady({ ...ok, version: '' }), '', 'a version it can’t read is tried');
  assert.match(C.notReady({ installed: false }), /^A call needs Claude Code\./);
  assert.match(C.notReady({ installed: true, loggedIn: false }), /^A call needs your Claude plan\./);
  assert.match(C.notReady({ ...ok, method: 'api_key' }), /needs a Claude plan \(Pro or Max\)/);
  assert.match(C.notReady({ ...ok, version: '2.1.99' }), /needs Claude Code 2\.1\.358 or newer, and this PC has 2\.1\.99\. Update it/);
  assert.match(C.notReady({ ...ok, version: '2.0.400' }), /2\.0\.400/);
});

// ---------- The call's command line is the chat's, and the whole thing in the main process ----------
const electron = require('../worker/electronStub.cjs');
electron._paths.userData = path.join(scratch, 'profile');
fs.mkdirSync(electron._paths.userData, { recursive: true });
const plan = require('../../electron/core/engine/claudeCodeEngine.cjs');
const chrome = require('../../electron/core/connect/claudeChrome.cjs');
const optionOf = (args, flag) => args[args.indexOf(flag) + 1];

test('a call’s command line is a chat turn’s, opened with /voice call: same tools, same instructions, its questions on its own screen', () => {
  const folder = path.join(scratch, 'project');
  fs.mkdirSync(folder, { recursive: true });
  const spec = { chat: 'call:abc12345', cwd: folder, system: 'KEA’S INSTRUCTIONS', web: true, tools: 'all', model: 'claude-opus-5-5', effort: 'medium', session: '11111111-2222-4333-8444-555555555555' };
  const turn = plan.planArgs(spec, '{"mcpServers":{}}', true, false);
  const call = plan.planArgs(spec, '{"mcpServers":{}}', true, false, true);
  assert.equal(call[0], '/voice call', 'the command comes before every option');
  for (const flag of ['-p', '--input-format', '--output-format', '--permission-prompt-tool', '--system-prompt']) assert.ok(!call.includes(flag), `${flag} is a turn’s`);
  // Everything else is the turn's own, option for option.
  for (const flag of ['--mcp-config', '--tools', '--allowedTools', '--permission-mode', '--setting-sources', '--settings', '--model', '--effort']) assert.equal(optionOf(call, flag), optionOf(turn, flag), flag);
  assert.ok(call.includes('--restricted') && turn.includes('--restricted'));
  assert.ok(!call.includes('--strict-mcp-config'), 'the person’s connectors come along');
  assert.match(optionOf(call, '--allowedTools'), /^mcp__kea,/);
  // (Then the lines a project's folder adds, as a chat's turn there gets them: engine/sessionRules.cjs.)
  assert.match(optionOf(call, '--append-system-prompt'), /^KEA’S INSTRUCTIONS\n\nWorking in this project’s folder:\n/, 'added to Claude Code’s own instructions, which its call needs');
  assert.equal(optionOf(call, '--session-id'), spec.session);
  assert.ok(!turn.includes('--session-id'));
  // Their own Chrome, when they turned it on: the server and the rule that makes its tools ask.
  const withChrome = plan.planArgs(spec, '{}', false, true, true);
  assert.ok(withChrome.includes('--chrome') && withChrome.includes('--strict-mcp-config'));
  assert.deepEqual(JSON.parse(optionOf(withChrome, '--settings')).permissions.ask, JSON.parse(chrome.GATE[1]).permissions.ask);
  assert.ok(optionOf(withChrome, '--append-system-prompt').endsWith(chrome.SYSTEM));
  assert.ok(!call.includes('--chrome'));
  // Long instructions go in a file (Windows' command-line limit), as a turn's do.
  const long = plan.planArgs({ ...spec, system: 'x'.repeat(9000) }, '{}', false, false, true);
  assert.ok(fs.readFileSync(optionOf(long, '--append-system-prompt-file'), 'utf8').startsWith('xxx'));
  // No folder: nothing of Claude Code's own that changes files, and what isn't allowed asks.
  const bare = plan.planArgs({ ...spec, cwd: '' }, '{}', false, false, true);
  assert.ok(!bare.includes('--restricted'));
  assert.equal(optionOf(bare, '--permission-mode'), 'default');
});

test('in the main process: the call gets Kea’s tool server and the chat’s command line; it has go_to with nothing in front; what the person said reaches the gate; no chat is made', async () => {
  const folder = path.join(scratch, 'media');
  fs.mkdirSync(folder, { recursive: true });
  const log = path.join(scratch, 'main-log.txt');
  Object.assign(process.env, { KEA_CALL_CLAUDE: JSON.stringify([process.execPath, FAKE]), FAKE_CALL_LOG: log, FAKE_CALL_STEP_MS: '60', CLAUDE_CONFIG_DIR: path.join(scratch, 'main-claude') });
  const voice = require('../../electron/core/voice/index.cjs');
  const tools = require('../../electron/core/tools/index.cjs');
  const chats = require('../../electron/core/chats/index.cjs');
  const T = voice._test;
  // (Kea's window is a stand-in that keeps what it is sent. It offers no tools of its own: a call started on one of
  // Kea's screens, with no file in front.)
  const sent = [];
  T.setWindow(() => ({ isDestroyed: () => false, webContents: { id: 1, send: (channel, m) => channel === 'voice:call' && sent.push(m) } }));
  tools._test.addBuiltins();
  tools.windowHost.request = async (kind) => (kind === 'list' ? { tools: [] } : {});
  assert.deepEqual(await T.start({ chat: 'nope' }), { ok: false, error: 'That isn’t a call.' });
  const chat = 'call:test1234abcd';
  assert.deepEqual(await T.start({ chat, project: 'Media', cwd: folder, system: 'KEA’S INSTRUCTIONS', model: 'claude-opus-5-5', effort: 'medium' }), { ok: true });
  assert.deepEqual(await T.start({ chat: 'call:another12345', project: '', system: '' }), { ok: false, error: 'A call is already on.' }, 'one call at a time');
  assert.equal(T.state().status, 'connecting');
  const asked = await until(() => T.state().prompt, 'the permission prompt');
  // The command line the program got: the chat's, through a real terminal (quotes and all).
  const argv = JSON.parse(fs.readFileSync(log, 'utf8').split('\n').find((l) => l.startsWith('argv ')).slice(5));
  assert.equal(argv[0], '/voice call');
  const mcp = JSON.parse(optionOf(argv, '--mcp-config'));
  assert.match(mcp.mcpServers.kea.url, /^http:\/\/127\.0\.0\.1:\d+\//);
  assert.match(mcp.mcpServers.kea.headers.Authorization, /^Bearer [0-9a-f]{48}$/);
  // What that address offers the call, asked the way Claude Code asks: "take me to" by description (go_to, kept
  // loaded), Kea's browser, and the search for the rest; never a question card (a call asks out loud).
  const offered = (await (await fetch(mcp.mcpServers.kea.url, { method: 'POST', headers: { ...mcp.mcpServers.kea.headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })).json()).result.tools;
  const goTo = offered.find((t) => t.name === 'go_to');
  assert.deepEqual([goTo.inputSchema.required, goTo._meta, goTo.annotations.readOnlyHint], [['what'], { 'anthropic/alwaysLoad': true }, true]);
  for (const name of ['find_tools', 'use_tool', 'browser_open', 'browser_read', 'browser_sign_in']) assert.ok(offered.some((t) => t.name === name), name);
  assert.ok(!offered.some((t) => t.name === 'ask_person'));
  assert.ok(optionOf(argv, '--allowedTools').split(',').includes('mcp__kea'), 'and the command line allows Kea’s tools');
  assert.match(optionOf(argv, '--append-system-prompt'), /^KEA’S INSTRUCTIONS\n\nWorking in this project’s folder:\n/);
  // (One --settings: the gate's rule, and the hard rules every run in a folder gets.)
  const settings = JSON.parse(optionOf(argv, '--settings'));
  assert.deepEqual(settings.permissions.ask, ['mcp__claude-in-chrome']);
  assert.ok(settings.permissions.deny.includes('Read(**/.env)') && !settings.hooks, 'no check in this project: nothing posts to Kea');
  assert.ok(argv.includes('--restricted') && !argv.includes('-p'));
  assert.equal(fs.readFileSync(log, 'utf8').split('\n').find((l) => l.startsWith('cwd ')).slice(4).toLowerCase(), fs.realpathSync(folder).toLowerCase(), 'it runs in the project’s folder');
  // What the person said out loud is their own message for the gate; and the call counts as having read the web.
  assert.equal(tools.said(chat), 'Then email Dana the notes.');
  assert.deepEqual(tools.gate.outsideRead(chat), ['web']);
  T.current().call.answer(asked.id, true);
  await until(() => fs.readFileSync(log, 'utf8').includes('\nidle'), 'idle');
  T.toggle();
  await until(() => !T.current(), 'the call to end');
  assert.equal(T.state().status, 'off');
  assert.equal(tools.said(chat), '');
  assert.deepEqual(tools.gate.outsideRead(chat), []);
  // A call makes no chat: nothing is saved to the project's chats or to Home's.
  assert.deepEqual([chats.op('list', { project: 'Media' }), chats.op('list', { limit: 500 })], [[], []]);
  // What was said goes to Kea's window once, for the chat beside the file that was in front; `kept` is gone.
  assert.deepEqual(sent.filter((m) => m.type === 'ended').map((m) => [Object.keys(m).sort().join(), m.said.map((l) => l.who).join()]), [['chat,error,said,tab,type', 'user,claude,user,claude']]);
  // (Hanging up when there is no call starts one in Kea's window, which isn't there in this test: nothing happens.)
  T.toggle();
  assert.equal(T.current(), null);
  delete process.env.KEA_CALL_CLAUDE;
  require('../../electron/core/tools/server.cjs').stop();
});

// ---------- The old talk mode is gone ----------
test('the talk mode this replaced is gone: no reading aloud, no hold-to-talk key, no spoken messages into a chat', () => {
  const has = (f) => fs.existsSync(path.join(root, f));
  const text = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  assert.ok(!has('src/core/voice/talk.ts'));
  assert.ok(!/spoken|spokenHint/.test(text('src/lib/assistant.ts')));
  assert.ok(!/spokenHint|forSpeech|talkCommand|HOLD_KEYS/.test(text('src/core/voice/text.ts')));
  assert.ok(!/hold|tts/i.test(text('src/core/voice/index.ts')));
  assert.ok(!/createKeys|Space/.test(text('electron/core/voice/hotkey.cjs')));
  for (const key of ['voice.to', 'voice.hotkey', 'voice.speak', 'voice.wake']) assert.ok(!text('src/core/settings/sections/voice.ts').includes(`'${key}'`), key);
  // (Voice typing stays: the microphone and the speech model on this PC, and typing where the cursor is.)
  assert.ok(has('src/core/voice/engine.ts') && has('src/core/voice/typing.ts'));
});
