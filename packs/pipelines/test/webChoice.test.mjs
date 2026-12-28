// A pipeline decides how it reads websites (owner, 2026-12-28): `web: { robots, pace }` in its description
// (packs/pipelines/main/folder.cjs), carried by its runs (run.cjs), kept by Kea's own readers for the step's job
// (electron/core/logins/webRules.cjs: browser_open, browser_click, read_site). A pipeline that doesn't say reads as it
// did before. What no pipeline can choose: solving a check, a disguise, getting around a block.
// The sites are a stand-in server on this PC; the browser and the jobs are stand-ins. No AI, no real site.
//   node --test packs/pipelines/test/webChoice.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { design, fakeJobs } from './fakes.mjs';

const require = createRequire(import.meta.url);
const F = require('../main/folder.cjs');
const { createStore } = require('../main/store.cjs');
const { createRunner, webRule } = require('../main/run.cjs');
const pipelineTools = require('../main/tools.cjs');
const rules = require('../../../electron/core/logins/webRules.cjs');
const web = require('../../../electron/core/connect/web.cjs');
const BT = require('../../../electron/core/logins/browserTools.cjs');
const SA = require('../../../electron/core/logins/siteAccess.cjs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kea-pipe-web-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// ---------- A stand-in site: robots.txt that closes /private/ and asks for a second between pages ----------
const asked = [];
const site = http.createServer((req, res) => {
  asked.push(req.url);
  if (req.url === '/robots.txt') return res.writeHead(200, { 'content-type': 'text/plain' }).end('User-agent: *\nDisallow: /private/\nAllow: /private/open\n');
  res.writeHead(200, { 'content-type': 'text/html' }).end('<p>page</p>');
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${site.address().port}`;
after(() => site.close());

let n = 0;
/** A pipeline with this `web`, approved, a runner on stand-in jobs, and the core told who to ask (as the pack does). */
function setup(webChoice, more = {}) {
  const home = path.join(tmp, `case-${++n}`);
  const p = F.write(path.join(home, 'Pipelines', 'Weekly ideas'), design({ ...(webChoice === undefined ? {} : { web: webChoice }), ...more }));
  const store = createStore({ dir: path.join(home, 'data') });
  const jobs = fakeJobs({});
  const runner = createRunner({ file: path.join(home, 'data', 'runs.json'), jobs, project: () => null, approved: (x) => store.isApproved(x), figures: () => ({ cost: 0, files: [] }) });
  rules.setSource((chat) => runner.webOf(jobs.get((/^job:([a-z0-9]+)$/.exec(String(chat || '')) || [])[1] || '')?.ref));
  return { home, p, store, jobs, runner };
}
/** Start a run and → the chat of its first step's job ("job:<id>"), as a tool call of that step carries it. */
function stepChat(s) {
  s.store.approve(s.p);
  const run = s.runner.start(s.p.dir);
  return { run, chat: `job:${s.runner.get(run.id).steps[0].job}` };
}
/** The core's readers on a stand-in clock: robots.txt from the stand-in site, waits recorded, not slept. */
function clock() {
  let t = 1_000_000;
  const waits = [];
  rules._test.setDeps({ robots: (url) => web.robotsCheck(url, { allowLocal: true }), now: () => t, sleep: async (ms) => (waits.push(ms), (t += ms)) });
  return { waits, tick: (ms) => (t += ms) };
}

// ---------- The description ----------
test('the choice is part of the description: saved, read back, kept by a change that doesn’t name it, and removable', () => {
  const dir = path.join(tmp, 'desc', 'Pipelines', 'Weekly ideas');
  let p = F.write(dir, design({ web: { robots: false, pace: 0 } }));
  assert.deepEqual(p.web, { robots: false, pace: 0 });
  assert.deepEqual(JSON.parse(fs.readFileSync(p.file, 'utf8')).web, { robots: false, pace: 0 });
  // A change that names something else keeps it.
  p = F.write(dir, { about: 'Finds three ideas for next week from the named sites and writes them up.' });
  assert.deepEqual(p.web, { robots: false, pace: 0 });
  // Changed: follows robots.txt, 2.5 s between pages.
  p = F.write(dir, { web: { robots: true, pace: 2.5 } });
  assert.deepEqual(p.web, { robots: true, pace: 2.5 });
  // Odd values are made whole: a pace is 0 to 60 seconds, robots is followed only when it says true.
  assert.deepEqual(F.webOf({ robots: 'yes', pace: 900 }), { robots: false, pace: 60 });
  assert.deepEqual(F.webOf({ pace: -4 }), { robots: false, pace: 0 });
  assert.equal(F.webOf('fast'), null);
  // Taken away again: the pipeline reads as one that never said.
  p = F.write(dir, { web: null });
  assert.equal(p.web, undefined);
  assert.equal('web' in JSON.parse(fs.readFileSync(p.file, 'utf8')), false);
});

test('an older pipeline has no choice and keeps its approval; choosing one, or changing it, asks for approval again', () => {
  const s = setup(undefined);
  assert.equal(s.p.web, undefined);
  assert.equal(F.webWords(s.p), '');
  // The hash of a pipeline without `web` is what it was before the field existed.
  const crypto = require('node:crypto');
  const h = crypto.createHash('sha256');
  h.update(JSON.stringify({ about: s.p.about, triggers: s.p.triggers, steps: s.p.steps, tools: s.p.tools }));
  h.update('\n');
  h.update(s.p.guide);
  for (const st of s.p.steps) h.update(`\n# ${st.id}\n${s.p.stepText[st.id] || ''}`);
  assert.equal(F.hashOf(s.p), h.digest('hex').slice(0, 32));

  s.store.approve(s.p);
  assert.equal(s.store.isApproved(F.read(s.p.dir)), true);
  const a = F.write(s.p.dir, { web: { robots: false, pace: 0 } });
  assert.equal(s.store.isApproved(a), false, 'reading without robots.txt is something the person approves');
  s.store.approve(a);
  const b = F.write(s.p.dir, { web: { robots: false, pace: 5 } });
  assert.equal(s.store.isApproved(b), false, 'so is a change of pace');
});

test('what the person sees before approving: one short line, only when the pipeline says', () => {
  assert.equal(F.webWords({ web: { robots: true, pace: 2 } }), 'Follows each site’s robots.txt, 2 s between pages');
  assert.equal(F.webWords({ web: { robots: true, pace: 0 } }), 'Follows each site’s robots.txt, no pause between pages');
  assert.equal(F.webWords({ web: { robots: false, pace: 0 } }), 'Reads pages whatever a site’s robots.txt says, no pause between pages');
  assert.equal(F.webWords({ web: { robots: false, pace: 1.5 } }), 'Reads pages whatever a site’s robots.txt says, 1.5 s between pages');
  assert.equal(F.webWords({}), '');
});

test('the AI sets it with pipeline_save, and is told what was saved', () => {
  const home = path.join(tmp, 'tool');
  const saved = [];
  const o = {
    F,
    list: () => [],
    get: (dir) => ({ approved: false, ...F.read(dir) }),
    resolve: (x) => x,
    save: (input) => {
      const p = F.write(path.join(home, 'Pipelines', input.name), input);
      saved.push(p);
      return { pipeline: p, created: true };
    },
    setOn: () => {},
    runner: () => null,
    engines: () => [],
    chosen: () => ({ engine: 'claude-code' }),
    builder: () => ({ engine: 'claude-code' })
  };
  const tool = pipelineTools.records(o).find((r) => r.id === 'pipeline_save');
  const spec = tool.input_schema.properties.web;
  assert.equal(spec.type, 'object');
  assert.deepEqual(Object.keys(spec.properties), ['robots', 'pace']);
  // (What is fixed for every pipeline is said where the AI makes the choice.)
  assert.match(spec.description, /never solves a “prove you’re human” check, never passes as another browser and never gets around a block/);
  const text = tool.run({ ...design({ name: 'Price watch' }), web: { robots: false, pace: 0 } }, { chat: 'c1' });
  assert.match(text, /Websites: Reads pages whatever a site’s robots\.txt says, no pause between pages\./);
  assert.deepEqual(saved[0].web, { robots: false, pace: 0 });
  // A pipeline that reads no websites says nothing about them.
  assert.doesNotMatch(tool.run(design({ name: 'File sorter' }), { chat: 'c1' }), /Websites:/);
});

// ---------- The step is told ----------
test('every step is told the pipeline’s choice, and what holds for every pipeline', () => {
  const fixed = /never solve a “prove you’re human” check, never pass as another browser or program, never get around a block/;
  assert.match(webRule({ web: { robots: false, pace: 0 } }), /whatever a site’s robots\.txt says[^]*doesn’t pause between pages/);
  assert.match(webRule({ web: { robots: false, pace: 0 } }), fixed);
  assert.match(webRule({ web: { robots: true, pace: 3 } }), /follows each site’s robots\.txt[^]*waits 3 s between two pages/);
  assert.match(webRule({ web: { robots: true, pace: 3 } }), fixed);
  assert.match(webRule({}), fixed);
  assert.doesNotMatch(webRule({}), /robots/);

  const s = setup({ robots: false, pace: 0 });
  const { chat } = stepChat(s);
  const job = s.jobs.get(chat.slice(4));
  assert.match(s.jobs.started.at(-1).more, /## Reading websites\nThis pipeline reads the pages it needs whatever a site’s robots\.txt says/);
  assert.ok(job);
});

// ---------- Kea's readers keep to it ----------
test('robots.txt followed: a closed page isn’t opened and the tool says why; an open one is read', async () => {
  clock();
  const s = setup({ robots: true, pace: 0 });
  const { chat } = stepChat(s);
  const opened = [];
  BT._test.setDeps({ engine: () => 'claude-code', mayOwn: () => false, browser: () => ({ pick: (id) => Number(id) || 3, ownOf: () => '', list: () => [], open: async (url) => (opened.push(url), { tab: 3, url, title: 'T', text: 'page', more: 0, controls: [] }) }) });
  const open = BT.family.records.find((r) => r.id === 'browser_open').run;

  const no = await open({ url: `${origin}/private/list` }, { chat });
  assert.equal(no.ok, false);
  assert.match(no.text, /asks programs not to read this page \(robots\.txt: Disallow: \/private\/\), and the pipeline “Weekly ideas” follows robots\.txt, so Kea didn’t open it/);
  assert.match(no.text, /don’t look for another way to the same page/);
  assert.deepEqual(opened, []);

  const yes = await open({ url: `${origin}/articles/1` }, { chat });
  assert.match(typeof yes === 'string' ? yes : yes.text, /<page-content/);
  // (The longest rule wins: /private/open is allowed.)
  await open({ url: `${origin}/private/open` }, { chat });
  assert.deepEqual(opened, [`${origin}/articles/1`, `${origin}/private/open`]);
});

test('robots.txt not followed: the same closed page is opened, and robots.txt isn’t even asked for', async () => {
  clock();
  web.robotsCache.clear();
  asked.length = 0;
  const s = setup({ robots: false, pace: 0 });
  const { chat } = stepChat(s);
  const opened = [];
  BT._test.setDeps({ engine: () => 'claude-code', mayOwn: () => false, browser: () => ({ pick: (id) => Number(id) || 3, ownOf: () => '', list: () => [], open: async (url) => (opened.push(url), { tab: 3, url, title: 'T', text: 'page', more: 0, controls: [] }) }) });
  const r = await BT.family.records.find((x) => x.id === 'browser_open').run({ url: `${origin}/private/list` }, { chat });
  assert.match(typeof r === 'string' ? r : r.text, /<page-content/);
  assert.deepEqual(opened, [`${origin}/private/list`]);
  assert.deepEqual(asked, [], 'robots.txt was not read');
});

test('a pipeline that doesn’t say, a chat and an ordinary job read as before: no check, no wait', async () => {
  const c = clock();
  web.robotsCache.clear();
  asked.length = 0;
  const s = setup(undefined);
  const { chat } = stepChat(s);
  assert.equal(rules.rulesFor({ chat }), null);
  assert.equal(await rules.before({ chat }, `${origin}/private/list`), '');
  assert.equal(await rules.before({ chat: 'chat-1' }, `${origin}/private/list`), '');
  assert.equal(await rules.before({ chat: 'job:zzzz' }, `${origin}/private/list`), '');
  assert.equal(await rules.before({}, `${origin}/private/list`), '');
  assert.deepEqual([asked, c.waits], [[], []]);
});

test('the pace: that many seconds between two pages from one site, clicks included; other sites and a pace of 0 don’t wait', async () => {
  const c = clock();
  const s = setup({ robots: false, pace: 4 });
  const { chat } = stepChat(s);
  const ctx = { chat };
  await rules.before(ctx, 'https://shop.example.com/a');
  assert.deepEqual(c.waits, [], 'the first page of a site goes at once');
  await rules.before(ctx, 'https://shop.example.com/b');
  assert.deepEqual(c.waits, [4000]);
  // Time that already passed counts.
  c.tick(1500);
  await rules.before(ctx, 'https://shop.example.com/c');
  assert.deepEqual(c.waits, [4000, 2500]);
  // Another site has its own turn.
  await rules.before(ctx, 'https://news.example.org/x');
  assert.deepEqual(c.waits, [4000, 2500]);
  // A click in a page of the site waits its turn too (browser_click).
  BT._test.setDeps({ engine: () => 'claude-code', mayOwn: () => false, browser: () => ({ pick: (id) => Number(id) || 3, ownOf: () => '', list: () => [{ tab: 3, own: '', url: 'https://shop.example.com/c' }], click: async () => ({ clicked: 'Next', page: { tab: 3, url: 'https://shop.example.com/d', title: 'T', text: 'page', more: 0, controls: [] } }) }) });
  await BT.family.records.find((x) => x.id === 'browser_click').run({ tab: 3, target: 'Next' }, ctx);
  assert.deepEqual(c.waits, [4000, 2500, 4000]);

  // A pace of 0 is allowed and waits for nothing.
  const c2 = clock();
  const fast = setup({ robots: false, pace: 0 });
  const f = stepChat(fast);
  for (const u of ['a', 'b', 'c']) await rules.before({ chat: f.chat }, `https://shop.example.com/${u}`);
  assert.deepEqual(c2.waits, []);
});

test('robots.txt followed: a site’s Crawl-delay raises the pace; not followed, it doesn’t', async () => {
  let t = 5_000_000;
  const waits = [];
  rules._test.setDeps({ robots: async () => ({ allowed: true, delay: 7, rule: null, down: false }), now: () => t, sleep: async (ms) => (waits.push(ms), (t += ms)) });
  const s = setup({ robots: true, pace: 2 });
  const { chat } = stepChat(s);
  await rules.before({ chat }, 'https://slow.example.com/1');
  await rules.before({ chat }, 'https://slow.example.com/2');
  assert.deepEqual(waits, [7000]);
  const s2 = setup({ robots: false, pace: 2 });
  const two = stepChat(s2);
  await rules.before({ chat: two.chat }, 'https://other.example.com/1');
  await rules.before({ chat: two.chat }, 'https://other.example.com/2');
  assert.deepEqual(waits, [7000, 2000]);
});

test('a site whose robots.txt answers with a server error is left for now, and said', async () => {
  clock();
  rules._test.setDeps({ robots: async () => ({ allowed: false, delay: null, rule: 'Disallow: /', down: true }) });
  const s = setup({ robots: true, pace: 0 });
  const { chat } = stepChat(s);
  assert.match(await rules.before({ chat }, 'https://down.example.com/1'), /robots\.txt couldn’t be read \(the site answered with a server error\)[^]*didn’t open the page/);
});

test('read_site keeps to it too', async () => {
  clock();
  web.robotsCache.clear();
  const s = setup({ robots: true, pace: 0 });
  const { chat } = stepChat(s);
  const r = await SA.family.records.find((x) => x.id === 'read_site').run({ url: `${origin}/private/list` }, { chat });
  assert.equal(r.ok, false);
  assert.match(r.text, /follows robots\.txt, so Kea didn’t open it/);
});

test('the choice ends with the run: a step’s job of a run that ended has no rules left', async () => {
  clock();
  const s = setup({ robots: true, pace: 3 });
  const { run, chat } = stepChat(s);
  assert.deepEqual(rules.rulesFor({ chat }), { robots: true, pace: 3, name: 'Weekly ideas' });
  s.runner.stop(run.id);
  assert.equal(rules.rulesFor({ chat }), null);
});

// ---------- What no pipeline can choose ----------
test('no pipeline can choose to solve a check, disguise itself or get around a block: the description has no such field', () => {
  const p = F.check({ ...design(), web: { robots: false, pace: 0, captcha: 'solve', disguise: true, userAgent: 'Mozilla/5.0 Chrome', proxy: 'http://x', retryBlocked: true } });
  assert.deepEqual(p.web, { robots: false, pace: 0 });
  // A refusal reads the same for a run with rules as without: said plainly, never worked around.
  const page = { tab: 3, url: 'https://shop.example.com/x', title: 'Blocked', text: '', more: 0, controls: [], status: 403 };
  assert.match(BT.stops(page), /refused|error/i);
});
