// The person's own Chrome through the Claude in Chrome extension (electron/core/connect/claudeChrome.cjs), on their
// own Claude plan: off unless they turn it on; a chat's run then gets Claude Code's --chrome, and every one of the
// extension's tools is asked of Kea's one gate (claudeCodeEngine.cjs planArgs, tools/gate.cjs foreign).
// What Claude Code itself does with these flags was checked for real on 2.1.358 (docs/contracts/realbrowser.md).
//   node --test test/ownai/claudeChrome.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const electron = require('../worker/electronStub.cjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kea-chrome-test-'));
electron._paths.userData = dir;
electron._paths.appData = dir;
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const chrome = require('../../electron/core/connect/claudeChrome.cjs');
const C = require('../../electron/core/connect/claudeConnectors.cjs');
const settings = require('../../electron/core/settings.cjs');
const plan = require('../../electron/core/engine/claudeCodeEngine.cjs');
const { createGate } = require('../../electron/core/tools/gate.cjs');
const { askSentence } = await import('../../src/core/tools/askWords.ts');

const TOOLS = 'browser_batch computer file_upload find form_input get_page_text gif_creator javascript_tool list_connected_browsers navigate read_console_messages read_network_requests read_page resize_window select_browser switch_browser tabs_close_mcp tabs_context_mcp tabs_create_mcp upload_image'.split(' ');
const flag = (args, name) => args[args.indexOf(name) + 1];

test('off unless the person turns it on, and then only in a chat they are in', () => {
  settings.set({ 'assistant.claudeChrome': null });
  assert.equal(chrome.enabled(), false);
  settings.set({ 'assistant.claudeChrome': true });
  assert.equal(chrome.enabled(), true);
  settings.set({ 'assistant.claudeChrome': null });
  assert.equal(chrome.usesChrome({ chat: 'tab-1' }, false), false, 'the setting is off');
  assert.equal(chrome.usesChrome({ chat: 'tab-1' }, true), true);
  assert.equal(chrome.usesChrome({ chat: 'job:7' }, true), false, 'never a background job');
  assert.equal(chrome.usesChrome({ chat: 'pipeline:1:2', tools: 'own' }, true), false, 'never a pipeline’s step');
  assert.equal(chrome.usesChrome({ chat: 'grade:t1', tools: 'none' }, true), false);
  assert.equal(chrome.usesChrome({}, true), false, 'never a run with no chat');
});

test('launch flags: --chrome, a rule that makes every one of its tools ask, and the asking goes to Kea’s permission tool', () => {
  const on = plan.planArgs({ system: 'Kea’s guidelines', chat: 'tab-1' }, '{}', false, true);
  assert.ok(on.includes('--chrome'));
  assert.deepEqual(JSON.parse(flag(on, '--settings')), { permissions: { ask: ['mcp__claude-in-chrome'] } });
  assert.equal(flag(on, '--permission-mode'), 'default', 'not dontAsk: an asked tool would just be refused');
  assert.equal(flag(on, '--permission-prompt-tool'), 'mcp__kea__kea_permission');
  assert.ok(on.includes('--strict-mcp-config'), 'their own connectors stay out when those are off');
  assert.equal(flag(on, '--allowedTools'), 'mcp__kea', 'nothing of the extension’s is allowed ahead');
  const system = flag(on, '--system-prompt');
  assert.ok(system.startsWith('Kea’s guidelines\n\n'));
  assert.match(system, /Install the Claude in Chrome extension from claude\.ai\/chrome, sign in to it with the same Claude account, then ask me again\./);
  assert.match(system, /never buy or pay for anything/);
  // Off: the command line is what it was.
  const off = plan.planArgs({ system: 'Kea’s guidelines', chat: 'tab-1' }, '{}', false);
  assert.ok(!off.includes('--chrome'));
  // (Off, the run still sends Chrome's tools to Kea's gate, in case the person's Claude Code turns them on by itself.)
  assert.equal(off[off.indexOf('--settings') + 1], JSON.stringify({ permissions: { ask: ['mcp__claude-in-chrome'] } }));
  assert.equal(flag(off, '--permission-mode'), 'dontAsk');
  assert.equal(flag(off, '--system-prompt'), 'Kea’s guidelines');
});

test('the gate: looking and ordinary work in a page run; putting a file on a site asks the person in the chat', async () => {
  const asked = [];
  const gate = createGate({ ask: async (q) => (asked.push(askSentence(q)), false) });
  const ask = (name) => gate.foreign({ tool: `mcp__claude-in-chrome__${name}`, input: {}, chat: 'tab-1', cwd: '', off: [], rules: { allow: [], deny: [] } }).then((r) => r.behavior);
  const out = {};
  for (const t of TOOLS) out[t] = await ask(t);
  assert.deepEqual(Object.keys(out).filter((t) => out[t] === 'deny'), ['file_upload', 'upload_image']);
  assert.deepEqual(asked, ['Kea wants to use your Chrome: file upload. Allow it?', 'Kea wants to use your Chrome: upload image. Allow it?']);
  for (const t of ['find', 'read_page', 'read_console_messages', 'tabs_context_mcp']) assert.equal(chrome.effectOf(`mcp__claude-in-chrome__${t}`), 'read', t);
  for (const t of ['navigate', 'computer', 'form_input', 'javascript_tool', 'tabs_close_mcp']) assert.equal(chrome.effectOf(`mcp__claude-in-chrome__${t}`), 'write-external', t);
  assert.equal(chrome.effectOf('mcp__claude_ai_Gmail__send_message'), null, 'only the extension’s own tools');
  assert.equal(chrome.effectOf('mcp__claude-in-chrome-two__navigate'), null);
});

test('a step that used their Chrome has read the web: the password store and sign-in codes are closed to it', async () => {
  const gate = createGate({ ask: async () => true });
  const call = (tool) => gate.foreign({ tool, input: {}, chat: 'tab-2', cwd: '', off: [], rules: { allow: [], deny: [] } });
  assert.equal((await call('mcp__vault__get_password')).behavior, 'allow', 'before: an ordinary connector tool');
  assert.equal((await call('mcp__claude-in-chrome__navigate')).behavior, 'allow');
  assert.deepEqual(gate.outsideRead('tab-2'), ['web']);
  const after = await call('mcp__vault__get_password');
  assert.equal(after.behavior, 'deny');
  assert.match(after.message, /this step has read a web page/);
  assert.equal((await call('mcp__claude-in-chrome__read_console_messages')).behavior, 'allow', 'its own tools go on working');
});

test('Claude Code’s Chrome server is not one of the person’s connectors: not kept, so no later run waits for it', () => {
  const kept = C.fromInit({ type: 'system', subtype: 'init', mcp_servers: [{ name: 'kea', status: 'connected' }, { name: 'claude-in-chrome', status: 'connected' }, { name: 'claude.ai Gmail', status: 'connected' }] });
  assert.deepEqual(kept.servers.map((s) => s.name), ['claude.ai Gmail']);
  assert.equal(C.label('mcp__claude-in-chrome__tabs_create_mcp'), 'Your Chrome: tabs create');
  assert.equal(C.label('mcp__claude_ai_Gmail__search_threads'), 'Gmail: search threads');
});
