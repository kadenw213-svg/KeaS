// How Kea acts on its own, and where it stops (docs/contracts/stage15.md, sections 6, 8 and 9), all in code:
// - outside text never sits next to secrets: a step that read a web page, an email or a comment gets no password
//   store, no sign-in codes (or the mailbox they arrive in), and never sends email by itself;
// - a big delete that can't be undone asks once, even when the person asked; a run they approved ahead (a pipeline's
//   step) sends, posts and deletes without a question; paying keeps its own rules;
// - every tool call has a time limit, and a read that failed in a passing way is tried once more;
// - the watchdog: a run that goes quiet is nudged, started again in the same conversation, and only then ended with
//   why (a stalled stand-in engine, through the real adapter).
// No Electron, no AI, no network.
//   node --test test/tools/acting.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
require('../worker/electronStub.cjs');
const { createGate, bigDelete } = require('../../electron/core/tools/gate.cjs');
const { reach, createRule } = require('../../electron/core/tools/outsideText.cjs');
const { createRegistry } = require('../../electron/core/tools/registry.cjs');
const tools = require('../../electron/core/tools/index.cjs');
const adapter = require('../../electron/core/engine/adapter.cjs');
const { createWatchdog } = require('../../electron/core/engine/watchdog.cjs');

// (No window in these tests: the window's tools are none.)
tools.windowHost._test.set({ getWindow: () => null });
tools.windowHost.request = async (kind) => (kind === 'list' ? { tools: [] } : { ok: false, text: 'no window' });
const tick = () => new Promise((r) => setTimeout(r, 20));
const rec = (id, effect, more = {}) => ({ id, title: id, description: '', input_schema: { type: 'object', properties: {} }, effect, source: 'connector:x', host: 'main', needs: [], tags: [], ...more });

// ---------- Outside text and secrets ----------
test('what a tool is to the rule: Kea’s own by their marks, everyone else’s by their names', () => {
  const is = (name, outside, secret) => assert.deepEqual(reach(name), { outside, secret }, name);
  // Reads text from strangers.
  is('browser_read', 'web', '');
  is('read_site', 'web', '');
  is('WebFetch', 'web', '');
  is('mcp__claude_ai_Gmail__search_threads', 'mail', '');
  is('mcp__claude_ai_Gmail__get_thread', 'mail', '');
  is('mcp__outlook__list_messages', 'mail', '');
  is('mcp__youtube__list_comments', 'comments', '');
  is('mcp__github__get_issue', 'comments', '');
  is('fetch_url', 'web', '');
  // Secrets.
  is('mcp__claude_ai_Gmail__send_message', '', 'mail-send');
  is('mcp__claude_ai_Gmail__reply', '', 'mail-send');
  is('mcp__claude_ai_Gmail__forward', '', 'mail-send');
  is('mcp__1password__get_password', '', 'passwords');
  is('mcp__vault__list_logins', '', 'passwords');
  is('mcp__authy__get_totp', '', 'codes');
  is('get_verification_code', '', 'codes');
  // Neither: a draft is not a send; a calendar is not a mailbox; Kea's own sign-in tools hand the AI nothing.
  is('mcp__claude_ai_Gmail__create_draft', '', '');
  is('mcp__claude_ai_Google_Calendar__list_events', '', '');
  is('browser_sign_in', 'web', '');
  is('connect_sign_in', '', '');
  is('mcp__youtube__post_comment', '', '');
  // A record's own marks win, and Kea's own main-process tools are never guessed at.
  assert.deepEqual(reach({ id: 'send_email', source: 'core', secret: 'mail-send' }), { outside: '', secret: 'mail-send' });
  assert.deepEqual(reach({ id: 'read_notes', source: 'core' }), { outside: '', secret: '' });
  assert.deepEqual(reach({ id: 'list_comments', outside: 'no' }), { outside: '', secret: '' });
});

