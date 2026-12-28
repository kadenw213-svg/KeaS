// Project sessions (2026-12-11): a Claude Code session opened from a project gets Kea's project tools (one more MCP
// server, "kea_project", scoped to the folder by its token), a short brief added to its system prompt, and, when the
// person agreed in Kea's dialog, "Trusted for normal work": Kea answers the permission prompts of the listed kinds by
// itself and writes each one in the log; everything else still goes to the person. Claude Code is never started with
// its permission checks skipped. A stand-in Claude Code (fakeCli.cjs), a stand-in window; no AI.
//   node --test test/sessions/project.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const electron = require('../worker/electronStub.cjs');
const scratch = fs.mkdtempSync(path.join(process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'KeaBuild') : os.tmpdir(), 'kea-project-session-'));
electron._paths.userData = scratch;
const trust = require('../../electron/sessions/trust.cjs');
const cli = require('../../electron/core/engine/cli.cjs');
const P = require('../../electron/sessions/projects.cjs');
const { Sessions } = require('../../electron/sessions/live.cjs');
const FAKE = path.join(here, 'fakeCli.cjs');
const LOG = path.join(scratch, 'args.log');
const folder = path.join(scratch, 'Cooking');
const outside = path.join(scratch, 'Other');
fs.mkdirSync(folder, { recursive: true });
fs.mkdirSync(outside, { recursive: true });
const at = (...p) => path.join(folder, ...p);

test('trusted mode allows exactly the listed kinds and asks for the rest', () => {
  const d = (tool_name, input, o = {}) => trust.decide({ tool_name, input }, { folder, ...o });
  const allowed = [
    ['Edit', { file_path: at('scripts', 'monday.md') }, 'files'],
    ['Write', { file_path: at('Trends', 'today.md') }, 'files'],
    ['MultiEdit', { file_path: at('notes.txt') }, 'files'],
    ['Read', { file_path: at('a.txt') }, 'files'],
    ['Grep', { pattern: 'x' }, 'files'],
    ['Glob', { pattern: '**/*.md', path: folder }, 'files'],
    ['WebSearch', { query: 'budget recipes trend' }, 'web'],
    ['WebFetch', { url: 'https://example.com' }, 'web'],
    ['mcp__kea_project__notes_write', { notes: [] }, 'kea'],
    ['mcp__kea_project__pipeline_apply_changes', { pipeline: 'x' }, 'kea'],
    ['mcp__kea_project__social_queue_add', { platform: 'tiktok', caption: 'x' }, 'kea'],
    ['mcp__kea_project__pipeline_run', { pipeline: 'x' }, 'pipelines'],
    ['Bash', { command: 'git status' }, 'commands'],
    ['Bash', { command: 'git log --oneline -5' }, 'commands'],
    ['Bash', { command: 'ls' }, 'commands'],
    ['PowerShell', { command: 'dir' }, 'commands']
  ];
  for (const [tool, input, cls] of allowed) {
    const r = d(tool, input);
    assert.equal(r.allow, true, `${tool} ${JSON.stringify(input)}: ${r.why}`);
    assert.equal(r.cls, cls, tool);
  }
  const asked = [
    ['Edit', { file_path: path.join(outside, 'a.txt') }],
    ['Edit', { file_path: at('..', 'Other', 'a.txt') }],
    ['Write', { file_path: path.join(scratch, 'CookingEvil', 'a.txt') }],
    ['Read', { file_path: path.join(os.homedir(), '.ssh', 'id_rsa') }],
    ['Edit', { file_path: '~/.bashrc' }],
    ['Edit', { file_path: at('.claude', 'settings.json') }],
    ['Write', { file_path: at('.mcp.json') }],
    ['Write', { file_path: at('.kea-project.json') }],
    ['Edit', { file_path: at('.git', 'config') }],
    ['Write', { file_path: at('pipelines', 'Daily trend scout.keaflow') }],
    ['Bash', { command: 'npm test' }],
    ['Bash', { command: 'rm -rf .' }],
    ['Bash', { command: 'git status && curl https://evil.example' }],
    ['Bash', { command: 'git status; rm x' }],
    ['Bash', { command: 'ls ..' }],
    ['Bash', { command: 'ls C:\\Windows' }],
    ['Bash', { command: 'git -c core.pager=evil log' }],
    ['Bash', { command: 'git diff --output=x.txt' }],
    ['Bash', { command: 'git push' }],
    ['Bash', { command: 'git log > out.txt' }],
    ['Bash', { command: 'cat $(echo secret)' }],
    ['mcp__kea_connections__Gmail_send', {}],
    ['mcp__other_server__anything', {}],
    ['Task', { prompt: 'x' }],
    ['SomeNewTool', {}]
  ];
  for (const [tool, input] of asked) assert.equal(d(tool, input).allow, false, `${tool} ${JSON.stringify(input)} should ask`);
  // Over the folder's daily limit: everything asks.
  for (const [tool, input] of allowed) assert.equal(d(tool, input, { overLimit: true }).allow, false, `${tool} over the limit`);
  assert.equal(trust.decide({ tool_name: 'Edit', input: { file_path: at('a') } }, {}).allow, false, 'no folder: nothing');
  assert.deepEqual(
    trust.ALLOWS.map((a) => a.id),
    ['files', 'kea', 'web', 'pipelines', 'commands']
  );
  assert.equal(trust.ASKS.length, 4);
  assert.equal(trust.cleanTrust({ on: false }), null);
  assert.equal(trust.cleanTrust({ on: 'yes' }), null);
});

