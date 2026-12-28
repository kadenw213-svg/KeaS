// A person's own YouTube API key, made for them (owner, 2026-12-28: "make Kea set up each person with their own
// key"): a Google Cloud project of their own, YouTube Data API v3 switched on in it, and an API key that works for
// that API only. Google gives every project its own daily allowance for YouTube's API (10,000 units), so nobody
// shares one.
//
// Through Google's own services, on a permission the person gives once in their browser, never through Google's
// console in a browser of Kea's: Google refuses a sign-in inside an app's own browser (docs/contracts/realbrowser.md),
// and Kea doesn't pass as another one. The calls:
//   Cloud Resource Manager v3   projects:search (one Kea made before, by its label), projects.create
//   Service Usage v1            services:batchEnable (youtube.googleapis.com, apikeys.googleapis.com)
//   API Keys v2                 keys.list, keys.create (restricted to youtube.googleapis.com), keys.getKeyString
// All three take the scope https://www.googleapis.com/auth/cloud-platform (there is no narrower one for them).
// Billing is never touched: YouTube's API needs none, and nothing here names a billing account.
//
// Doing it again is safe: the project Kea made is found by its label and the key by its name, so a second PC, or a
// try after one that stopped halfway, ends with the same project and the same key.
//
// What only the person can do, said in plain words by `keyProblem`: agree to Google Cloud's terms the first time
// their account uses it (Google takes that only on its own page). Everything else is Kea's.
// Pure over `fetchJson(url, init)` (the person's Google permission, or a stand-in in tests):
// test/connect/googleCloudKey.test.mjs.
'use strict';

const SCOPE = 'https://www.googleapis.com/auth/cloud-platform';
const CRM = 'https://cloudresourcemanager.googleapis.com';
const USAGE = 'https://serviceusage.googleapis.com';
const KEYS = 'https://apikeys.googleapis.com';
const YOUTUBE = 'youtube.googleapis.com';
const LABEL = { kea: 'youtube' };
const PROJECT_NAME = 'Kea';
const KEY_NAME = 'Kea (YouTube)';
const CONSOLE = 'https://console.cloud.google.com/';

const TERMS = /terms of service|tos_violation|must accept|accept the terms/i;
const API_OFF = /has not been used in project|it is disabled|SERVICE_DISABLED|accessNotConfigured/i;
const NO_SCOPE = /insufficient (authentication )?scopes|insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i;
const TOO_MANY = /exceeded your allotted project quota|project quota|too many projects/i;

const plain = (message, more = {}) => Object.assign(new Error(message), { plain: true, ...more });

/**
 * Google's error in words the person (or Kea's owner) can act on. `code`: TERMS (theirs to agree to, once), API_OFF
 * (Kea's own Google project isn't ready: the owner's), SCOPE, NO_ACCOUNT, PROJECT_LIMIT, POLICY (a work or school
 * account that may not make projects), BUSY, or none.
 */
function keyProblem(err, step = '') {
  if (err && err.plain) return err;
  const msg = String((err && err.message) || err || '');
  const status = err && err.status;
  const e = (() => {
    if (TERMS.test(msg)) return plain(`Google Cloud asks the person to agree to its terms once before it makes a project, and takes that only on its own page: ${CONSOLE}. Nothing was made.`, { status, code: 'TERMS' });
    // (Kea's own Google project calls these services for the person: they are switched on there once, by Kea's owner.)
    if (API_OFF.test(msg)) return plain('Kea’s own Google app isn’t ready to set this up yet. (For Kea’s owner: turn on the Cloud Resource Manager API, the Service Usage API and the API Keys API in Kea’s Google Cloud project.)', { status, code: 'API_OFF' });
    if (status === 401 || (err && err.code === 'NO_ACCOUNT')) return plain('Google didn’t take Kea’s permission (it may have run out). Ask for the setup again.', { status, code: 'NO_ACCOUNT' });
    if (NO_SCOPE.test(msg) || (err && err.code === 'SCOPE')) return plain('Kea doesn’t have the person’s permission to set up Google Cloud for them.', { status, code: 'SCOPE' });
    if (TOO_MANY.test(msg)) return plain('The person’s Google account already has as many Google Cloud projects as Google allows, so Kea couldn’t make one for YouTube.', { status, code: 'PROJECT_LIMIT' });
    if (status === 403) return plain(`Google refused to let this account ${step || 'set this up'} (a work or school account may not be allowed to; a personal Google account is).${msg ? ` Google said: ${msg.slice(0, 200)}` : ''}`, { status, code: 'POLICY' });
    if (status === 429 || /rate limit|quota/i.test(msg)) return plain('Google asked Kea to slow down. Try the setup again in a few minutes.', { status, code: 'BUSY' });
    return plain(`Google didn’t ${step || 'finish the setup'}${msg ? `: ${msg.slice(0, 200)}` : ''}.`, { status });
  })();
  e.cause = err;
  return e;
}

const json = (body) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const newProjectId = (rand) => `kea-youtube-${Array.from({ length: 8 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(rand() * 36)]).join('')}`;