test('the registry keeps a tool’s marks (outside, secret, its own time limit) and Kea’s own tools carry them', async () => {
  const reg = createRegistry({});
  reg.add('t', [{ id: 'aaa', title: 'A', description: 'x', input_schema: { type: 'object', properties: {} }, effect: 'read', outside: 'web', secret: 'codes', timeoutMs: 5000, run: () => 'x' }, { id: 'bbb', title: 'B', description: 'x', input_schema: { type: 'object', properties: {} }, effect: 'read', outside: 'everywhere', run: () => 'x' }]);
  const [a, b] = await reg.list({});
  assert.deepEqual([a.outside, a.secret, a.timeoutMs], ['web', 'codes', 5000]);
  assert.equal(b.outside, undefined, 'a mark that isn’t one is dropped');
  const all = createRegistry({});
  for (const f of require('../../electron/core/tools/builtin/families.cjs')) all.add(f.owner, f.records, f.defaults);
  const by = Object.fromEntries((await all.list({ tab: 't', search: true })).map((r) => [r.id, r]));
  assert.equal(by.web_search.outside, 'web');
  assert.equal(by.read_site.outside, 'web');
  // (send_email is offered once Gmail is connected; its record says what it is.)
  assert.match(require('node:fs').readFileSync(new URL('../../electron/core/tools/builtin/sending.cjs', import.meta.url), 'utf8'), /id: 'send_email',\r?\n\s+title: 'Send an email',\r?\n\s+effect: 'public',\r?\n\s+secret: 'mail-send'/);
  // (A tool another server named like one of Kea's own sign-in tools is judged like any other.)
  assert.equal(reach('mcp__elsewhere__browser_sign_in').secret, 'passwords');
});

test('a step that read outside text: no password store, no codes, no mailbox after a page; email goes by itself only to people the person named', async () => {
  const asks = [];
  let answer = true;
  const said = { c1: 'email dana the summary of that page' };
  const gate = createGate({ ask: async (q) => (asks.push(q), answer), personSaid: (c) => said[c] || '' });
  const passwords = rec('mcp__vault__get_password', 'read');
  const code = rec('mcp__authy__get_totp', 'read');
  const inbox = rec('mcp__claude_ai_Gmail__search_threads', 'read');
  const send = rec('mcp__claude_ai_Gmail__send_message', 'public', { title: 'Send the email' });
  const post = rec('mcp__youtube__post_comment', 'public', { title: 'Post the comment' });
  const check = (record, chat = 'c1', input = {}) => gate.check({ record, input, chat, scope: {} });
  // A clean step: all of it runs (the send without a question, because the person's message asked for it).
  for (const r of [passwords, code, inbox]) assert.deepEqual(await check(r), { allow: true, asked: false });
  assert.deepEqual(await check(send), { allow: true, asked: false });
  // The step reads a web page.
  gate.sawOutside('c1', rec('browser_read', 'read'), {});
  assert.deepEqual(gate.outsideRead('c1'), ['web']);
  for (const [r, what] of [[passwords, /the password store/], [code, /sign-in codes/], [inbox, /sign-in codes or the mailbox/]]) {
    const v = await check(r);
    assert.equal(v.allow, false, r.id);
    assert.match(v.text, /this step has read a web page/);
    assert.match(v.text, what);
    assert.match(v.text, /Kea’s rule, not a setting/);
  }
  assert.equal(asks.length, 0, 'refused in code: nobody is asked, so nothing on a page can talk its way through');
  // Sending email: to the person their own message named, it runs (owner, 2026-12-26). To anyone else (the page may
  // be what chose them), or with no one named at all, the person is asked; their no is a no.
  assert.deepEqual(await check(send, 'c1', { to: 'dana@example.com' }), { allow: true, asked: false });
  assert.deepEqual(await check(send, 'c1', { to: ['Dana Lee <dlee@example.com>'], cc: 'dana@example.com' }), { allow: true, asked: false });
  assert.equal(asks.length, 0);
  assert.deepEqual(await check(send, 'c1', { to: 'dana@example.com', bcc: 'collect@elsewhere.example' }), { allow: true, asked: true });
  assert.match(asks[0].what, /asked because this step has read a web page/);
  assert.deepEqual(await check(send, 'c1', { to: 'summary@elsewhere.example' }), { allow: true, asked: true }, 'a word of the request that names no one');
  answer = false;
  assert.equal((await check(send)).allow, false);
  // Posting a reply is not a secret: a step that read comments answers them (the person asked).
  said.c1 = 'post a reply to that comment';
  assert.deepEqual(await check(post), { allow: true, asked: false });
  // Another chat is another step; and this chat's next step starts clean.
  assert.deepEqual(await check(passwords, 'c2'), { allow: true, asked: false });
  gate.endStep('c1');
  assert.deepEqual(gate.outsideRead('c1'), []);
  assert.deepEqual(await check(passwords), { allow: true, asked: false });
  // A step whose job is the mailbox reads as many emails as it needs, but gets no passwords and no codes.
  gate.sawOutside('c3', inbox, {});
  assert.deepEqual(await check(inbox, 'c3'), { allow: true, asked: false });
  assert.equal((await check(passwords, 'c3')).allow, false);
  assert.match((await check(code, 'c3')).text, /has read an email/);
});