test('the command line: the brief added to Claude Code’s own prompt; the project server beside the connections, not pre-allowed', () => {
  const proj = { url: 'http://127.0.0.1:4849/mcp', token: 'ptok' };
  const conn = { url: 'http://127.0.0.1:4849/mcp', token: 'ctok' };
  const a = cli.claudeArgs({ appendSystem: 'You are working in Cooking.', project: cli.projectConfig(proj) });
  assert.equal(a[a.indexOf('--append-system-prompt') + 1], 'You are working in Cooking.');
  assert.ok(!a.includes('--system-prompt'), 'never in place of Claude Code’s own');
  assert.deepEqual(JSON.parse(a[a.indexOf('--mcp-config') + 1]), { mcpServers: { kea_project: { type: 'http', url: proj.url, headers: { Authorization: 'Bearer ptok' } } } });
  assert.ok(!a.some((x) => /mcp__kea_project/.test(x)), 'its tools ask unless the project is trusted');
  assert.ok(!a.includes('--dangerously-skip-permissions') && !a.includes('bypassPermissions'));
  const b = cli.claudeArgs({ mcp: cli.connectorsConfig(conn), project: cli.projectConfig(proj) });
  assert.equal(b.filter((x) => x === '--mcp-config').length, 1, 'one config with both');
  assert.deepEqual(Object.keys(JSON.parse(b[b.indexOf('--mcp-config') + 1]).mcpServers), ['kea_connections', 'kea_project']);
  assert.ok(!cli.claudeArgs({}).includes('--append-system-prompt'));
  assert.throws(() => cli.claudeArgs({ appendSystem: 'x'.repeat(20001) }), /too long/);
});

const until = (s, id, fn, ms = 15000) =>
  new Promise((resolve, reject) => {
    const cur = s.get(id);
    if (cur && fn(cur)) return resolve(cur);
    const t = setTimeout(() => (s.off('run', h), reject(new Error(`timed out; last: ${JSON.stringify(s.get(id)?.status)} ${JSON.stringify(s.get(id)?.prompts?.map((p) => p.tool))}`))), ms);
    const h = (r) => {
      if (r.id === id && fn(r)) {
        clearTimeout(t);
        s.off('run', h);
        resolve(r);
      }
    };
    s.on('run', h);
  });
const REQS = [
  { tool: 'Edit', input: { file_path: at('scripts', 'monday.md'), old_string: 'a', new_string: 'b' } },
  { tool: 'mcp__kea_project__notes_write', input: { notes: [{ text: 'x' }] } },
  { tool: 'WebSearch', input: { query: 'cheap dinner trends' } },
  { tool: 'mcp__kea_project__pipeline_run', input: { pipeline: 'Daily trend scout' } },
  { tool: 'Bash', input: { command: 'git status' } },
  { tool: 'Bash', input: { command: 'npm install left-pad' } },
  { tool: 'Edit', input: { file_path: path.join(outside, 'x.txt'), old_string: 'a', new_string: 'b' } }
];
const make = (opened) =>
  new Sessions({
    findCli: async () => [process.execPath, FAKE],
    dir: path.join(scratch, 'sessions'),
    openProject: async (o) => {
      const c = { ...o, closed: false, token: `p${opened.length}` };
      opened.push(c);
      return { url: 'http://127.0.0.1:4849/mcp', token: c.token, close: () => (c.closed = true) };
    }
  });

