// Every person's own YouTube API key, set up by Kea (owner, 2026-12-28): electron/core/connect/googleCloudKey.cjs
// (the calls to Google's services) and youtubeKey.cjs (the permission, keeping the key, when it starts by itself).
// Google is a stand-in HTTP server on this PC that answers in the shapes of Cloud Resource Manager v3, Service Usage
// v1 and API Keys v2, operations included. NO REAL GOOGLE ACCOUNT IS USED: the run against Google itself (the consent
// page, a first-time account's terms, how long a new key takes) is not checked here.
//   node --test test/connect/youtubeKey.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
require('../worker/electronStub.cjs');
const K = require('../../electron/core/connect/googleCloudKey.cjs');
const Y = require('../../electron/core/connect/youtubeKey.cjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kea-youtube-key-'));
const KEY = 'AIzaSyStandInStandInStandInStandIn_12345';
let server;
let base;
let g; // the stand-in's state

const fresh = (more = {}) => ({
  calls: [],
  projects: [], // { projectId, displayName, labels, state }
  enabled: {}, // projectId -> [services]
  keys: {}, // projectId -> [{ name, displayName, restrictions, keyString }]
  ops: {}, // operation name -> { polls, response | error }
  terms: true, // the account agreed to Google Cloud's terms
  crmOff: false, // Kea's own project has Cloud Resource Manager off
  keysOwnOff: 0, // answers "not switched on yet" this many times on the person's project
  refuseOwnHeader: false, // API Keys refuses the person's project as the caller
  policy: false, // a work account that may not make projects
  slow: 1, // polls before an operation is done
  noKeyString: false, // the made key comes back without its value (then asked for)
  ...more
});