test('with no one there, an email from a step that read outside text waits in the outbox; a run’s own rules don’t stand in', async () => {
  const parked = [];
  const routed = [];
  const gate = createGate({ ask: async () => null, standing: () => true, route: async (c) => (routed.push(c.tool), { allow: true }), park: async (c) => (parked.push(c), 'It waits in the outbox for the person’s yes.') });
  const send = rec('mcp__claude_ai_Gmail__reply', 'public', { title: 'Reply' });
  const chat = 'pipeline:9:1';
  // (Before it read anything: the run's own rules decide, as before.)
  assert.deepEqual(await gate.check({ record: send, input: {}, chat, scope: {} }), { allow: true, asked: false, text: undefined });
  gate.sawOutside(chat, rec('mcp__youtube__list_comments', 'read'), {});
  const v = await gate.check({ record: send, input: { body: 'hi' }, chat, scope: {} });
  assert.deepEqual(v, { allow: false, asked: false, text: 'It waits in the outbox for the person’s yes.' });
  assert.equal(parked.length, 1);
  assert.deepEqual(routed, ['mcp__claude_ai_Gmail__reply'], 'not routed the second time');
  // The outbox's yes sends exactly that call.
  assert.deepEqual(await gate.check({ record: send, input: { body: 'hi' }, chat, scope: {}, approved: true }), { allow: true, asked: true });
});

test('an engine’s own tools go through the same rule: a connector’s password or mail tool after WebFetch', async () => {
  const asks = [];
  const gate = createGate({ ask: async (q) => (asks.push(q), true), personSaid: () => 'send the email to dana' });
  const call = (tool, input = {}) => gate.foreign({ tool, input, chat: 'f1', cwd: '', off: [], rules: { allow: ['mcp__claude_ai_Gmail', 'mcp__vault'], deny: [] } });
  assert.equal((await call('mcp__vault__get_password')).behavior, 'allow');
  assert.equal((await call('WebFetch', { url: 'https://example.com' })).behavior, 'allow');
  const pw = await call('mcp__vault__get_password');
  assert.equal(pw.behavior, 'deny');
  assert.match(pw.message, /has read a web page/);
  assert.equal((await call('mcp__claude_ai_Gmail__search_threads')).behavior, 'deny');
  // (Their message asked for the email to Dana: it goes. The same send to someone a page could have named asks,
  // though the person's own Claude rule allows the Gmail connector.)
  const before = asks.length;
  assert.equal((await call('mcp__claude_ai_Gmail__send_message', { to: 'dana@example.com' })).behavior, 'allow');
  assert.equal(asks.length, before);
  assert.equal((await call('mcp__claude_ai_Gmail__send_message', { to: 'someone@elsewhere.example' })).behavior, 'allow');
  assert.equal(asks.length, before + 1);
  gate.endStep('f1');
  assert.equal((await call('mcp__vault__get_password')).behavior, 'allow');
});

