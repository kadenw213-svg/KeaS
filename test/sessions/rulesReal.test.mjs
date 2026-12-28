// The session rules against the real Claude Code on this PC (electron/core/engine/sessionRules.cjs), with no AI: the
// program is pointed at a stand-in for Anthropic's API on this PC, which plays a model that reads a secrets file,
// writes a file, says it is done while the project's check fails, fixes it and finishes. What is checked is Claude
// Code's side: that it takes Kea's one --settings, shows the progress note at the start, refuses the secrets file,
// posts the Stop hook to Kea and goes back to work on what the check said.
// Off unless asked for (it starts the real program):  KEA_ENGINES_REAL=1 node --test test/sessions/rulesReal.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const cli = require('../../electron/core/engine/cli.cjs');
const R = require('../../electron/core/engine/sessionRules.cjs');
const L = require('../../electron/core/vault/layout.cjs');

const sse = (res, block, stop) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const ev = (t, d) => res.write(`event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`);
  ev('message_start', { message: { id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model: 'claude-sonnet-4-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } });
  if (block.type === 'text') {
    ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: block.text } });
  } else {
    ev('content_block_start', { index: 0, content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} } });
    ev('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } });
  }
  ev('content_block_stop', { index: 0 });
  ev('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 9 } });
  ev('message_stop', {});
  res.end();
};

test('the real Claude Code: the note at the start, the secrets file refused, the check sends it back once and then lets it finish', { skip: process.env.KEA_ENGINES_REAL !== '1' && 'set KEA_ENGINES_REAL=1 to run against the Claude Code on this PC' }, async () => {
  const claude = await cli.findClaude(true);
  assert.ok(claude, 'Claude Code is installed on this PC');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kea rules (real) & co-'));
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'kea-rules-cfg-'));
  fs.writeFileSync(path.join(dir, '.env'), 'SECRET=1\n');
  fs.writeFileSync(path.join(dir, 'check.cjs'), "if (!require('fs').existsSync('fixed.txt')) { console.error('MISSING fixed.txt'); process.exit(1); }\n");
  L.write(L.of(dir).progress, 'NOTE-4711 Done: the outline. Next: chapter 2.\n');
  L.write(L.of(dir).check, 'node check.cjs\n');
  assert.equal(await R.ready(), true);
  const seen = [];
  const steps = [
    { type: 'tool_use', id: 'toolu_01', name: 'Read', input: { file_path: path.join(dir, '.env') } },
    { type: 'tool_use', id: 'toolu_02', name: 'Write', input: { file_path: path.join(dir, 'out.txt'), content: 'x' } },
    { type: 'text', text: 'done' },
    { type: 'tool_use', id: 'toolu_03', name: 'Write', input: { file_path: path.join(dir, 'fixed.txt'), content: 'x' } },
    { type: 'text', text: 'done again' }
  ];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      let j = {};
      try {
        j = JSON.parse(body || '{}');
      } catch {}
      if (req.method === 'POST' && /\/v1\/messages(\?|$)/.test(req.url) && Array.isArray(j.tools) && j.tools.length) {
        seen.push(JSON.stringify(j.system || '') + JSON.stringify(j.messages));
        const step = steps[seen.length - 1] || { type: 'text', text: 'extra' };
        return sse(res, step, step.type === 'text' ? 'end_turn' : 'tool_use');
      }
      if (req.method === 'POST' && /\/v1\/messages(\?|$)/.test(req.url)) return sse(res, { type: 'text', text: 'Title' }, 'end_turn');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const env = { ...process.env, ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, ANTHROPIC_API_KEY: 'sk-ant-api03-stand-in', CLAUDE_CONFIG_DIR: cfg, DISABLE_TELEMETRY: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  delete env.ANTHROPIC_AUTH_TOKEN;
  delete env.CLAUDECODE;
  const args = cli.claudeArgs({ folder: dir, appendSystem: 'BRIEF-99', mode: 'acceptEdits' });
  const child = spawn(claude[0], [...claude.slice(1), ...args], { cwd: dir, env, windowsHide: true });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'do the work' }] } })}\n`);
  const result = await new Promise((resolve) => {
    const t = setTimeout(() => (child.kill(), resolve(null)), 90000);
    const tick = setInterval(() => {
      const line = out.split('\n').find((l) => /"type":"result"/.test(l));
      if (!line) return;
      clearInterval(tick);
      clearTimeout(t);
      child.stdin.end();
      resolve(JSON.parse(line));
    }, 150);
  });
  server.close();
  // (The program has the folder open until it has gone.)
  await new Promise((r) => (child.exitCode === null ? (child.once('close', r), setTimeout(() => (child.kill(), r()), 10000)) : r()));
  try {
    assert.ok(result, `Claude Code answered:\n${out.slice(-1500)}`);
    assert.equal(seen.length, 5, 'read, write, done (sent back), fix, done');
    assert.ok(seen[0].includes('Kea started this session to work on the person') && seen[0].includes('BRIEF-99'), 'the preamble and the brief');
    assert.ok(seen[0].includes('NOTE-4711'), 'the progress note is there from the first message');
    assert.ok(seen[0].includes('This project’s check: node check.cjs'));
    assert.match(seen[1], /denied by your permission settings/, 'the secrets file was refused, with a reason the model reads');
    assert.ok(!seen[1].includes('SECRET=1'));
    assert.ok(!seen[2].includes('check failed'), 'nothing is said until it stops');
    assert.match(seen[3], /The project’s check failed: node check\.cjs ended with exit code 1/);
    assert.match(seen[3], /MISSING fixed\.txt/);
    assert.equal(result.result, 'done again', 'the second time the check passed and it finished');
    assert.ok(fs.existsSync(path.join(dir, 'fixed.txt')));
  } finally {
    R.close();
    for (const d of [dir, cfg]) {
      try {
        fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      } catch {}
    }
  }
});