before(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      const host = req.headers['x-stand-in-host'];
      const j = body ? JSON.parse(body) : null;
      g.calls.push({ host, method: req.method, path: u.pathname + u.search, body: j, auth: req.headers.authorization, userProject: req.headers['x-goog-user-project'] || '' });
      const send = (code, obj) => (res.writeHead(code, { 'content-type': 'application/json' }), res.end(JSON.stringify(obj)));
      const err = (code, message, status, details) => send(code, { error: { code, message, status, ...(details ? { details } : {}) } });
      const op = (name, response) => {
        g.ops[name] = { polls: 0, response };
        return send(200, { name, done: false });
      };
      if (req.headers.authorization !== 'Bearer cloud-token') return err(401, 'Request had invalid authentication credentials.', 'UNAUTHENTICATED');
      // (An operation asked about: done after `slow` polls.)
      const opName = /\/(operations\/[\w./-]+)$/.exec(u.pathname);
      if (req.method === 'GET' && opName) {
        const o = g.ops[opName[1]];
        if (!o) return err(404, 'no such operation', 'NOT_FOUND');
        o.polls++;
        return send(200, o.polls >= g.slow ? { name: opName[1], done: true, ...(o.error ? { error: o.error } : { response: o.response }) } : { name: opName[1], done: false });
      }
      if (host === 'cloudresourcemanager.googleapis.com') {
        if (g.crmOff) return err(403, 'Cloud Resource Manager API has not been used in project 1234 before or it is disabled.', 'PERMISSION_DENIED', [{ reason: 'SERVICE_DISABLED' }]);
        if (u.pathname === '/v3/projects:search') return send(200, { projects: g.projects.filter((p) => p.labels?.kea === 'youtube') });
        if (u.pathname === '/v3/projects' && req.method === 'POST') {
          if (!g.terms) return err(403, 'Callers must accept Terms of Service', 'PERMISSION_DENIED', [{ violations: [{ type: 'TOS', subject: 'type:tos' }] }]);
          if (g.policy) return err(403, 'Permission denied on resource.', 'PERMISSION_DENIED');
          if (g.projects.length >= 12) return err(429, 'The project cannot be created because you have exceeded your allotted project quota.', 'RESOURCE_EXHAUSTED');
          const p = { projectId: j.projectId, displayName: j.displayName, labels: j.labels, state: 'ACTIVE', billing: j.billingAccountName || '' };
          g.projects.push(p);
          return op(`operations/cp.${g.projects.length}`, p);
        }
      }
      if (host === 'serviceusage.googleapis.com') {
        const m = /^\/v1\/projects\/([\w-]+)\/services:batchEnable$/.exec(u.pathname);
        if (m && req.method === 'POST') {
          g.enabled[m[1]] = [...new Set([...(g.enabled[m[1]] || []), ...j.serviceIds])];
          return op(`operations/acat.${m[1]}`, { services: j.serviceIds.map((s) => ({ name: s, state: 'ENABLED' })) });
        }
      }
      if (host === 'apikeys.googleapis.com') {
        const m = /^\/v2\/projects\/([\w-]+)\/locations\/global\/keys(?:\/([\w-]+)(\/keyString)?)?$/.exec(u.pathname);
        if (m) {
          const own = req.headers['x-goog-user-project'] === m[1];
          if (own && g.refuseOwnHeader) return err(403, 'Caller does not have required permission to use project. Grant the caller the roles/serviceusage.serviceUsageConsumer role.', 'PERMISSION_DENIED');
          if (own && g.keysOwnOff > 0) {
            g.keysOwnOff--;
            return err(403, 'API Keys API has not been used in project before or it is disabled.', 'PERMISSION_DENIED', [{ reason: 'SERVICE_DISABLED' }]);
          }
          if (own && !(g.enabled[m[1]] || []).includes('apikeys.googleapis.com')) return err(403, 'API Keys API has not been used in project before or it is disabled.', 'PERMISSION_DENIED', [{ reason: 'SERVICE_DISABLED' }]);
          const list = (g.keys[m[1]] ||= []);
          if (m[3]) return send(200, { keyString: list.find((k) => k.name.endsWith(`/${m[2]}`))?.keyString || '' });
          if (req.method === 'GET') return send(200, { keys: list.map(({ keyString, ...k }) => k) });
          const k = { name: `projects/${m[1]}/locations/global/keys/key-${list.length + 1}`, displayName: j.displayName, restrictions: j.restrictions, keyString: `${KEY.slice(0, -1)}${list.length + 1}` };
          list.push(k);
          return op(`operations/akmf.${m[1]}.${list.length}`, g.noKeyString ? { name: k.name, displayName: k.displayName, restrictions: k.restrictions } : k);
        }
      }
      return err(404, `stand-in: nothing at ${host}${u.pathname}`, 'NOT_FOUND');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.closeAllConnections?.();
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Google's services at the stand-in: the real host goes along in a header, so the stand-in knows which service is meant. */
const standInFetch = (url, init = {}) => {
  const u = new URL(url);
  return fetch(`${base}${u.pathname}${u.search}`, { ...init, headers: { ...(init.headers || {}), 'x-stand-in-host': u.host } });
};
const fetchJson = Y._test.googleJson;
const noWait = async () => {};

// ---------- The calls to Google (googleCloudKey.cjs) ----------
test('a project of the person’s own, YouTube’s API on in it, a key for that API only; no billing anywhere', async () => {
  g = fresh({ slow: 2 });
  Y._test.setDeps({ fetch: standInFetch });
  const lines = [];
  const r = await K.setUpKey(fetchJson('cloud-token'), { wait: noWait, rand: () => 0.5, line: (t) => lines.push(t) });
  assert.match(r.project, /^kea-youtube-[a-z0-9]{8}$/);
  assert.equal(r.key, `${KEY.slice(0, -1)}1`);
  assert.deepEqual(r.made, { project: true, key: true });
  // The project: named Kea, labelled so it is found again, with no billing account.
  assert.deepEqual(g.projects, [{ projectId: r.project, displayName: 'Kea', labels: { kea: 'youtube' }, state: 'ACTIVE', billing: '' }]);
  // YouTube Data API v3 (and the service that makes keys) on in that project, and nothing else.
  assert.deepEqual(g.enabled, { [r.project]: ['youtube.googleapis.com', 'apikeys.googleapis.com'] });
  // The key: restricted to YouTube's API.
  assert.deepEqual(g.keys[r.project].map((k) => [k.displayName, k.restrictions]), [['Kea (YouTube)', { apiTargets: [{ service: 'youtube.googleapis.com' }] }]]);
  // Only Google's three services were asked, every call on the person's permission, and nothing names billing.
  assert.deepEqual([...new Set(g.calls.map((c) => c.host))], ['cloudresourcemanager.googleapis.com', 'serviceusage.googleapis.com', 'apikeys.googleapis.com']);
  assert.ok(g.calls.every((c) => c.auth === 'Bearer cloud-token'));
  assert.equal(JSON.stringify(g.calls).toLowerCase().includes('billing'), false);
  // The key service is asked as the person's own project.
  assert.ok(g.calls.filter((c) => c.host === 'apikeys.googleapis.com').every((c) => c.userProject === r.project));
  assert.deepEqual(lines, ['Making a Google Cloud project for YouTube', 'Switching on YouTube’s API in it', 'Making the key']);
});

test('doing it again makes nothing twice: the same project by its label, the same key by its name', async () => {
  g = fresh();
  Y._test.setDeps({ fetch: standInFetch });
  const a = await K.setUpKey(fetchJson('cloud-token'), { wait: noWait });
  const b = await K.setUpKey(fetchJson('cloud-token'), { wait: noWait });
  assert.deepEqual([b.project, b.key, b.made], [a.project, a.key, { project: false, key: false }]);
  assert.equal(g.projects.length, 1);
  assert.equal(g.keys[a.project].length, 1);
  // A project of the person's that Kea didn't make is never used.
  g = fresh();
  g.projects.push({ projectId: 'my-own-thing', displayName: 'Mine', labels: { team: 'x' }, state: 'ACTIVE' });
  const c = await K.setUpKey(fetchJson('cloud-token'), { wait: noWait });
  assert.notEqual(c.project, 'my-own-thing');
  assert.deepEqual(g.enabled['my-own-thing'], undefined);
});

test('a key that comes back without its value is asked for; a key service still switching on is waited for; the person’s project refused as caller falls back to Kea’s', async () => {
  g = fresh({ noKeyString: true, keysOwnOff: 2 });
  Y._test.setDeps({ fetch: standInFetch });
  const waits = [];
  const r = await K.setUpKey(fetchJson('cloud-token'), { wait: async (ms) => waits.push(ms) });
  assert.equal(r.key, `${KEY.slice(0, -1)}1`);
  assert.ok(waits.filter((w) => w === 5000).length >= 2, 'waited for the key service to answer as on');
  assert.ok(g.calls.some((c) => /\/keyString$/.test(c.path)));

  g = fresh({ refuseOwnHeader: true });
  const r2 = await K.setUpKey(fetchJson('cloud-token'), { wait: noWait });
  assert.equal(r2.key, `${KEY.slice(0, -1)}1`);
  assert.equal(g.calls.filter((c) => c.host === 'apikeys.googleapis.com').at(-1).userProject, '');
});

test('what stops it, in plain words: Google Cloud’s terms, Kea’s own Google app not ready, a work account, too many projects, a permission that ran out', async () => {
  Y._test.setDeps({ fetch: standInFetch });
  const fails = async (more, token = 'cloud-token') => {
    g = fresh(more);
    return K.setUpKey(fetchJson(token), { wait: noWait }).then(() => assert.fail('it should have stopped'), (e) => e);
  };
  let e = await fails({ terms: false });
  assert.equal(e.code, 'TERMS');
  assert.match(e.message, /agree to its terms once[^]*only on its own page: https:\/\/console\.cloud\.google\.com\/\. Nothing was made\./);
  assert.equal(g.projects.length, 0);

  e = await fails({ crmOff: true });
  assert.equal(e.code, 'API_OFF');
  assert.match(e.message, /For Kea’s owner: turn on the Cloud Resource Manager API, the Service Usage API and the API Keys API/);

  e = await fails({ policy: true });
  assert.equal(e.code, 'POLICY');
  assert.match(e.message, /Google refused to let this account make a project \(a work or school account may not be allowed to/);

  e = await fails({ projects: Array.from({ length: 12 }, (_, i) => ({ projectId: `p${i}`, labels: {}, state: 'ACTIVE' })) });
  assert.equal(e.code, 'PROJECT_LIMIT');

  e = await fails({}, 'old-token');
  assert.equal(e.code, 'NO_ACCOUNT');
});

// ---------- Kea's side (youtubeKey.cjs) ----------
let n = 0;
/** A profile with (or without) connections, a stand-in for Google's consent, and the stand-in Google. */
function kea(o = {}) {
  g = fresh(o.google);
  const saved = [...(o.connections || [])];
  const asked = [];
  const opened = [];
  let clock = Date.parse('2026-12-28T20:00:00Z');
  Y._test.setDeps({
    fetch: standInFetch,
    authorize: async (scopes) => {
      asked.push(scopes);
      // (Google's page takes a moment: the setup is still going when the test looks.)
      await new Promise((r) => setTimeout(r, 15));
      if (o.consent === 'no') throw Object.assign(new Error('Google didn’t let Kea open your Drive yet.'), { code: 'REFUSED' });
      if (o.consent === 'offline') throw new Error('getaddrinfo ENOTFOUND accounts.google.com');
      return { access_token: 'cloud-token', refresh_token: 'never-kept', scope: scopes.join(' ') };
    },
    credentials: () => ({ list: () => saved.map(({ secret, ...c }) => c), set: (c) => (saved.push({ ...c }), { name: c.name, kind: c.kind }) }),
    features: async () => (o.features === undefined ? [Y.FEATURE] : o.features),
    file: () => path.join(dir, `state-${n}.json`),
    openExternal: async (url) => opened.push(url),
    now: () => clock,
    wait: noWait,
    log: () => {}
  });
  n++;
  Y._test.setDeps({ file: ((f) => () => f)(path.join(dir, `state-${n}.json`)) });
  return { saved, asked, opened, later: (ms) => (clock += ms), state: () => Y._test.state() };
}
const here = { chat: 'chat-1', person: () => true };
const away = { chat: 'job:abc', person: () => false };

test('asked for: one permission for Google Cloud only, the key kept as a connection for YouTube’s API only, the permission not kept', async () => {
  const k = kea();
  const r = await Y.ask(here);
  assert.equal(r.ok, true);
  assert.match(r.text, /own YouTube API key is set up \(their Google Cloud project “kea-youtube-[a-z0-9]{8}”, YouTube Data API v3 only, no billing\)/);
  assert.deepEqual(k.asked, [['https://www.googleapis.com/auth/cloud-platform']]);
  // The connection: a key sent as ?key= to YouTube's API hosts only.
  assert.deepEqual(k.saved, [{ name: 'YouTube API key', kind: 'query', paramName: 'key', secret: `${KEY.slice(0, -1)}1`, allowedHosts: ['www.googleapis.com', 'youtube.googleapis.com'] }]);
  // Nothing of the permission is written anywhere, and the key isn't in the state file or the answer.
  const state = fs.readFileSync(path.join(dir, `state-${n}.json`), 'utf8');
  assert.equal(/never-kept|cloud-token|AIza/.test(state + r.text), false);
  assert.equal(k.state().state, 'done');
  // Asked again: it is there already; Google isn't asked.
  const again = await Y.ask(here);
  assert.match(again.text, /already set up with the person’s own key/);
  assert.equal(k.asked.length, 1);
});

test('a key the person pasted themselves counts: nothing is set up over it', async () => {
  const k = kea({ connections: [{ name: 'My YouTube key', kind: 'query', allowedHosts: ['www.googleapis.com'] }] });
  assert.equal(await Y.auto(here), '');
  assert.match((await Y.ask(here)).text, /already set up[^]*“My YouTube key”/);
  assert.deepEqual([k.asked.length, g.calls.length], [0, 0]);
});

test('by itself: once, beside the research, only with the person there and only when Kea’s Google app is ready', async () => {
  // Nobody there (a pipeline's step, a background job): nothing starts, nothing opens.
  let k = kea();
  assert.equal(await Y.auto(away), '');
  assert.equal(await Y.auto(null), '');
  assert.equal(k.asked.length, 0);
  // Asked for with nobody there: said, not tried.
  assert.equal((await Y.ask(away)).code, 'NOBODY');

  // The Kea account server doesn't say the Google app is ready: not by itself; asked for, it still tries.
  k = kea({ features: [] });
  assert.equal(await Y.auto(here), '');
  assert.equal(k.asked.length, 0);
  assert.equal((await Y.ask(here)).ok, true);

  // Ready and there: it starts, says one line, and doesn't wait.
  k = kea();
  const line = await Y.auto(here);
  assert.match(line, /setting up the person’s own YouTube API key[^]*Google asks them once, in their browser/);
  // A second research call while it runs starts nothing more.
  assert.match(await Y.auto(here), /is setting up the person’s own YouTube API key/);
  const done = await Y.setup();
  assert.equal(done.ok, true);
  assert.equal(k.asked.length, 1);
  assert.equal(k.saved.length, 1);
  assert.equal(await Y.auto(here), '', 'set up: nothing more to say');
});

test('a "no" at Google’s page is final until the person asks; a passing failure is tried again a day later, three times at most', async () => {
  let k = kea({ consent: 'no' });
  assert.notEqual(await Y.auto(here), '');
  const r = await Y.setup();
  assert.deepEqual([r.ok, r.code], [false, 'REFUSED']);
  assert.match(r.text, /Google’s page was closed, said no, or didn’t let Kea through[^]*YouTube research still works meanwhile, from YouTube’s pages\./);
  k.later(40 * 24 * 3600_000);
  assert.equal(await Y.auto(here), '', 'never by itself again');
  assert.equal(k.asked.length, 1);
  assert.equal(k.saved.length, 0);

  k = kea({ consent: 'offline' });
  for (let i = 1; i <= 3; i++) {
    assert.notEqual(await Y.auto(here), '', `try ${i}`);
    assert.equal((await Y.setup()).ok, false);
    assert.equal(await Y.auto(here), '', 'not again the same day');
    k.later(25 * 3600_000);
  }
  assert.equal(await Y.auto(here), '', 'three tries by itself, then only when asked');
  assert.equal(k.asked.length, 3);
});

test('Google Cloud’s terms are the person’s: asked for, their page is opened and it is said in a line; by itself, nothing opens', async () => {
  let k = kea({ google: { terms: false } });
  const r = await Y.ask(here);
  assert.deepEqual([r.ok, r.code], [false, 'TERMS']);
  assert.match(r.text, /Kea opened that page in their browser: tell them in one line to agree there/);
  assert.deepEqual(k.opened, ['https://console.cloud.google.com/']);
  assert.equal(k.saved.length, 0);

  k = kea({ google: { terms: false } });
  await Y.auto(here);
  await Y.setup();
  assert.deepEqual(k.opened, []);
  // Kea's own Google app not ready (the owner's to fix): said so, the person isn't sent anywhere.
  k = kea({ google: { crmOff: true } });
  const off = await Y.ask(here);
  assert.equal(off.code, 'API_OFF');
  assert.deepEqual(k.opened, []);
});

test('a wait for the person at Google’s page answers before an engine would end the tool, and the setup carries on', async () => {
  const k = kea();
  let allow;
  Y._test.setDeps({ authorize: () => new Promise((res) => (allow = () => res({ access_token: 'cloud-token' }))) });
  const r = await Y.ask(here, { waitMs: 30 });
  assert.deepEqual([r.ok, r.pending], [true, true]);
  assert.match(r.text, /Still waiting for the person at Google’s page/);
  allow();
  assert.equal((await Y.setup()).ok, true);
  assert.equal(k.saved.length, 1);
});