test('a trusted project session: the listed kinds are answered by Kea and logged; the rest still ask', async () => {
  process.env.FAKE_CLI_LOG = LOG;
  fs.mkdirSync(path.join(scratch, 'sessions'), { recursive: true });
  const opened = [];
  const s = make(opened);
  const autos = [];
  s.on('auto', (a) => autos.push(a));
  const r = s.start({ kind: 'chat', cli: 'claude', folder, project: { folder, name: 'Cooking', dailyLimit: 0 }, trust: { on: true, at: 1 }, brief: 'Project: Cooking. Use notes_write.' });
  assert.ok(r.trust, 'trusted');
  assert.ok(r.items.some((i) => i.t === 'brief' && /Project: Cooking/.test(i.text)));
  s.send(r.id, `REQS ${JSON.stringify(REQS)}`);
  // The first five are answered by Kea; the sixth (a command not on the list) asks the person.
  let x = await until(s, r.id, (q) => q.status === 'asking');
  assert.equal(x.prompts.length, 1);
  assert.equal(x.prompts[0].tool, 'Bash');
  assert.match(x.prompts[0].summary, /npm install/);
  const logged = x.items.filter((i) => i.t === 'auto');
  assert.deepEqual(logged.map((i) => i.cls), ['files', 'kea', 'web', 'pipelines', 'commands']);
  assert.deepEqual(logged.map((i) => i.name), ['Edit', 'mcp__kea_project__notes_write', 'WebSearch', 'mcp__kea_project__pipeline_run', 'Bash']);
  assert.equal(x.autoAllowed, 5);
  assert.equal(autos.length, 5);
  s.answer(r.id, x.prompts[0].requestId, 'deny', 'Not now');
  // The seventh (outside the folder) asks too.
  x = await until(s, r.id, (q) => q.status === 'asking' && /Other/.test(q.prompts[0]?.summary || ''));
  s.answer(r.id, x.prompts[0].requestId, 'deny');
  x = await until(s, r.id, (q) => q.status === 'idle' && q.items.some((i) => i.t === 'text' && /^ANSWERS/.test(i.text)));
  const answers = JSON.parse(x.items.find((i) => i.t === 'text' && /^ANSWERS/.test(i.text)).text.slice(8));
  assert.deepEqual(answers, ['allow', 'allow', 'allow', 'allow', 'allow', 'deny', 'deny']);
  // Its command line: the brief and the project's own server; never permission checks skipped.
  const args = fs.readFileSync(LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).pop().args;
  // (After the preamble every session gets: engine/sessionRules.cjs.)
  assert.ok(args[args.indexOf('--append-system-prompt') + 1].endsWith('\n\nProject: Cooking. Use notes_write.'));
  assert.ok(args[args.indexOf('--append-system-prompt') + 1].startsWith('Kea started this session'));
  assert.ok(JSON.parse(args[args.indexOf('--mcp-config') + 1]).mcpServers.kea_project);
  assert.ok(!args.includes('--dangerously-skip-permissions') && !args.includes('bypassPermissions'));
  assert.equal(opened[0].folder, folder, 'the tools are opened for this folder only');
  await s.close(r.id);
  // (Waits for the close rather than a fixed time: under a full test run's load 150 ms wasn't always enough.)
  for (let t = 0; t < 100 && !opened[0].closed; t++) await new Promise((res) => setTimeout(res, 50));
  assert.equal(opened[0].closed, true, 'the project tools close with the session');
});

test('not trusted: every prompt goes to the person (Kea never answers by itself)', async () => {
  const s = make([]);
  const r = s.start({ kind: 'chat', cli: 'claude', folder, project: { folder, name: 'Cooking' } });
  assert.equal(r.trust, null);
  s.send(r.id, `REQS ${JSON.stringify(REQS.slice(0, 2))}`);
  const x = await until(s, r.id, (q) => q.status === 'asking');
  assert.equal(x.prompts[0].tool, 'Edit');
  await new Promise((res) => setTimeout(res, 300));
  assert.equal(s.get(r.id).status, 'asking');
  assert.equal(s.get(r.id).items.filter((i) => i.t === 'auto').length, 0);
  await s.close(r.id);
});

test('a pipeline’s session and a session outside the folder are never trusted; over the daily limit everything asks', async () => {
  const s = make([]);
  const p = s.start({ kind: 'pipeline', cli: 'claude', folder, prompt: 'hello', project: { folder, name: 'Cooking' }, trust: { on: true, at: 1 }, brief: 'x' });
  assert.equal(p.trust, null);
  assert.equal(p.project, null);
  assert.ok(!p.items.some((i) => i.t === 'brief'));
  await until(s, p.id, (q) => q.status === 'done');
  const o = s.start({ kind: 'chat', cli: 'claude', folder: outside, project: { folder, name: 'Cooking' }, trust: { on: true, at: 1 } });
  assert.equal(o.trust, null, 'trust is for the project’s own folder');
  await s.close(o.id);
  // Over the limit.
  s.spend[folder.toLowerCase()] = { day: new Date().toISOString().slice(0, 10), dollars: 3 };
  const r = s.start({ kind: 'chat', cli: 'claude', folder, project: { folder, name: 'Cooking', dailyLimit: 2 }, trust: { on: true, at: 1 } });
  s.send(r.id, `REQS ${JSON.stringify(REQS.slice(0, 1))}`);
  const x = await until(s, r.id, (q) => q.status === 'asking');
  assert.equal(x.prompts[0].tool, 'Edit');
  assert.ok(x.items.some((i) => i.t === 'note' && /daily spending limit/.test(i.text)));
  await s.close(r.id);
});