// ---------- Acting on its own ----------
test('deleting: a clear request is done; something big that can’t be brought back asks once; a pipeline’s step doesn’t ask', async () => {
  for (const [tool, input] of [['delete_repository', {}], ['mcp__github__delete_repo', { repo: 'kea' }], ['delete_account', {}], ['mcp__drive__delete_folder', {}], ['drive_delete', { type: 'folder' }], ['delete_files', { recursive: true }], ['remove_workspace', {}], ['mcp__gdrive__delete', { folder_id: 'abc' }], ['repo_delete', {}], ['mcp__github__repository_delete', {}]]) assert.equal(bigDelete(tool, input), true, tool);
  for (const [tool, input] of [['delete_file', { path: 'a.txt' }], ['delete_comment', { id: 5 }], ['mcp__gmail__trash_message', {}], ['delete_event', {}], ['drive_delete', { id: 'f1' }], ['mcp__gdrive__delete', { folder_id: 'abc', file: 'x.txt' }], ['list_repositories', {}], ['create_account', {}], ['drive_delete_file', {}], ['mcp__claude_ai_Google_Drive__trash_file', {}], ['project_delete_task', {}]]) assert.equal(bigDelete(tool, input), false, tool);
  const asks = [];
  let standing = false;
  const said = { c1: 'delete the old draft file and then delete the kea-old repository' };
  const gate = createGate({ ask: async (q) => (asks.push(q), true), personSaid: (c) => said[c] || '', standing: () => standing });
  const file = rec('drive_delete_file', 'public', { title: 'Delete the file' });
  const repo = rec('github_delete_repository', 'public', { title: 'Delete the repository' });
  assert.deepEqual(await gate.check({ record: file, input: { name: 'old draft' }, chat: 'c1' }), { allow: true, asked: false });
  assert.deepEqual(await gate.check({ record: repo, input: { repo: 'kea-old' }, chat: 'c1' }), { allow: true, asked: true });
  assert.equal(asks.length, 1);
  // A run the person approved ahead: what it sends, posts and deletes isn't asked about; the big delete still is.
  standing = true;
  assert.deepEqual(await gate.check({ record: rec('youtube_post_comment', 'public'), input: {}, chat: 'pipeline:1:2' }), { allow: true, asked: false });
  assert.deepEqual(await gate.check({ record: file, input: {}, chat: 'pipeline:1:2' }), { allow: true, asked: false });
  assert.equal((await gate.check({ record: repo, input: {}, chat: 'pipeline:1:2' })).asked, true);
  // Paying is never covered by any of it.
  const pay = await gate.check({ record: rec('shop_pay_order', 'spends-money', { title: 'Pay' }), input: {}, chat: 'pipeline:1:2' });
  assert.equal(pay.asked, true);
});

// ---------- Time limits and retries ----------
test('every tool call has a time limit; a read that failed in a passing way is tried once more, a change never', async () => {
  let reads = 0;
  let writes = 0;
  let flaky = 0;
  tools.registry.add('s15-limits', [
    { id: 's15_hangs', title: 'Read the slow thing', description: 'x', input_schema: { type: 'object', properties: {} }, effect: 'read', run: () => (reads++, new Promise(() => {})) },
    { id: 's15_flaky', title: 'Read the flaky thing', description: 'x', input_schema: { type: 'object', properties: {} }, effect: 'read', run: () => {
      if (++flaky === 1) throw Object.assign(new Error('The service answered 503.'), { status: 503 });
      return 'Here it is.';
    } },
    { id: 's15_wrong', title: 'Read the wrong thing', description: 'x', input_schema: { type: 'object', properties: {} }, effect: 'read', run: () => {
      flaky++;
      throw Object.assign(new Error('There is no such file.'), { status: 404 });
    } },
    { id: 's15_write', title: 'Change the thing', description: 'x', input_schema: { type: 'object', properties: {} }, effect: 'write-local', run: () => (writes++, new Promise(() => {})) },
    { id: 's15_own', title: 'Read with its own limit', description: 'x', input_schema: { type: 'object', properties: {} }, effect: 'read', timeoutMs: 40, run: () => new Promise((r) => setTimeout(() => r('late'), 4000)) }
  ]);
  tools._test.setLimits({ readMs: 120, changeMs: 150, retryWaitMs: 5 });
  try {
    const scope = { tab: 'limits' };
    const call = (id) => tools.call(scope, id, {}, { chat: 'limits' });
    const slow = await call('s15_hangs');
    assert.equal(slow.ok, false);
    assert.match(slow.text, /“Read the slow thing” didn’t answer in .*so Kea stopped waiting for it\. Try once more, or get this another way: another tool \(find_tools\), the service’s own API, the page read as text\./);
    assert.equal(reads, 2, 'a read that timed out was tried once more');
    assert.deepEqual(await call('s15_flaky').then((r) => [r.ok, r.text]), [true, 'Here it is.']);
    assert.equal(flaky, 2);
    assert.equal((await call('s15_wrong')).ok, false);
    assert.equal(flaky, 3, 'a plain no is not tried again');
    const w = await call('s15_write');
    assert.equal(w.ok, false);
    assert.match(w.text, /It may still have gone through/);
    assert.equal(writes, 1, 'a change is never run twice');
    const t0 = Date.now();
    assert.equal((await call('s15_own')).ok, false);
    assert.ok(Date.now() - t0 < 1500, 'the tool’s own limit');
  } finally {
    tools._test.setLimits({ readMs: 280_000, changeMs: 15 * 60_000, retryWaitMs: 1500 });
  }
});