/**
 * Wait for one of Google's long-running operations: asked again every `everyMs` until it says done, at most
 * `tries` times. → its `response`. Its `error` is thrown as Google's own.
 */
async function finished(fetchJson, base, op, { wait, tries = 40, everyMs = 1500, init } = {}) {
  let o = op || {};
  for (let i = 0; !o.done && i < tries; i++) {
    if (!o.name) throw plain('Google answered without saying what it started.');
    await wait(everyMs);
    o = (await fetchJson(`${base}/${o.name}`, init)) || {};
  }
  if (!o.done) throw plain('Google is taking longer than usual. Ask for the setup again in a few minutes: it carries on from where it is.', { code: 'BUSY' });
  if (o.error) throw Object.assign(new Error(String(o.error.message || 'Google reported an error.')), { status: o.error.code === 7 ? 403 : o.error.code === 8 ? 429 : undefined });
  return o.response || {};
}

/** The project Kea made for this person before (by its label), or null. */
async function findProject(fetchJson) {
  const r = await fetchJson(`${CRM}/v3/projects:search?query=${encodeURIComponent(`labels.kea:${LABEL.kea} state:ACTIVE`)}&pageSize=10`);
  const p = ((r && r.projects) || []).find((x) => x && x.projectId && (!x.state || x.state === 'ACTIVE') && x.labels && x.labels.kea === LABEL.kea);
  return p ? String(p.projectId) : null;
}

/**
 * Set it up. → { key, project, made: { project, key } } (what was made now, as opposed to found).
 *   o.wait(ms)        a pause (tests: none)
 *   o.rand()          0..1, for the new project's id
 *   o.line(text)      what Kea is doing, as it goes
 */
async function setUpKey(fetchJson, o = {}) {
  const wait = o.wait || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const line = o.line || (() => {});
  const made = { project: false, key: false };
  let step = 'look for a project';
  try {
    // 1. The project: the one Kea made before, else a new one. No billing account is named, here or anywhere.
    let project = await findProject(fetchJson);
    if (!project) {
      step = 'make a project';
      line('Making a Google Cloud project for YouTube');
      const id = newProjectId(o.rand || Math.random);
      const p = await finished(fetchJson, `${CRM}/v3`, await fetchJson(`${CRM}/v3/projects`, json({ projectId: id, displayName: PROJECT_NAME, labels: LABEL })), { wait });
      project = String(p.projectId || id);
      made.project = true;
    }
    // 2. YouTube's API (and the service that makes keys) switched on in it. Already on: Google answers done.
    step = 'switch on YouTube’s API';
    line('Switching on YouTube’s API in it');
    await finished(fetchJson, `${USAGE}/v1`, await fetchJson(`${USAGE}/v1/projects/${project}/services:batchEnable`, json({ serviceIds: [YOUTUBE, 'apikeys.googleapis.com'] })), { wait });
    // 3. The key: the one Kea made before, else a new one, for YouTube's API only.
    // (Asked as the person's own project, where the key service was just switched on; when Google refuses that
    // header, as Kea's.)
    step = 'make an API key';
    line('Making the key');
    const own = { headers: { 'x-goog-user-project': project } };
    const keys = async (path, init = {}) => {
      const withOwn = { ...init, headers: { ...(init.headers || {}), ...own.headers } };
      // (A service switched on a moment ago can take a minute to answer as on.)
      for (let i = 0; ; i++) {
        try {
          return await fetchJson(`${KEYS}/v2/${path}`, own.off ? init : withOwn);
        } catch (e) {
          const off = API_OFF.test(String((e && e.message) || ''));
          if (off && i < 4) {
            await wait(5000);
            continue;
          }
          if ((off || (e && e.status === 403)) && !own.off) {
            own.off = true;
            i = -1;
            continue;
          }
          throw e;
        }
      }
    };
    const parent = `projects/${project}/locations/global`;
    const have = (((await keys(`${parent}/keys?pageSize=50`)) || {}).keys || []).find((k) => k && k.displayName === KEY_NAME && !k.deleteTime);
    let k = have;
    if (!k) {
      const op = await keys(`${parent}/keys`, json({ displayName: KEY_NAME, restrictions: { apiTargets: [{ service: YOUTUBE }] } }));
      k = await finished((url, init) => keys(url.slice(`${KEYS}/v2/`.length), init || {}), `${KEYS}/v2`, op, { wait });
      made.key = true;
    }
    let value = String(k.keyString || '');
    if (!value && k.name) value = String(((await keys(`${k.name}/keyString`)) || {}).keyString || '');
    if (!/^[A-Za-z0-9_-]{20,}$/.test(value)) throw plain('Google made the key but didn’t hand it over. Ask for the setup again: Kea finds the key it made.');
    return { key: value, project, made };
  } catch (err) {
    throw keyProblem(err, step);
  }
}

module.exports = { SCOPE, CONSOLE, YOUTUBE, KEY_NAME, PROJECT_NAME, LABEL, setUpKey, keyProblem, findProject, _test: { newProjectId, finished } };