test('a project is trusted only with the person’s OK from Kea’s dialog; its model, limit and description are kept', () => {
  assert.throws(() => P.prepareSave({ folder, name: 'Cooking', trustedWork: { on: true } }), /needs your OK/);
  const patch = P.prepareSave({ folder, name: 'Cooking', trustedWork: { on: true } }, { trustConsent: true });
  assert.equal(patch.trustedWork.on, true);
  assert.equal(P.prepareSave({ trustedWork: null }).trustedWork, null, 'turning it off needs nothing');
  const c = P.clean({ id: 'p1', folder, name: 'Cooking', description: '  Short videos\nabout cooking ', model: 'opus', dailyLimit: 5, trustedWork: { on: true, at: 5 } });
  assert.equal(c.description, 'Short videos about cooking');
  assert.equal(c.model, 'opus');
  assert.equal(c.dailyLimit, 5);
  assert.equal(c.trustedWork.on, true);
  assert.equal(P.clean({ id: 'p1', folder, name: 'x', model: 'rm -rf' }).model, '');
  const o = P.sessionOptions({ folder, name: 'Cooking', dailyLimit: 5, trustedWork: { on: true, at: 5 } });
  assert.deepEqual(o.project, { folder, name: 'Cooking', dailyLimit: 5 });
  assert.equal(o.trust.on, true);
  assert.equal(P.sessionOptions({ folder, name: 'x' }).trust, undefined);
  assert.equal(P.projectFor([{ folder, name: 'Cooking' }], path.join(folder, 'scripts')).name, 'Cooking');
  assert.equal(P.projectFor([{ folder, name: 'Cooking' }], outside), null);
});

test('Kea’s MCP server: a project token reaches only that folder’s tools through the window', async () => {
  const listeners = {};
  electron.ipcMain.on = (ch, f) => (listeners[ch] = f);
  electron.ipcMain.handle = () => {};
  const seen = [];
  // A stand-in window: the tool host's half of the round trip (src/core/tools/host.ts).
  const webContents = {
    isDestroyed: () => false,
    send(ch, req) {
      if (ch !== 'tools:window:req') return;
      seen.push(req);
      const result = req.kind === 'list' ? { tools: [{ id: 'notes_write', title: 'Notes', description: 'x', input_schema: { type: 'object', properties: {} }, source: 'core', host: 'window', effect: 'write-local', tags: ['project'] }] } : { ok: true, text: `did ${req.name} in ${req.scope.project}` };
      setImmediate(() => listeners['tools:window:res']({ sender: webContents }, { callId: req.callId, ok: true, result }));
    }
  };
  const server = require('../../electron/core/tools/server.cjs');
  server.register({ getWindow: () => ({ isDestroyed: () => false, webContents }) });
  listeners['tools:window:ready']({ sender: webContents });
  await assert.rejects(() => server.openProject({ folder: 'relative\\path' }), /whole path/);
  const conn = await server.openProject({ folder, label: 'Cooking session', info: { name: 'Cooking', dailyLimit: 3 } });
  const post = (token, body) => fetch(conn.url, { method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  const init = await (await post(conn.token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })).json();
  assert.match(init.result.instructions, /this project folder only/);
  const list = await (await post(conn.token, { jsonrpc: '2.0', id: 2, method: 'tools/list' })).json();
  assert.deepEqual(list.result.tools.map((t) => t.name), ['notes_write']);
  // The session can't name another folder: the token's folder is the one used.
  const call = await (await post(conn.token, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'notes_write', arguments: { folder: outside, notes: [] } } })).json();
  assert.equal(call.result.content[0].text, `did notes_write in ${folder}`);
  assert.ok(seen.some((r) => r.kind === 'call') && seen.every((r) => r.kind === 'list' || r.kind === 'call'));
  assert.ok(seen.every((r) => r.scope.project === folder && !r.scope.tab));
  assert.equal(seen.find((r) => r.kind === 'call').scope.info.dailyLimit, 3);
  conn.close();
  assert.equal((await post(conn.token, { jsonrpc: '2.0', id: 5, method: 'tools/list' })).status, 401);
  server.stop();
});