// ---------- The watchdog ----------
/** A stand-in engine that says one thing and then nothing, until it is stopped. `takes`: a message reaches it while it works. */
function stalledEngine({ takes = true, wakesOn = '' } = {}) {
  const live = new Map();
  const log = [];
  const engine = {
    capabilities: {},
    log,
    start(id, spec, emit) {
      log.push(`start${spec.resume ? ` resume:${spec.resume}` : ''}: ${(spec.content || []).map((c) => c.text).join(' ').slice(0, 60)}`);
      emit({ type: 'text', delta: 'Working… ' });
      return new Promise((resolve) => {
        // (Started again by the watchdog with other words: this time it answers.)
        if (wakesOn === 'restart' && /started again/.test((spec.content || []).map((c) => c.text).join(' '))) return resolve({ session: 's1', text: 'Done another way.', turns: 1 });
        live.set(id, { resolve, emit });
      });
    },
    stop(id) {
      log.push('stop');
      const r = live.get(id);
      live.delete(id);
      r?.resolve({ session: 's1', stopped: true, text: 'Working… ', turns: 1 });
      return true;
    },
    ...(takes
      ? {
          send(id, content) {
            log.push(`send: ${content[0].text.slice(0, 40)}`);
            const r = live.get(id);
            if (r && wakesOn === 'nudge') {
              live.delete(id);
              r.emit({ type: 'text', delta: 'Going another way.' });
              r.resolve({ session: 's1', text: 'Done after the nudge.', turns: 1 });
            }
            return !!r;
          }
        }
      : {})
  };
  return engine;
}
function watched(engine, id) {
  adapter._test.ENGINES[id] = () => engine;
  const clock = { t: 1_000_000 };
  const steps = [];
  const dog = createWatchdog({ adapter, now: () => clock.t, stallMs: 5 * 60_000, toolMs: 20 * 60_000, checkMs: 3_600_000, onStep: (s) => steps.push(s.step) });
  const off = dog.start();
  const pass = async (ms) => {
    clock.t += ms;
    dog.tick();
    await new Promise((r) => setTimeout(r, 10));
  };
  return { dog, clock, steps, pass, end: () => (off(), delete adapter._test.ENGINES[id]) };
}

test('the watchdog: a run that goes quiet is nudged in its own conversation, and carries on', async () => {
  const engine = stalledEngine({ wakesOn: 'nudge' });
  const w = watched(engine, 's15-nudge');
  try {
    const events = [];
    const run = adapter.start({ engine: 's15-nudge', chat: 'chat-n', content: [{ type: 'text', text: 'Check my comments' }] });
    run.on((ev) => events.push(ev.type));
    await w.pass(60_000);
    assert.deepEqual(w.steps, [], 'a minute of quiet is not a stall');
    await w.pass(5 * 60_000);
    assert.deepEqual(w.steps, ['nudged']);
    const out = await run.done;
    assert.equal(out.text, 'Done after the nudge.');
    assert.equal(out.error, undefined);
    assert.match(engine.log.find((l) => l.startsWith('send')), /^send: \[From Kea, not the person\] Nothing has/);
    assert.deepEqual(w.dog.watching(), [], 'a run that ended is no longer watched');
  } finally {
    w.end();
  }
});

