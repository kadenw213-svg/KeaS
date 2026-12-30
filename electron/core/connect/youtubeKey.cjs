// Every person gets their own YouTube API key, set up by Kea (owner, 2026-12-28). The work itself is
// googleCloudKey.cjs (Google's own services); this file is Kea's side of it:
//   - the permission: asked once, in the person's own browser, the way Kea's Google sign-in is (google.cjs
//     `authorize`: their browser, an answer on this PC, PKCE). Only Google Cloud's scope is asked for, the token is
//     used for this setup and thrown away: Kea keeps no lasting access to the person's Google Cloud;
//   - the key: saved encrypted in the connections store (credentials.cjs) as "YouTube API key", sent only to
//     YouTube's API. youtube_research uses it from then on (tools/builtin/youtube.cjs);
//   - when: the first time YouTube research wants the API and has no key (`auto`), and whenever the person asks
//     (`setup`). By itself it is tried once, and only in a chat the person is in, because Google's page opens in
//     their browser; a try that ended for a passing reason (Google busy, no internet) is made again a day later,
//     three times at most. After a "no", or when Google refuses the account, only the person's asking tries again;
//   - never in the way: the try runs beside the research, which reads YouTube's pages (or the shared sign-in)
//     meanwhile, and a failure is one line.
// By itself it starts only when the Kea account server says Kea's Google app is ready for it (the feature
// "youtubeKeySetup": Kea's own Google project has the three services on that this asks for the person). Asked for,
// it always tries.
// No AI is called, so nothing is recorded as AI usage.
'use strict';
const path = require('path');
const K = require('./googleCloudKey.cjs');

const NAME = 'YouTube API key';
const HOSTS = ['www.googleapis.com', 'youtube.googleapis.com'];
const FEATURE = 'youtubeKeySetup';
const AGAIN_MS = 24 * 3600_000;
const MAX_AUTO = 3;
// (An engine ends a tool call that stays silent for about five minutes: a wait for the person answers before that.)
const ASK_WAIT_MS = 240_000;

let deps = {
  authorize: (scopes) => require('./google.cjs').authorize(scopes),
  fetch: (url, init) => require('electron').net.fetch(url, init),
  credentials: () => require('./credentials.cjs').main(),
  features: () => require('../account/features.cjs').accountFeatures(),
  file: () => path.join(require('electron').app.getPath('userData'), 'youtube-key.json'),
  openExternal: (url) => require('electron').shell.openExternal(url),
  now: () => Date.now(),
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  log: (...a) => console.error('[youtube-key]', ...a)
};

// ---------- What this PC knows of the setup ----------
const read = () => {
  const { readJsonSafe } = require('../stateFile.cjs');
  const j = readJsonSafe(deps.file(), {}).value;
  return j && typeof j === 'object' ? j : {};
};
const write = (j) => require('../stateFile.cjs').writeJsonSafe(deps.file(), j);

/** The person's own key connection, however it got there (made here, or one they pasted), or null. */
function ownKey() {
  try {
    return deps.credentials().list().find((c) => c.kind === 'query' && /youtube/i.test(c.name)) || null;
  } catch {
    return null;
  }
}

/** Google's services on a permission that lasts for this setup only: fetchJson(url, init) → the answer, or throws Google's error. */
function googleJson(token) {
  return async (url, init = {}) => {
    const res = await deps.fetch(url, { ...init, headers: { ...(init.headers || {}), authorization: `Bearer ${token}` } });
    const text = await res.text();
    let j = null;
    try {
      j = text ? JSON.parse(text) : {};
    } catch {}
    if (res.ok && j) return j;
    const e = (j && j.error) || {};
    // (Google's reason codes go with its sentence: "FAILED_PRECONDITION", "TOS_VIOLATION", "SERVICE_DISABLED".)
    const words = [e.message, e.status, ...((e.details || []).map((d) => d && (d.reason || (d.violations || []).map((v) => v && v.type).join(' '))))].filter(Boolean).join(' ');
    throw Object.assign(new Error(words || `Google answered ${res.status}`), { status: res.status });
  };
}

let running = null;
/**
 * Set the key up now. → { ok, text, code? } in words for the AI to pass on. One at a time: a second call joins the
 * first. `line(text)`: what Kea is doing, as it goes.
 */