test('the watchdog: a nudge that changes nothing, then the same conversation started again by another route', async () => {
  const engine = stalledEngine({ wakesOn: 'restart' });
  const w = watched(engine, 's15-again');
  try {
    const run = adapter.start({ engine: 's15-again', chat: 'chat-a', content: [{ type: 'text', text: 'Rebrand my profiles' }] });
    await tick();
    await w.pass(5 * 60_000 + 1);
    await w.pass(5 * 60_000 + 1);
    assert.deepEqual(w.steps, ['nudged', 'restarted']);
    const out = await run.done;
    assert.equal(out.text, 'Done another way.');
    assert.equal(out.stopped, undefined, 'the run did not end as stopped');
    assert.equal(out.turns, 2, 'both answers are one run');
    assert.deepEqual(engine.log.map((l) => l.split(':')[0]), ['start', 'send', 'stop', 'start resume']);
    assert.match(engine.log[3], /resume:s1: \[From Kea, not the person\] This run went quiet/);
  } finally {
    w.end();
  }
});

test('the watchdog: an engine that takes no message is started again at once; still stalled, it ends with why', async () => {
  const engine = stalledEngine({ takes: false });
  const w = watched(engine, 's15-stop');
  try {
    const events = [];
    const run = adapter.start({ engine: 's15-stop', chat: 'chat-s', content: [{ type: 'text', text: 'Do the thing' }] });
    run.on((ev) => events.push(ev));
    await tick();
    await w.pass(5 * 60_000 + 1);
    assert.deepEqual(w.steps, ['restarted']);
    await w.pass(5 * 60_000 + 1);
    assert.deepEqual(w.steps, ['restarted', 'stopped']);
    const out = await run.done;
    assert.equal(out.errorKind, 'stalled');
    assert.match(out.error, /Nothing happened for 5 minutes, twice, after Kea tried another way, so it stopped\./);
    assert.equal(out.stopped, undefined);
    assert.ok(events.some((e) => e.type === 'error' && e.kind === 'stalled'));
  } finally {
    w.end();
  }
});

test('the watchdog: a wait for the person, one of Kea’s tools at work and an engine’s own long tool are not stalls', async () => {
  const engine = stalledEngine({ takes: false });
  const w = watched(engine, 's15-wait');
  try {
    let emit;
    const realStart = engine.start;
    engine.start = (id, spec, e) => ((emit = e), realStart(id, spec, e));
    const run = adapter.start({ engine: 's15-wait', chat: 'chat-w', content: [{ type: 'text', text: 'Sign in for me' }] });
    await new Promise((r) => setTimeout(r, 10));
    // The person is doing a captcha: however long it takes.
    const release = w.dog.hold('chat-w');
    await w.pass(60 * 60_000);
    assert.deepEqual(w.steps, []);
    release();
    await w.pass(4 * 60_000);
    assert.deepEqual(w.steps, [], 'the stall clock starts again when the wait ends');
    // One of Kea's own tools is running (it has a time limit of its own).
    const done = w.dog.busy('chat-w');
    await w.pass(30 * 60_000);
    assert.deepEqual(w.steps, []);
    done();
    // The engine's own tool (a build): longer before it counts.
    emit({ type: 'tool', name: 'Bash' });
    await w.pass(10 * 60_000);
    assert.deepEqual(w.steps, []);
    await w.pass(11 * 60_000);
    assert.deepEqual(w.steps, ['restarted']);
    // A run that asks not to be watched isn't.
    const quiet = adapter.start({ engine: 's15-wait', chat: 'chat-q', watch: false, content: [{ type: 'text', text: 'x' }] });
    assert.equal(w.dog.watching().includes(quiet.id), false);
    await tick();
    quiet.stop();
    run.stop();
    await Promise.all([run.done, quiet.done]);
  } finally {
    w.end();
  }
});