function setup({ line = () => {}, auto = false } = {}) {
  if (running) return running;
  const have = ownKey();
  if (have) return Promise.resolve({ ok: true, already: true, text: `YouTube’s API is already set up with the person’s own key (the connection “${have.name}”).` });
  const was = read();
  running = (async () => {
    try {
      line('Asking Google for permission in your browser');
      let t;
      try {
        t = await deps.authorize([K.SCOPE]);
      } catch (e) {
        const code = e && (e.code === 'NO_CLIENT' ? 'NO_CLIENT' : e.code === 'REFUSED' ? 'REFUSED' : '');
        throw Object.assign(new Error(code === 'NO_CLIENT' ? 'This copy of Kea has no Google sign-in, so it can’t set the key up.' : code === 'REFUSED' ? 'Google’s page was closed, said no, or didn’t let Kea through, so the key wasn’t set up.' : `Google’s sign-in didn’t finish (${String((e && e.message) || e).replace(/\.$/, '').slice(0, 160)}).`), { plain: true, code: code || 'SIGNIN' });
      }
      const r = await K.setUpKey(googleJson(t.access_token), { wait: deps.wait, line });
      // (The permission was for this setup: nothing of it is kept.)
      t = null;
      const saved = deps.credentials().set({ name: NAME, kind: 'query', paramName: 'key', secret: r.key, allowedHosts: HOSTS });
      write({ state: 'done', at: deps.now(), project: r.project, tries: (Number(was.tries) || 0) + 1 });
      return { ok: true, project: r.project, connection: saved && saved.name, text: `The person’s own YouTube API key is set up (their Google Cloud project “${r.project}”, YouTube Data API v3 only, no billing). Kea keeps it encrypted on this PC as the connection “${NAME}” and uses it for YouTube research from now on.` };
    } catch (err) {
      const e = err && err.plain ? err : K.keyProblem(err);
      const code = String(e.code || '');
      // (A passing reason is tried again by itself; a "no" or a refusal only when the person asks.)
      const passing = code === 'BUSY' || code === 'SIGNIN' || code === '';
      write({ state: 'failed', at: deps.now(), code, why: String(e.message).slice(0, 300), passing, tries: (Number(was.tries) || 0) + 1 });
      // (Google Cloud's terms: theirs to agree to, on Google's page. Opened for them when they asked.)
      if (code === 'TERMS' && !auto) await Promise.resolve(deps.openExternal(K.CONSOLE)).catch(() => {});
      deps.log('the setup stopped:', code || 'error', String(e.message).slice(0, 200));
      return { ok: false, code, text: `${e.message}${code === 'TERMS' && !auto ? ' Kea opened that page in their browser: tell them in one line to agree there and say when it’s done, then ask for the setup again.' : ''} YouTube research still works meanwhile, from YouTube’s pages.` };
    } finally {
      running = null;
    }
  })();
  return running;
}

/** Asked for by the person (youtube_research `what: "setup"`): waits for it, but not past what an engine allows a tool. */
async function ask(ctx, opts = {}) {
  const there = !!ctx && !!ctx.chat && (typeof ctx.person === 'function' ? ctx.person() === true : true);
  if (!ownKey() && !there) return { ok: false, code: 'NOBODY', text: 'Setting up the person’s own YouTube API key needs them once, in their browser (Google asks them to allow it), and no one is here now, so it wasn’t started. Carry on: YouTube research works without the key, from YouTube’s pages. The setup can be asked for again in a chat with them.' };
  const waitMs = opts.waitMs ?? ASK_WAIT_MS;
  let timer;
  const r = await Promise.race([setup(opts), new Promise((res) => (timer = setTimeout(() => res(null), waitMs)))]);
  clearTimeout(timer);
  return r || { ok: true, pending: true, text: 'Still waiting for the person at Google’s page in their browser. Nothing is wrong: it finishes by itself once they allow it; make the same call again to see how it went.' };
}

/**
 * The first time YouTube research wants the API and the person has no key of their own: start the setup beside it.
 * → a line for the answer ('' when nothing was started). Never waits for the setup and never throws.
 */
async function auto(ctx) {
  try {
    if (ownKey()) return '';
    if (running) return 'Kea is setting up the person’s own YouTube API key (Google asks them once in their browser); until it is done this is read another way.';
    const there = !!ctx && !!ctx.chat && typeof ctx.person === 'function' && ctx.person() === true;
    if (!there) return '';
    const s = read();
    const tries = Number(s.tries) || 0;
    if (s.state === 'done') return ''; // (set up here before, and the key was taken away since: the person's call.)
    if (s.state === 'failed' && (!s.passing || tries >= MAX_AUTO || deps.now() - (Number(s.at) || 0) < AGAIN_MS)) return '';
    if (!((await deps.features()) || []).includes(FEATURE)) return '';
    if (ownKey() || running) return '';
    setup({ auto: true }).catch(() => {});
    return 'Kea is setting up the person’s own YouTube API key so research gets exact numbers on their own allowance: Google asks them once, in their browser, to allow it. Tell them that in one line. This answer was read another way meanwhile.';
  } catch {
    return '';
  }
}

module.exports = { NAME, FEATURE, setup, ask, auto, ownKey, _test: { setDeps: (o) => ((deps = { ...deps, ...o }), (running = null)), state: read, googleJson } };
