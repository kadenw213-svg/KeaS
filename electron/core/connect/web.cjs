// Pipelines (Kea 0.133, phase 6): the web steps' main-process side. Everything a web step reads goes through here, on
// the person's own PC, never through anyone else's:
// - HTTP / API request (net.cjs: methods, bodies, sign-ins from saved credentials, pagination, poll until);
// - Fetch page / extract: plain GET or a hidden window that runs the page's scripts, then html.cjs reads it (text,
//   links, CSS fields, a table, a feed, JSON, meta tags and JSON-LD);
// - the Web agent's browser: a hidden window in its own session, which opens only the step's allowed sites (https, or a
//   local test server when "Allow local network" is on), reads pages with the class-site reader's extract(), clicks
//   with its read-only rules (core/logins/pageRead.cjs clickIn and NEVER: no submit, post, buy…, no typing), downloads
//   nothing, gets no permissions, and stops at a CAPTCHA;
// - robots.txt (cached a day per site) and the shared per-host rate limit (limiter.cjs) for all of them;
// - (Kea 0.137) never hanging: every call into a page has a time limit, a frozen page is reloaded once and then
//   skipped with a plain reason, loading waits for the HTML and a short settle, Stop closes every hidden window a run
//   opened (pageGuard.cjs); and pages read are reused within the run and for a few minutes (pageCache.cjs).
// Each call returns a log of what it read (address, status, size, time) for the run log.
// (Electron is loaded only when a window or IPC is needed, so tests run the HTTP and Fetch paths in plain Node.)
const electron = () => require('electron');
const fs = require('fs');
const path = require('path');
const net = require('./net.cjs');
const html = require('./html.cjs');
const { parseFeed } = require('../jobs/feeds.cjs');
const { parseRobots, robotsAllows } = require('./robots.cjs');
const { createLimiter, withBackoff, retryAfter } = require('./limiter.cjs');
const { parseAllowlist, siteAllowed } = require('./allowlist.cjs');
const { getConnection, mask } = require('./credAdapter.cjs');
// (Kea 0.137: no web step hangs on a page, and pages read are reused: pageGuard.cjs, pageCache.cjs.)
const guard = require('./pageGuard.cjs');
const pageCache = require('./pageCache.cjs');
// (Kea 0.139: a page's main content as Markdown, and whether a downloaded page needs its scripts: mainContent.cjs.)
const mainContent = require('./mainContent.cjs');

const limiter = createLimiter();
const ROBOTS_TTL = 24 * 3600 * 1000;
const robotsCache = new Map(); // origin -> { at, groups }
const runs = new Map(); // run id -> { aborts: Set<AbortController> }
// Hidden windows by run, so Stop closes a rendered "Read a web page" too (not only the agent's), and runs that were
// stopped, so a step reading several addresses doesn't go on to the next one.
const runWindows = new Map(); // run id -> Set<BrowserWindow>
const stoppedRuns = new Map(); // run id -> when it was stopped
const trackWindow = (run, w) => {
  if (!run || !w) return;
  let s = runWindows.get(run);
  if (!s) runWindows.set(run, (s = new Set()));
  s.add(w);
};
const isStopped = (run) => {
  const at = stoppedRuns.get(String(run));
  if (!at) return false;
  if (Date.now() - at < 3600_000) return true;
  stoppedRuns.delete(String(run));
  return false;
};
class StoppedError extends Error {
  constructor() {
    super('Stopped.');
    this.stopped = true;
  }
}
const version = () => {
  try {
    return electron().app.getVersion();
  } catch {
    return 'test';
  }
};
const ua = () => `Mozilla/5.0 (compatible; Kea/${version()}; +https://github.com/kadenw213-svg/Kea)`;
const isLocalUrl = (u) => {
  const h = net.hostOf(u);
  return /^(localhost|127\.|10\.|192\.168\.|169\.254\.|\[?::1\]?$)/.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h);
};
const runOf = (id) => {
  let r = runs.get(id);
  if (!r) runs.set(id, (r = { aborts: new Set() }));
  return r;
};
const signalFor = (id) => {
  const c = new AbortController();
  runOf(id).aborts.add(c);
  return c;
};

// ---------- robots.txt ----------
async function robotsFor(url, { allowLocal }) {
  const origin = new URL(url).origin;
  const have = robotsCache.get(origin);
  if (have && Date.now() - have.at < ROBOTS_TTL) return have;
  let entry;
  try {
    const res = await net.request({ method: 'GET', url: `${origin}/robots.txt` }, { allowLocal, timeoutMs: 10000, maxBytes: 512 * 1024, userAgent: ua() });
    // (RFC 9309: a missing robots.txt allows everything; a server error means "assume nothing is allowed" for now.)
    entry = res.status >= 500 ? { at: Date.now(), groups: [{ agents: ['*'], rules: [{ allow: false, path: '/' }], delay: null }], down: true } : res.ok ? { at: Date.now(), groups: parseRobots(res.body.toString('utf8')) } : { at: Date.now(), groups: [] };
  } catch {
    entry = { at: Date.now(), groups: [] };
  }
  robotsCache.set(origin, entry);
  return entry;
}
/**
 * Whether a site's robots.txt lets Kea read an address: { allowed, delay (seconds or null), rule, down }. For the
 * readers outside this file that a pipeline asks to follow robots.txt (logins/webRules.cjs).
 */
async function robotsCheck(url, { allowLocal = false } = {}) {
  const r = await robotsFor(url, { allowLocal });
  return { ...robotsAllows(r.groups, url, 'Kea'), down: !!r.down };
}

/**
 * Read one address politely: robots.txt (unless the step turned it off), then the site's turn in the shared queue
 * (gap: the step's, raised by Crawl-delay), with back-off on 429 and 503. `send()` does the request.
 */
async function polite(url, { run, robots = true, gapMs = 2000, allowLocal, maxPerRun = 60, retry = true, taskMs, again = false }, send) {
  let delay = null;
  if (robots) {
    const r = await robotsFor(url, { allowLocal });
    const ok = robotsAllows(r.groups, url, 'Kea');
    if (!ok.allowed) {
      const e = new Error(r.down ? `${net.hostOf(url)}’s robots.txt couldn’t be read (the site answered with a server error), so Kea doesn’t read it for now.` : `${net.hostOf(url)} asks programs not to read this page (robots.txt: ${ok.rule}), so Kea skipped it.`);
      e.robots = true;
      throw e;
    }
    delay = ok.delay;
  }
  const gap = Math.max(Number(gapMs) || 0, delay ? delay * 1000 : 0);
  // (`retry: false`: a request that changes things, sent once; audit L10.)
  // (A task that never ends can't hold the site's turn: after `taskMs` the next request to that site goes ahead.)
  return limiter.schedule(net.hostOf(url), () => (retry ? withBackoff(send) : send()), { gapMs: gap, run, maxPerRun, local: allowLocal && isLocalUrl(url), taskMs, again });
}

// ---------- Plain download first (Kea 0.139) ----------
// A page read without clicking is first downloaded as it is (net.cjs: every address and redirect checked, nothing to
// this computer or the home network unless the step allows it, the step's allowed sites on every hop), and opened in
// the hidden window only when it needs its scripts (mainContent.needsBrowser: an app shell, "enable JavaScript", a bot
// check, a block, little text, not a web page) or the download failed. Never with a signed-in session (its cookies
// live in the window's session).
const PLAIN_MS = 10_000;
const PLAIN_BYTES = 5 * 1048576;
const PLAIN_IDLE_MS = 2000; // (a page that starts and then stops sending: the window instead, not the whole wait)
/** The plain download: { res } or { why } (a failure the window may get past). Refusals, robots.txt and Stop throw. */
async function plainGet(url, { run, robots, gapMs, allowLocal, allowHop, httpsOnly = false, timeoutMs = PLAIN_MS }) {
  const ctrl = signalFor(run);
  try {
    // (Research stress test 2026-12-09: a 429 or 503 is waited out here as the site asks (Retry-After), then asked
    // again; before, the hidden window asked for the page again at once and took the "Too many requests" answer as
    // the page.)
    const res = await polite(url, { run, robots, gapMs, allowLocal, retry: true, taskMs: timeoutMs * 4 + 200_000 }, () => net.request({ method: 'GET', url, headers: { accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' } }, { allowLocal, timeoutMs, maxBytes: PLAIN_BYTES, userAgent: ua(), allowHop, signal: ctrl.signal, httpsOnly, idleMs: PLAIN_IDLE_MS }));
    return { res };
  } catch (e) {
    if (e?.robots || e?.refused !== undefined || isStopped(run) || e?.message === 'Stopped.' || /pages from .* in this run/.test(String(e?.message))) throw e;
    return { why: String(e?.message || e).replace(/\.$/, '') };
  } finally {
    endRun(run, ctrl);
  }
}
const NAV_LINKS = 'nav a[href], header a[href], footer a[href], aside a[href], [role=navigation] a[href], [role=banner] a[href], [role=contentinfo] a[href]';
/**
 * A downloaded page as the Web agent's reader gives it: title, text (its main content as Markdown without link
 * addresses, or the whole text), links (menus, headers, footers and sidebars marked nav), the sign-in flag. `main` says
 * whether the main content was used ('whole' when it fell back).
 */
function plainView(body, url, { content = 'main' } = {}) {
  const root = html.parse(body);
  const t = html.pageText(root);
  let text = t.text;
  let used = 'whole';
  if (content !== 'whole') {
    const m = mainContent.mainContent(root, url, { wholeText: t.text, links: false });
    text = m.text;
    used = m.used;
  }
  const nav = new Set(html.selectAll(root, NAV_LINKS).map((a) => html.absolute(a.attrs.href, url)));
  const links = html
    .links(root, url)
    .slice(0, 300)
    .map((l) => ({ text: l.text, url: l.url, ...(nav.has(l.url) ? { nav: true } : {}) }));
  return { url, title: t.title, text, links, signIn: !!html.selectOne(root, 'input[type=password]'), used, whole: t.text.length };
}

// ---------- What a page's answer means (research stress test 2026-12-09) ----------
// With "Run the page's scripts" on (the default), a page that answered 404, 429 or 500 was opened again at once in the
// hidden window and its error page was read as the page ("Not found…" became the item); a members page that sent Kea
// to the site's sign-in form gave the sign-in page as the content; JSON and plain text were opened again in the window.
/** Kinds of text a plain download gives as they are: never opened with scripts. */
const TEXT_TYPES = /^(application\/(json|[\w.+-]*\+json|xml|[\w.+-]*\+xml)|text\/(plain|csv|xml|markdown|tab-separated-values|calendar))$/;
const typeOf = (res) => String(res?.headers?.['content-type'] || res?.type || '').split(';')[0].trim().toLowerCase();
const pathOf = (u) => {
  try {
    const x = new URL(String(u));
    return `${x.pathname}${x.search}`;
  } catch {
    return '';
  }
};
const LOGIN_PATH = /(^|[/?&=._-])(log-?in|sign-?in|signon|sso|auth|authenticate|session|account\/login)([/?&=._-]|$)/i;
/** Whether a page is a sign-in wall in front of what was asked for (not a sign-in page asked for on purpose). */
function signInWall(body, requested, final) {
  const src = String(body || '');
  if (!/<input\b[^>]*\btype\s*=\s*["']?password/i.test(src)) return false;
  if (LOGIN_PATH.test(pathOf(requested))) return false;
  if (final && LOGIN_PATH.test(pathOf(final))) return true;
  // (A password box on a page with little else: the page itself is the wall.)
  return html.pageText(html.parse(src)).text.replace(/\s+/g, ' ').length < 1500;
}
function signInError(url, signedIn) {
  const e = new Error(
    signedIn
      ? `${net.hostOf(url)} still asks you to sign in to see ${url}: this step’s session isn’t signed in (or the sign-in ran out). Press “Sign in to a site for this step…” (Advanced) and sign in again. This step doesn’t sign in by itself.`
      : `${net.hostOf(url)} asks you to sign in to see ${url} (it showed its sign-in form instead), so Kea stopped. This step reads pages without signing in, and it never sends a form. For pages you’re a member of, turn on “Use my signed-in session” (Advanced) and sign in once with the button there.`
  );
  e.signIn = true;
  return e;
}
/** An error answer as a plain error, or null when the hidden window may still get the page (403: a bot check). */
function answerError(url, res) {
  const s = Number(res?.status) || 0;
  if (s < 400 || s === 403) return null;
  const host = net.hostOf(url);
  if (s === 401) return signInError(url, false);
  if (s === 404 || s === 410) return new Error(`${host} answered ${s} (no such page): ${url}. Check the address; the page may have moved or been removed.`);
  if (s === 429 || s === 503) {
    const wait = retryAfter(res.headers || {});
    return new Error(`${host} answered ${s} (${s === 429 ? 'too many requests' : 'busy'})${wait !== null && wait > 60 ? ` and asks Kea to wait ${waitWords(res.headers)} before asking again` : ' even after Kea waited and asked again'}, so Kea stopped asking for ${url}. Run it again later, or raise “Wait between pages” (Advanced).`);
  }
  if (s >= 500) return new Error(`${host} answered ${s} (a problem on the site’s side) for ${url}. Try again later; “Try again if it fails” (Advanced) can retry by itself.`);
  return new Error(`${host} answered ${s} for ${url}.`);
}

// ---------- HTTP / API request ----------
const EXEC = /\.(exe|msi|bat|cmd|com|scr|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|cpl|dll|lnk|reg|jar|appx|msix)$/i;
// (Audit L3: only kinds of file that are documents, pictures, sound, video or data are saved; anything else, programs
// and shortcuts of every kind included, is refused. A name with no extension is kept as it is: Windows won't run it.)
const SAFE_EXT = new Set('pdf png jpg jpeg gif webp avif bmp tif tiff heic ico svg mp3 wav m4a aac ogg oga opus flac weba mp4 m4v mov webm mkv avi txt md csv tsv json xml yaml yml rtf odt ods odp doc docx xls xlsx ppt pptx epub zip 7z gz tgz tar srt vtt ics vcf'.split(' '));
const EXT = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'video/mp4': 'mp4', 'video/webm': 'webm', 'application/zip': 'zip', 'text/csv': 'csv', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx' };
function saveBody(res, folder, base) {
  if (!folder) throw new Error('There’s no folder to save the downloaded file into.');
  const disp = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(res.headers['content-disposition'] || '');
  let name = (disp && decodeURIComponent(disp[1])) || decodeURIComponent(new URL(res.url).pathname.split('/').pop() || '') || base || 'download';
  // (Windows drops trailing dots and spaces: "run.bat." is saved as run.bat, so they go before the checks.)
  name = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').slice(0, 120) || 'download';
  const type = String(res.headers['content-type'] || '').split(';')[0].trim();
  if (!/\.[a-z0-9]{2,5}$/i.test(name) && EXT[type]) name += `.${EXT[type]}`;
  if (EXEC.test(name) || /application\/(x-msdownload|x-msdos-program|x-sh)/.test(type)) throw new Error(`Kea doesn’t save programs (${name}) from a pipeline.`);
  const ext = /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase();
  if (ext && !SAFE_EXT.has(ext)) throw new Error(`Kea doesn’t save .${ext} files from a pipeline (only documents, pictures, sound, video and data files), so ${name} wasn’t saved.`);
  fs.mkdirSync(folder, { recursive: true });
  let target = path.join(folder, name);
  for (let i = 2; fs.existsSync(target); i++) target = path.join(folder, name.replace(/(\.[^.]+)?$/, ` (${i})$1`));
  fs.writeFileSync(target, res.body);
  // The Mark of the Web, as a browser download has it: Windows and Office then treat the file as from the internet.
  if (process.platform === 'win32') {
    try {
      fs.writeFileSync(`${target}:Zone.Identifier`, `[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=${new URL(res.url).origin}/\r\n`);
    } catch {}
  }
  return target;
}

const logLine = (res, method = 'GET') => ({ method, url: res.url, status: res.status, bytes: res.body.length, ms: res.ms });

/**
 * One signed request (the credential is looked up for the request's own host, here, every time). Where the key goes
 * (a header, the query string, basic) is the Connection's own setting, not the step's (audit H1): a pipeline can't turn
 * a header key into one in the address. `secrets` collects the values used, so what the step gives can be masked.
 */
async function signedRequest(cfg, url, extra, opts, secrets) {
  const req = net.buildRequest({ ...cfg, url, ...extra });
  let auth = cfg.authType && cfg.authType !== 'none' ? { type: cfg.authType, credential: cfg.credential, header: cfg.authHeader, param: cfg.authParam } : null;
  // (A saved sign-in only goes over https, or to this computer while testing: the same rule as credentials.cjs apply().)
  if (auth && !/^https:/i.test(req.url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(req.url)) throw new Error('Kea only sends a saved sign-in to a secure (https) address.');
  if (!auth) return net.request(req, opts);
  const conn = await getConnection(cfg.credential, net.hostOf(req.url));
  // (One exception: a plain bearer key may go in the header the step names, e.g. Google's X-Goog-Api-Key. Never into
  // the address unless the Connection itself is a query-string key.)
  if (conn?.kind && !(conn.kind === 'bearer' && auth.type === 'header')) auth = { ...auth, type: conn.kind, header: conn.headerName || auth.header, param: conn.paramName || auth.param };
  else if (conn?.kind === 'bearer' && auth.type === 'header') auth = { ...auth, param: undefined };
  if (conn?.value) {
    secrets?.add(conn.value);
    if (conn.kind === 'basic' && conn.value.includes(':')) secrets?.add(conn.value.slice(conn.value.indexOf(':') + 1));
  }
  return net.request(net.applyAuth(req, auth, conn?.value || null), opts);
}

/** Every secret used replaced by ****last4, in anything a step gives back (an API may echo the address it was sent). */
function scrub(value, secrets) {
  const list = [...(secrets || [])].filter((x) => x && x.length >= 4);
  if (!list.length) return value;
  const text = JSON.stringify(value);
  if (!list.some((x) => text.includes(JSON.stringify(x).slice(1, -1)))) return value;
  let out = text;
  for (const x of list) out = out.split(JSON.stringify(x).slice(1, -1)).join(JSON.stringify(`****${x.slice(-4)}`).slice(1, -1));
  return JSON.parse(out);
}

/**
 * The HTTP step: one request, or pages of them, or the same request until a condition holds. cfg: the step's settings
 * plus { run, folder }. Returns { items: [{ json, text?, files? }], log }.
 */
/** Text on one line, tags and spaces squeezed out, at most n characters. */
function oneLine(s, n = 160) {
  const t = String(s || '')
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
}
/**
 * What a server's error answer means, in plain words with what to do (audit 2026-12-09: "The server answered 404:
 * <h1>Not found</h1>." showed the page's HTML, and nothing said what to try).
 */
/** How long a site asked Kea to wait (Retry-After), in words: '' when it didn't say. */
function waitWords(headers) {
  const s = retryAfter(headers);
  if (s === null) return '';
  return s >= 3600 ? `${Math.round(s / 360) / 10} h` : s >= 90 ? `${Math.round(s / 60)} min` : `${Math.max(1, Math.round(s))} s`;
}
function httpErrorText(status, c, headers) {
  const said = c.kind === 'json' ? c.json?.error?.message || c.json?.error_description || c.json?.message || (typeof c.json?.error === 'string' ? c.json.error : '') || c.json?.detail || '' : c.kind === 'text' ? c.text : '';
  const tail = oneLine(typeof said === 'string' ? said : JSON.stringify(said), 200);
  // (Research stress test 2026-12-09: a site that asked to wait longer than Kea waits gets that time, not "a minute".)
  const wait = (status === 429 || status === 503) && headers && retryAfter(headers) > 60 ? waitWords(headers) : '';
  if (wait) return `The server answered ${status}${tail ? `: ${tail.replace(/[.\s]+$/, '')}` : ''}. It asks Kea to wait ${wait} before asking again, so Kea stopped here. Run it again after that, or run it less often.`;
  const what =
    status === 400 || status === 422
      ? 'Check the address, the values and the body this step sends.'
      : status === 401
      ? 'The sign-in was refused: check the saved sign-in (Settings → Connections) and that it is chosen on this step.'
      : status === 403
      ? 'The sign-in works but isn’t allowed to do this. Check its permissions on that service.'
      : status === 404 || status === 410
      ? 'Check the address (it may have moved or been deleted).'
      : status === 408 || status === 504
      ? 'The server took too long. Try again later.'
      : status === 429
      ? 'Too many requests. Wait a minute and run it again, or add a pause between requests (Advanced).'
      : status >= 500
      ? 'The problem is on the server’s side. Try again later; “Try again if it fails” (Advanced) can retry by itself.'
      : '';
  return `The server answered ${status}${tail ? `: ${tail.replace(/[.\s]+$/, '')}` : ''}.${what ? ` ${what}` : ''}`;
}

async function httpStep(cfg) {
  const run = String(cfg.run || 'run');
  const ctrl = signalFor(run);
  const allowLocal = !!cfg.allowLocal;
  const log = [];
  const opts = { allowLocal, timeoutMs: Math.max(1, Number(cfg.timeout) || 30) * 1000, maxBytes: Math.max(1, Number(cfg.maxMB) || 50) * 1048576, userAgent: ua(), signal: ctrl.signal };
  const secrets = new Set();
  // (Audit L10: only requests that read are sent again after a 429 or 503; a POST, PUT, PATCH or DELETE is sent once,
  // unless it carries an Idempotency-Key or the step's Advanced "Try again when the server is busy" is on.)
  const method = String(cfg.method || 'GET').toUpperCase();
  const retry = /^(GET|HEAD|OPTIONS)$/.test(method) || cfg.retryBusy === true || (Array.isArray(cfg.headers) ? cfg.headers : []).some((h) => /^idempotency-key$/i.test(String(h?.name ?? h?.key ?? '').trim()));
  const send = (url, extra = {}) =>
    polite(url, { run, robots: false, gapMs: Math.max(0, Number(cfg.gapMs) || 0), allowLocal, maxPerRun: 1000, retry, taskMs: opts.timeoutMs * 4 + 200_000 }, () => signedRequest(cfg, url, extra, opts, secrets)).then((res) => {
      log.push(logLine(res, cfg.method));
      return res;
    });
  const asItems = (res, pageNo) => {
    const c = net.classify(res);
    const meta = { status: res.status, url: res.url, ...(pageNo ? { page: pageNo } : {}) };
    if (!res.ok && cfg.failOnError !== false) throw new Error(httpErrorText(res.status, c, res.headers));
    const at = String(cfg.itemsPath || '').trim();
    // (Audit 2026-12-09: a JSON answer that isn't valid JSON (cut off, or an error page sent as JSON) went on as text,
    // and the steps after it had nothing to work with. With "Items are at" set it fails now; otherwise the item says so.)
    const brokenJson = c.kind === 'text' && /json/.test(c.type || '');
    if (brokenJson && at) throw new Error(`The server said it sent JSON, but what came back isn’t valid JSON (it may be cut off), so Kea can’t find “${at}” in it. It starts: ${oneLine(c.text, 120) || '(nothing)'}`);
    if (c.kind === 'json') {
      const v = at ? net.pick(c.json, at) : c.json;
      // (Audit 2026-12-09: a wrong “Items are at” gave one empty item, and the run went on as if it had data.)
      if (at && v === undefined) throw new Error(`The answer has nothing at “${at}”${c.json && typeof c.json === 'object' && !Array.isArray(c.json) ? ` (it has ${Object.keys(c.json).slice(0, 8).join(', ') || 'no values'})` : ''}. Check “Items are at” under Advanced.`);
      if (at && Array.isArray(v)) return { list: v.map((x) => ({ json: x && typeof x === 'object' && !Array.isArray(x) ? x : { value: x }, ...(pageNo ? {} : {}) })), body: c.json };
      return { list: [{ json: v && typeof v === 'object' && !Array.isArray(v) ? { ...v, _response: meta } : { value: v, _response: meta } }], body: c.json };
    }
    if (c.kind === 'text') return { list: [{ json: { _response: meta, contentType: c.type, ...(brokenJson ? { warning: 'The server said it sent JSON, but it isn’t valid JSON (it may be cut off), so it is passed on as text.' } : {}) }, text: c.text }], body: null };
    const file = saveBody(res, cfg.folder, cfg.fileName);
    return { list: [{ json: { _response: meta, contentType: c.type, name: path.basename(file), path: file }, files: [file] }], body: null };
  };
  try {
    // (Nothing that goes back to the page, the run log or an error holds a secret used here: audit H1.)
    return scrub(await steps(), secrets);
  } catch (e) {
    const err = new Error(scrubText(String(e?.message || e), secrets));
    for (const k of ['captcha', 'robots']) if (e?.[k]) err[k] = e[k];
    if (e?.refused) err.refused = scrubText(String(e.refused), secrets);
    throw err;
  } finally {
    endRun(run, ctrl);
  }
  async function steps() {
    // Poll until: the same request again every interval until the condition holds or time runs out.
    if (cfg.poll) {
      const until = Date.now() + Math.max(1, Number(cfg.pollMax) || 300) * 1000;
      const every = Math.max(1, Number(cfg.pollEvery) || 5) * 1000;
      for (let n = 1; ; n++) {
        const res = await send(cfg.url);
        const out = asItems(res);
        const v = out.body ? net.pick(out.body, cfg.pollPath) : undefined;
        const want = String(cfg.pollEquals ?? '').trim();
        const done = cfg.pollPath ? (want ? String(v) === want : !!v) : res.ok;
        if (done) return { items: out.list, log, polls: n };
        if (Date.now() + every > until) throw new Error(`It still wasn’t done after ${Math.round((Number(cfg.pollMax) || 300) / 60) || 1} min of checking (${n} checks; last ${cfg.pollPath || 'status'} = ${JSON.stringify(v ?? res.status)}). Advanced: Give up after.`);
        await new Promise((r, j) => {
          const onAbort = () => (clearTimeout(t), j(new Error('Stopped.')));
          const t = setTimeout(() => (ctrl.signal.removeEventListener('abort', onAbort), r()), every);
          ctrl.signal.addEventListener('abort', onAbort, { once: true });
        });
      }
    }
    // Pages.
    const mode = String(cfg.paginate || 'none');
    const max = Math.max(1, Math.min(100, Number(cfg.maxPages) || 5));
    let url = cfg.url;
    let page = Number(cfg.pageStart ?? 1) || 0;
    let cursor = '';
    const items = [];
    // (Research stress test 2026-12-09: the page limit cut a list short with no word. `more`: the last page read said
    // there was another.)
    let more = false;
    for (let k = 0; k < (mode === 'none' ? 1 : max); k++) {
      more = false;
      const extra = {};
      if (mode === 'page') extra.query = [...(Array.isArray(cfg.query) ? cfg.query : []), { name: cfg.pageParam || 'page', value: String(page) }];
      if (mode === 'cursor' && cursor) extra.query = [...(Array.isArray(cfg.query) ? cfg.query : []), { name: cfg.cursorParam || 'cursor', value: cursor }];
      const res = await send(url, extra);
      const out = asItems(res, mode === 'none' ? 0 : k + 1);
      items.push(...out.list);
      if (mode === 'none') break;
      if (mode === 'page') {
        if (!out.list.length || (cfg.itemsPath && !Array.isArray(net.pick(out.body, cfg.itemsPath))) || (Array.isArray(net.pick(out.body, cfg.itemsPath)) && !net.pick(out.body, cfg.itemsPath).length)) break;
        page += 1;
      } else if (mode === 'next') {
        let next = cfg.nextPath ? net.pick(out.body, cfg.nextPath) : '';
        if (!next) next = (/<([^>]+)>\s*;\s*rel="?next"?/i.exec(res.headers.link || '') || [])[1] || '';
        if (!next) break;
        url = new URL(String(next), res.url).href;
      } else if (mode === 'cursor') {
        cursor = cfg.cursorPath ? String(net.pick(out.body, cfg.cursorPath) ?? '') : '';
        if (!cursor) break;
      }
      more = true;
    }
    if (more && mode !== 'none') log.push({ method: 'NOTE', url: cfg.url, note: `Stopped after ${max} pages, and there ${mode === 'page' ? 'may be' : 'are'} more. Raise “At most this many pages” (Advanced) to read them all.` });
    return { items, log };
  }
}
/** A step's request finished: its abort switch goes, and the run's entry with the last one (audit L8). */
function endRun(run, ctrl) {
  const r = runs.get(run);
  if (!r) return;
  r.aborts.delete(ctrl);
  if (!r.aborts.size) runs.delete(run);
}
const scrubText = (text, secrets) => {
  let t = mask(text);
  for (const x of secrets || []) if (x && x.length >= 4) t = t.split(x).join(`****${x.slice(-4)}`);
  return t;
};

// ---------- Fetch page ----------
const preparedSessions = new WeakSet();
// "Allow local network" belongs to one window, not to its session (audit M4: two runs share the "pipeline-fetch"
// session, and one run's flag must not open the home network to the other's pages). By webContents id; a request from
// a window that isn't listed (or from no window) never reaches a local address.
const localOk = new Map();
// The main page's answer per window (its status, and whether it may be stored), for the page cache.
const mainAnswer = new Map(); // webContents id -> { status, noStore }
let adblocker = null; // the full lists (ads, trackers, cookie banners), once loaded
const adblock = () => {
  try {
    return require('../logins/adblock.cjs');
  } catch {
    return null;
  }
};
/**
 * A pipeline session: ad, tracker and cookie-banner blocking (the full lists: banners are hidden, never answered), no
 * permissions, no downloads, nothing to local addresses unless its window allows.
 * (Kea 0.137: Kea's own address check and the blocker share one request filter. Electron keeps only one filter per
 * session, so enabling the blocker the usual way replaced Kea's check with the blocker's.)
 */
function prepare(ses) {
  if (preparedSessions.has(ses)) return ses;
  preparedSessions.add(ses);
  const ab = adblock();
  try {
    ab?.pipelineBlocker?.()
      .then((b) => (adblocker = b || adblocker))
      .catch(() => {});
  } catch {}
  ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on('will-download', (e) => e.preventDefault());
  ses.webRequest.onBeforeRequest((details, cb) => {
    let cancel = false;
    try {
      const u = new URL(details.url);
      if (/^(file|ftp|chrome|devtools):$/.test(u.protocol)) cancel = true;
      else if (/^https?:$/.test(u.protocol) && localOk.get(details.webContentsId) !== true) net.checkUrl(details.url, { allowLocal: false });
    } catch {
      cancel = true;
    }
    if (cancel) return cb({ cancel: true });
    if (adblocker && ab?.pipelineOn?.() !== false) {
      try {
        return adblocker.onBeforeRequest(details, cb);
      } catch {}
    }
    cb({ cancel: false });
  });
  ses.webRequest.onResponseStarted?.((d) => {
    if (d.resourceType === 'mainFrame' && d.webContentsId) mainAnswer.set(d.webContentsId, { status: d.statusCode, noStore: pageCache.noStore(d.responseHeaders || {}) });
  });
  return ses;
}
function hiddenWindow(partition, allowLocal) {
  const ses = prepare(electron().session.fromPartition(partition));
  // (backgroundThrottling off: a hidden page's timers run at full speed, so pages that draw with timers finish.)
  const w = new (electron().BrowserWindow)({ show: false, width: 1280, height: 900, webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: true, webSecurity: true, backgroundThrottling: false } });
  const id = w.webContents.id;
  localOk.set(id, !!allowLocal);
  w.webContents.once?.('destroyed', () => (localOk.delete(id), mainAnswer.delete(id)));
  w.webContents.setAudioMuted(true);
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  guard.watch(w);
  return w;
}
function closeWindow(w) {
  if (!w) return;
  try {
    localOk.delete(w.webContents.id);
  } catch {}
  for (const s of runWindows.values()) s.delete(w);
  try {
    if (!w.isDestroyed()) w.destroy();
  } catch {}
}
/** Cookie banners and other clutter the full lists hide (with CSS: nothing is clicked or answered). */
const DOM_NAMES = '(() => { const ids = new Set(), classes = new Set(); for (const e of document.querySelectorAll("[id],[class]")) { if (e.id) ids.add(e.id); for (const c of e.classList || []) classes.add(c); if (ids.size + classes.size > 6000) break; } return { ids: [...ids], classes: [...classes] }; })()';
async function hideClutter(w, lim) {
  const ab = adblock();
  if (!adblocker || ab?.pipelineOn?.() === false) return;
  const dom = await guard.call(w, DOM_NAMES, lim.callMs);
  const url = w.webContents.getURL();
  let host = '';
  let domain = '';
  try {
    const t = require('tldts-experimental').parse(url);
    host = t.hostname || '';
    domain = t.domain || '';
  } catch {}
  const { styles } = adblocker.getCosmeticsFilters({ url, hostname: host, domain, classes: dom?.classes || [], ids: dom?.ids || [], hrefs: [], getBaseRules: true, getInjectionRules: false, getExtendedRules: false, getRulesFromDOM: true, getRulesFromHostname: true });
  if (styles && !w.isDestroyed()) await guard.capped(Promise.resolve(w.webContents.insertCSS(styles, { cssOrigin: 'user' })), lim.callMs, () => new Error('hide')).catch(() => {});
}
/** The step's time limits and cache settings. */
const limitsOf = (cfg) => guard.limits({ callSeconds: cfg.callSeconds, pageSeconds: cfg.pageSeconds ?? cfg.timeout });
const cacheMsOf = (cfg) => (cfg.cacheMinutes === undefined || cfg.cacheMinutes === null || cfg.cacheMinutes === '' ? 10 : Math.max(0, Number(cfg.cacheMinutes) || 0)) * 60_000;

/** A page's HTML: plain GET, or rendered in the hidden window. A copy read recently is reused (pageCache.cjs). */
async function getPage(url, cfg, log) {
  const allowLocal = !!cfg.allowLocal;
  const allowHop = cfg.allow ? (next) => siteAllowed(next, cfg.allow) : () => true;
  const lim = limitsOf(cfg);
  const opts = { allowLocal, timeoutMs: Math.max(5, Number(cfg.timeout) || 45) * 1000, maxBytes: 15 * 1048576, userAgent: ua(), allowHop };
  const part = cfg.render && cfg.signedIn && cfg.profile ? `persist:pipeline-${cfg.profile}` : 'pipeline-fetch';
  // (Kea 0.139: "Run the page's scripts" on, and "Try a plain download first" on: downloaded first, opened in the
  // hidden window only when it needs its scripts. Never with a signed-in session.)
  const auto = !!cfg.render && cfg.plainFirst !== false && !part.startsWith('persist:');
  const ck = { run: cfg.run, ttlMs: cacheMsOf(cfg), variant: `${cfg.render ? (auto ? 'auto' : 'rendered') : 'plain'}|${part}`, refresh: !!cfg.refresh };
  const hit = pageCache.get('fetch', url, ck);
  if (hit) {
    log.push({ method: 'GET', url: hit.value.url || url, status: 200, bytes: hit.value.html.length, cached: pageCache.age(hit.at) });
    return hit.value;
  }
  const keep = (page, noStore) => (pageCache.put('fetch', url, page, { run: cfg.run, variant: ck.variant, session: !part.startsWith('persist:'), noStore }), page);
  if (!cfg.render) {
    const res = await polite(url, { run: cfg.run, robots: cfg.robots !== false, gapMs: cfg.gapMs ?? 2000, allowLocal, taskMs: opts.timeoutMs * 4 + 90_000 }, () => net.request({ method: 'GET', url, headers: { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.5' } }, opts));
    log.push(logLine(res));
    if (!res.ok) throw answerError(url, res) || new Error(`${net.hostOf(url)} answered ${res.status} (not allowed: the site may block programs, or need you signed in).`);
    const body = net.decode(res);
    if (signInWall(body, url, res.url)) throw signInError(url, false);
    return keep({ html: body, url: res.url, type: String(res.headers['content-type'] || '') }, pageCache.noStore(res.headers));
  }
  net.checkUrl(url, { allowLocal });
  let pageLim = lim;
  if (auto) {
    const t0 = Date.now();
    const got = await plainGet(url, { run: cfg.run, robots: cfg.robots !== false, gapMs: cfg.gapMs ?? 2000, allowLocal, allowHop, timeoutMs: Math.min(PLAIN_MS, Math.round(lim.pageMs / 3)) });
    let why = got.why;
    let answered403 = false;
    if (got.res) {
      log.push(logLine(got.res));
      // (An error answer is the answer: no second request in the window. A 403 may be a bot check the window shows.)
      const bad = answerError(url, got.res);
      if (bad) throw bad;
      answered403 = got.res.status === 403;
      const body = net.decode(got.res);
      if (signInWall(body, url, got.res.url)) throw signInError(url, false);
      // (JSON, plain text, XML, CSV: what was downloaded is the whole of it.)
      if (got.res.ok && TEXT_TYPES.test(typeOf(got.res))) return keep({ html: body, url: got.res.url, type: String(got.res.headers['content-type'] || ''), plain: true, text: true }, pageCache.noStore(got.res.headers));
      why = mainContent.needsBrowser(got.res, body);
      // (The readable text: a page whose main content is too little without its scripts is opened with them.)
      if (!why && cfg.mode === 'text' && cfg.content !== 'whole' && mainContent.mainContent(body, got.res.url).used !== 'main') why = 'it has little main content without its scripts';
      if (!why) return keep({ html: body, url: got.res.url, type: String(got.res.headers['content-type'] || ''), plain: true }, pageCache.noStore(got.res.headers));
    }
    if (isStopped(cfg.run)) throw new StoppedError();
    log.push({ method: 'NOTE', url, note: `Opening it with its scripts: ${why}.` });
    // (The page's time limit covers both: the window gets what's left, at least 10 s.)
    pageLim = { ...lim, pageMs: Math.max(10_000, lim.pageMs - (Date.now() - t0)) };
    // (After a refusal, the window waits its turn like any request to the site.)
    if (answered403) cfg = { ...cfg, again: false, after403: true };
  }
  await net.resolveSafe(url, { allowLocal });
  const lim2 = pageLim;
  return polite(url, { run: cfg.run, robots: cfg.robots !== false, gapMs: cfg.gapMs ?? 2000, allowLocal, taskMs: lim2.pageMs + 15_000, again: (auto && !cfg.after403) || !!cfg.again }, async () => {
    if (isStopped(cfg.run)) throw new StoppedError();
    // (One hidden window for this Fetch call only, with this step's allowed sites and local-network setting; closed
    // when the call ends. Audit M4: a shared window let one run read another run's page.)
    const holder = cfg.windowHolder || {};
    if (!holder.win || holder.win.isDestroyed()) {
      holder.win = hiddenWindow(part, allowLocal);
      guardNav(holder.win, (u) => (cfg.allow ? siteAllowed(u, cfg.allow) : true), allowLocal);
      trackWindow(cfg.run, holder.win);
    }
    const w = holder.win;
    let ok = false;
    try {
      const t0 = Date.now();
      const r = await guard.openAndRead(w, url, lim2, async (win) => guard.call(win, `[document.documentElement ? document.documentElement.outerHTML : "", ${CAPTCHA_JS}]`, lim2.callMs + 2000), {
        log: (note) => log.push({ method: 'NOTE', url, note })
      });
      const [page, captcha] = r.page || ['', false];
      const answer = mainAnswer.get(w.webContents.id) || {};
      log.push({ method: 'GET', url: r.load.url, status: r.load.status || answer.status || 200, bytes: page.length, ms: Date.now() - t0, rendered: true, ...(r.reloaded ? { reloaded: true } : {}) });
      if (captcha) throw captchaError(url);
      // (Research stress test 2026-12-09: an error page or a sign-in wall isn't the page asked for.)
      const status = r.load.status || answer.status || 200;
      if (status >= 400) throw answerError(url, { status, headers: {} }) || new Error(`${net.hostOf(url)} answered ${status} (not allowed: the site may block programs, or need you signed in).`);
      if (signInWall(page, url, r.load.url)) throw signInError(url, !!cfg.signedIn);
      ok = true;
      const out = { html: page, url: r.load.url || url, type: 'text/html' };
      return keep(out, answer.noStore);
    } catch (e) {
      if (isStopped(cfg.run) || e?.closed) throw new StoppedError();
      if (e?.frozen) throw new Error(e.twice ? 'The page froze, even after reloading, so Kea skipped it.' : e.slow ? e.message : `The page froze, so Kea skipped it (${e.message}).`);
      throw e;
    } finally {
      // (A page that froze or failed gets a fresh window next time: nothing of it is reused.)
      if (!cfg.windowHolder || !ok) {
        closeWindow(w);
        if (cfg.windowHolder) cfg.windowHolder.win = null;
      }
    }
  });
}

/**
 * The Fetch step on one address. Modes: text, links, css, table, feed, json, meta. Returns items (each with source_url
 * and fetched_at) and the next page's address when "Follow next page" is set.
 */
function readPage(mode, page, cfg) {
  const at = new Date().toISOString();
  const stamp = (j) => ({ ...j, source_url: page.url, fetched_at: at });
  if (mode === 'feed') {
    const f = parseFeed(page.html, page.url);
    return f.items.slice(0, Math.max(1, Number(cfg.maxItems) || 50)).map((it) => ({ json: stamp({ ...it, feed: f.title }) }));
  }
  if (mode === 'json') {
    let j;
    try {
      j = JSON.parse(page.html);
    } catch {
      throw new Error('That address didn’t send JSON.');
    }
    const v = cfg.itemsPath ? net.pick(j, cfg.itemsPath) : j;
    return (Array.isArray(v) ? v : [v]).map((x) => ({ json: stamp(x && typeof x === 'object' && !Array.isArray(x) ? x : { value: x }) }));
  }
  // (JSON, plain text, XML, CSV read as text: the text as it came, JSON laid out to read.)
  if (mode === 'text' && (page.text || TEXT_TYPES.test(typeOf(page)))) {
    let t = String(page.html || '');
    if (/json/.test(typeOf(page))) {
      try {
        t = JSON.stringify(JSON.parse(t), null, 1);
      } catch {}
    }
    return [capped({ json: stamp({ title: '', url: page.url, contentType: typeOf(page) }) }, t, cfg)];
  }
  const root = html.parse(page.html);
  if (mode === 'links') return html.links(root, page.url).map((l) => ({ json: stamp({ title: l.text, url: l.url }) }));
  if (mode === 'css') {
    const r = html.extract(root, page.url, { each: cfg.each, fields: cfg.selectors });
    return r.items.map((x) => ({ json: stamp({ ...x, ...(r.missing.length ? { _missing: r.missing } : {}) }) }));
  }
  if (mode === 'table') {
    const t = html.tableRows(root, page.url, cfg.tableSelector);
    if (!t.rows.length) throw new Error(`There’s no table${cfg.tableSelector ? ` matching “${cfg.tableSelector}”` : ''} on ${page.url}.`);
    return t.rows.map((row) => ({ json: stamp(row) }));
  }
  if (mode === 'meta') {
    const m = html.metadata(root, page.url);
    return [{ json: stamp({ ...m.meta, jsonld: m.jsonld }) }];
  }
  const t = html.pageText(root);
  // (Kea 0.139: the main content as Markdown, unless "Text to read" is the whole page; the whole text when too little
  // is left.)
  const text = cfg.content === 'whole' ? t.text : mainContent.mainContent(root, page.url, { wholeText: t.text, links: true }).text;
  return [capped({ json: stamp({ title: t.title, url: page.url }) }, text, cfg)];
}
/**
 * A page's text, cut at "Most characters of text per page" (the window sends it: 30,000 when an AI step comes after,
 * else 100,000). A cut page carries _cut (how long it was), for the run log; the window takes it off again.
 */
function capped(item, text, cfg) {
  const max = Math.max(1000, Number(cfg.maxChars) || 100000);
  const s = String(text || '');
  return { ...item, ...(s.length > max ? { json: { ...item.json, _cut: s.length } } : {}), text: s.slice(0, max) };
}
/** A plain download that didn't have what the step reads (fields, a table, links): it's opened with its scripts. */
function thinRead(mode, got) {
  if (got === null) return true;
  if (mode === 'css') return !got.length || got.some((i) => (i.json?._missing || []).length);
  if (mode === 'links') return !got.length;
  if (mode === 'meta') return !got[0]?.json?.title && !(got[0]?.json?.jsonld || []).length;
  return false;
}

async function fetchStep(cfg) {
  const urls = (Array.isArray(cfg.urls) ? cfg.urls : String(cfg.urls || '').split(/\s*\n\s*/)).map((u) => String(u || '').trim()).filter(Boolean);
  if (!urls.length) throw new Error('There’s no address to read. Type one, or link a step whose items have a url.');
  const mode = String(cfg.mode || 'text');
  const run = String(cfg.run || 'run');
  const log = [];
  const items = [];
  const errors = [];
  const allow = cfg.sites ? parseAllowlist(cfg.sites).rules : null;
  const pcfg = { ...cfg, run, render: cfg.render && !['feed', 'json'].includes(mode), allow, windowHolder: {} };
  const done = () => {
    closeWindow(pcfg.windowHolder.win);
    limiter.endRun(run);
    runWindows.delete(run);
  };
  // (Research stress test 2026-12-09: the addresses past the limit, and pages past "At most this many pages", were left
  // out with no word. The run log says so now.)
  const maxUrls = Math.max(1, Number(cfg.maxUrls) || 50);
  if (urls.length > maxUrls) log.push({ method: 'NOTE', url: urls[maxUrls], note: `Read the first ${maxUrls} of ${urls.length} addresses, the most this step reads in one run. Raise “At most this many addresses” (Advanced), or split the list.` });
  const maxPages = cfg.nextSelector ? Math.max(1, Math.min(20, Number(cfg.maxPages) || 5)) : 1;
  for (const start of urls.slice(0, maxUrls)) {
    let url = start;
    const seen = new Set();
    for (let p = 0; p < maxPages; p++) {
      if (seen.has(url)) break;
      seen.add(url);
      // (Stopped: the rest of the addresses aren't read.)
      if (isStopped(run)) {
        done();
        throw new StoppedError();
      }
      try {
        net.checkUrl(url, { allowLocal: !!cfg.allowLocal });
        if (allow && !siteAllowed(url, allow)) throw new Error(`${net.hostOf(url)} isn’t one of this step’s allowed sites.`);
        let page = await getPage(url, pcfg, log);
        let got;
        try {
          got = readPage(mode, page, cfg);
        } catch (e) {
          if (!page.plain) throw e;
          got = null;
        }
        if (page.plain && thinRead(mode, got)) {
          log.push({ method: 'NOTE', url, note: 'The plain download didn’t have what this step reads; opening it with its scripts.' });
          page = await getPage(url, { ...pcfg, plainFirst: false, again: true }, log);
          got = readPage(mode, page, cfg);
        }
        items.push(...got);
        if (!cfg.nextSelector) break;
        const next = html.selectOne(html.parse(page.html), cfg.nextSelector);
        const href = next && html.absolute(next.attrs.href, page.url);
        if (!href) break;
        if (p === maxPages - 1 && !seen.has(href)) log.push({ method: 'NOTE', url: href, note: `Stopped after ${maxPages} pages from ${start}, and there are more. Raise “At most this many pages per address” (Advanced; up to 20), or read the pages by their addresses (?page=6…).` });
        url = href;
      } catch (e) {
        if (e?.stopped) {
          done();
          throw e;
        }
        errors.push({ url, error: String(e.message || e) });
        if (urls.length === 1 && !items.length) {
          done();
          throw e;
        }
        break;
      }
    }
  }
  done();
  return { items, errors, log };
}

// ---------- The Web agent's browser ----------
const agents = new Map(); // agent id -> state
class CaptchaError extends Error {}
const captchaError = (url) => {
  const e = new CaptchaError(`${net.hostOf(url)} is showing a “prove you’re human” check (a CAPTCHA). Kea doesn’t get past those, so it skipped this site.`);
  e.captcha = true;
  return e;
};
// (An expression run in the page: whether it shows a CAPTCHA or a bot check.)
const CAPTCHA_JS = `(() => { const t = (document.title || '').toLowerCase(); const f = [...document.querySelectorAll('iframe')].map((x) => x.src || '').join(' '); return /just a moment|attention required|verify you are human|are you a robot/.test(t) || /recaptcha|hcaptcha|challenges\\.cloudflare\\.com|turnstile|arkoselabs|funcaptcha/.test(f) || !!document.querySelector('#challenge-form, #cf-challenge-running, .g-recaptcha, .h-captcha, .cf-turnstile, [data-sitekey]'); })()`;
async function captchaIn(w, ms = 5000) {
  return guard.call(w, CAPTCHA_JS, ms).catch(() => false);
}
function guardNav(w, allowed, allowLocal) {
  const wc = w.webContents;
  const ok = (url) => {
    try {
      net.checkUrl(url, { allowLocal, httpsOnly: true });
    } catch {
      return url === 'about:blank';
    }
    return allowed(url);
  };
  wc.on('will-navigate', (e) => {
    const url = e?.url;
    if (url && !ok(url)) e.preventDefault();
  });
  wc.on('will-redirect', (e) => {
    if (e?.isMainFrame === false) return;
    if (e?.url && !ok(e.url)) e.preventDefault();
  });
}

/** The agent's hidden window (a new one after a page froze in the old one). */
function agentWindow(st) {
  const w = hiddenWindow(st.part, st.allowLocal);
  guardNav(w, (u) => siteAllowed(u, st.rules), st.allowLocal);
  trackWindow(st.run, w);
  return w;
}
function agentStart(o) {
  const id = `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const { rules, problems } = parseAllowlist(o.sites);
  if (!rules.length) throw new Error(problems[0] || 'The Web agent needs at least one allowed site.');
  const part = o.signedIn && o.profile ? `persist:pipeline-${String(o.profile).replace(/[^\w-]/g, '_')}` : `pipeline-agent-${id}`;
  const st = { id, part, rules, problems, allowLocal: !!o.allowLocal, maxPages: Math.max(1, Number(o.maxPages) || 15), pages: 0, run: String(o.run || id), robots: o.robots !== false, gapMs: Math.max(1000, Number(o.gapMs) || 2000), log: [], refused: [], blockedHosts: new Set(), lim: guard.limits(o), cacheMs: cacheMsOf(o), signedIn: part.startsWith('persist:'), current: '', full: null };
  // (Kea 0.139: the main content as Markdown (Advanced "Text to read": the whole page), and plain download first,
  // never with a signed-in session.)
  st.content = o.content === 'whole' ? 'whole' : 'main';
  st.plainFirst = o.plainFirst !== false && !st.signedIn;
  stoppedRuns.delete(st.run);
  st.w = agentWindow(st);
  agents.set(id, st);
  const addresses = learnStart(st, o);
  return { id, problems, known: runNotes(st.run), ...(addresses ? { addresses } : {}) };
}
/**
 * (Kea 0.139) The step's learned addresses (addressMap.cjs), kept between runs in the pipeline's own memory and passed
 * in (o.addressMap): only with start pages, which are the front door read fresh every run, and only addresses on the
 * allowed sites. Returns the note for the AI ('' when nothing is known yet).
 */
function learnStart(st, o) {
  const starts = Array.isArray(o.startUrls) ? o.startUrls.map(String) : [];
  if (!o.learnAddresses || !starts.length) return '';
  const A = require('../logins/addressMap.cjs');
  const clean = (u) => A.cleanAddress(u, (x) => siteAllowed(x, st.rules) && (st.allowLocal || /^https:/i.test(x)));
  const fronts = new Set(starts.map(clean).filter(Boolean));
  if (!fronts.size) return '';
  let map = A.freshMap(o.addressMap, Number(o.forgotAt) || 0);
  st.learn = A.createSession({ load: () => map, store: (_k, m) => (map = m), clean, isFront: (a) => fronts.has(a) });
  const begun = st.learn.map('');
  const titles = new Map(A.frontList(begun).map((f) => [f.url, f.title]));
  return A.briefText({ front: [...fronts].map((url) => ({ url, title: titles.get(url) || '' })), pages: A.briefList(begun), heading: 'Addresses this step learned on earlier runs (only shortcuts: the start pages still come first)' });
}
/** What the AI is told about a page it just read, from the learned addresses ('' when nothing). */
function learnRead(st, requested, view, click) {
  if (!st.learn || !view) return '';
  try {
    return st.learn.read(requested, { url: view.url, title: view.title, text: st.full?.text || view.text, links: view.links, signIn: !!view.needs_sign_in, status: st.lastStatus || 200 }, click ? { click } : {});
  } catch {
    return '';
  }
}
const agentOf = (id) => {
  const st = agents.get(id);
  if (!st) throw new Error('The Web agent’s browser has closed.');
  if (st.w.isDestroyed()) {
    if (isStopped(st.run)) throw new StoppedError();
    st.w = agentWindow(st);
  }
  return st;
};
const LIMIT = 40000;
// (Run in the page, with extract(): whether it asks for a password, which links are in menus, headers, footers and
// sidebars (shown after the links in the page's text), and cookie or consent banners: hidden for reading, never
// answered; a "wall" when nothing much is left once they're hidden.)
const PAGE_EXTRAS = `(() => {
  const signIn = !!document.querySelector('input[type=password]');
  const nav = [...document.querySelectorAll('nav a[href], header a[href], footer a[href], aside a[href], [role=navigation] a[href], [role=banner] a[href], [role=contentinfo] a[href]')].map((a) => a.href);
  const SAYS = /(we|this (web)?site|our partners?|and our \\d+ partners) (and our partners )?(use|uses|store|stores) cookies|cookie (policy|settings|preferences|notice)|accept (all )?cookies|your (privacy|consent) (choices|preferences)|manage (cookies|consent|preferences)/i;
  const NAMED = /consent|onetrust|cookie-?(banner|notice|bar|law|consent|wall)|cc-window|gdpr|\\bcmp\\b|didomi|qc-cmp|truste|usercentrics|cookiebot|sp_message/i;
  const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden'; };
  const fixed = (e) => { for (let x = e; x && x !== document.body; x = x.parentElement) { const p = getComputedStyle(x).position; if (p === 'fixed' || p === 'sticky') return true; } return false; };
  const cands = [...document.querySelectorAll('div, section, aside, dialog, form, [role=dialog], [role=alertdialog], [role=region]')].filter((e) => (NAMED.test((e.id || '') + ' ' + (typeof e.className === 'string' ? e.className : '')) || fixed(e)) && SAYS.test((e.innerText || '').slice(0, 3000)) && e.querySelector('button, a, [role=button], input[type=button], input[type=submit]') && vis(e));
  const top = cands.filter((e) => !cands.some((o) => o !== e && o.contains(e)));
  let hidden = 0;
  for (const e of top.slice(0, 5)) { hidden += (e.innerText || '').length; e.setAttribute('data-kea-hidden', ''); e.style.setProperty('display', 'none', 'important'); }
  // (A banner the blocking lists already hid still counts: the page may have nothing else to show.)
  const listed = !top.length && [...document.querySelectorAll('[id], [class]')].some((e) => NAMED.test((e.id || '') + ' ' + (typeof e.className === 'string' ? e.className : '')) && SAYS.test((e.textContent || '').slice(0, 3000)));
  return { signIn, nav, consent: top.length || listed ? { hidden } : null };
})()`;
// (Run in the page for the main content: what the page doesn't show is marked data-kea-h (marks from an earlier read
// cleared first: a click may have shown it), then its HTML. Nothing when the page is very large; the length of text in
// shadow roots, which the HTML doesn't hold, so a page built from them keeps its whole text.)
const MARK_JS = `(() => {
  for (const e of document.querySelectorAll('[data-kea-h]')) e.removeAttribute('data-kea-h');
  let n = 0, shadow = 0, over = false;
  const go = (el) => { for (const c of el.children) { if (++n > 20000) { over = true; return; } const s = getComputedStyle(c); if (s.display === 'none' || s.visibility === 'hidden') { c.setAttribute('data-kea-h', ''); continue; } if (c.shadowRoot) shadow += (c.shadowRoot.textContent || '').length; go(c); if (over) return; } };
  if (document.body) go(document.body);
  const html = over || !document.documentElement ? '' : document.documentElement.outerHTML;
  return { html: html.length > 3000000 ? '' : html, shadow };
})()`;
/** The text the AI gets: the main content (or the whole text when too little is left, or "Text to read" says so). */
function agentText(st, url, whole, dom) {
  if (st.content === 'whole' || !dom?.html) return { text: whole, used: 'whole' };
  if (dom.shadow > 500 && dom.shadow > whole.length * 0.1) return { text: whole, used: 'whole' };
  try {
    const m = mainContent.mainContent(dom.html, url, { wholeText: whole, links: false });
    return { text: m.text, used: m.used };
  } catch {
    return { text: whole, used: 'whole' };
  }
}
/** Read the agent's open page: its title, text and links (links in menus marked), sign-in and consent flags. */
async function readAgentPage(st, w) {
  const { extract } = require('../logins/pageRead.cjs');
  await hideClutter(w, st.lim).catch((e) => {
    if (e?.frozen || e?.closed) throw e;
  });
  const [extras, dom, page, captcha] = await guard.call(w, `(() => { const x = ${PAGE_EXTRAS}; const d = ${st.content === 'whole' ? 'null' : MARK_JS}; return [x, d, (${extract.toString()})(), ${CAPTCHA_JS}]; })()`, st.lim.callMs + 2000);
  const navSet = new Set(extras?.nav || []);
  const whole = String(page?.text || '');
  const { text, used } = agentText(st, w.webContents.getURL(), whole, dom);
  const links = [...new Map((page?.links || []).filter((l) => /^https?:/.test(l.href)).map((l) => [l.href, { text: l.text, url: l.href, ...(navSet.has(l.href) ? { nav: true } : {}) }])).values()].slice(0, 300);
  return { url: w.webContents.getURL(), title: page?.title || '', text, links, signIn: !!extras?.signIn, consentWall: !!extras?.consent && whole.replace(/\s+/g, ' ').trim().length < 300, captcha: !!captcha, used, whole: whole.length };
}
/** What the AI gets from a page read (all of it or a cached copy): one part of the text, links, flags. */
function agentView(st, page, offset = 0, cached = null) {
  const text = page.text || '';
  return {
    url: page.url,
    title: page.title,
    text: text.slice(offset, offset + LIMIT),
    ...(text.length > offset + LIMIT ? { more: `The text continues: open the same address again with offset ${offset + LIMIT} (of ${text.length}).` } : {}),
    ...(offset ? {} : { links: (page.links || []).map((l) => ({ ...l, allowed: siteAllowed(l.url, st.rules) })) }),
    ...(page.signIn ? { needs_sign_in: 'This page shows a sign-in form, and this reader never signs in. Open the same address in Kea’s browser (browser_open, then browser_sign_in: Kea fills in the person’s saved sign-in itself), or get it from a page that needs no sign-in. For a step that reads this site every run, the person turns on “Use my signed-in session” and signs in once in the window Kea opens.' } : {}),
    ...(page.consentWall ? { consent_wall: 'This page is behind a cookie or consent screen that hides its content, and this reader never presses those. Open the same address in Kea’s browser (browser_open), or get it from another page or source. Only if neither works, say in your report that this site needs the person to open it themselves.' } : {}),
    ...(cached ? { cached: `from the saved copy, read ${pageCache.age(cached.at)}` } : {})
  };
}
/** A page froze twice (or ran out of time): its window is closed, a fresh one is ready for the next page. */
function agentFrozen(st, url, e) {
  closeWindow(st.w);
  st.full = null;
  st.current = '';
  if (isStopped(st.run)) return new StoppedError();
  st.w = agentWindow(st);
  st.log.push({ method: 'NOTE', url, note: e.twice ? 'The page froze, even after reloading; Kea closed it.' : `${e.message} Kea closed it.` });
  const err = new Error(e.twice ? `The page froze, even after reloading, so Kea closed it. Try another page, or finish with what you have.` : `${e.slow ? e.message : `The page froze (${e.message})`} Kea closed it. Try another page, or finish with what you have.`);
  err.frozen = true;
  return err;
}
/** Open (or reopen) `url` in the agent's window, with the reload-once rule; the page read is kept as st.full. */
async function agentLoad(st, url, { again = false } = {}) {
  if (st.pages >= st.maxPages) throw new Error(`The page limit for this run (${st.maxPages}) is reached. Collect what you have and finish with web_done.`);
  await net.resolveSafe(url, { allowLocal: st.allowLocal });
  let read;
  try {
    await polite(url, { run: st.run, robots: st.robots, gapMs: st.gapMs, allowLocal: st.allowLocal, taskMs: st.lim.pageMs + 15_000, again }, async () => {
      if (isStopped(st.run)) throw new StoppedError();
      st.pages++;
      const t0 = Date.now();
      const r = await guard.openAndRead(st.w, url, st.lim, (w) => readAgentPage(st, w), { log: (note) => st.log.push({ method: 'NOTE', url, note }) });
      st.log.push({ method: 'GET', url: r.load.url || url, status: r.load.status || 0, ms: Date.now() - t0, rendered: true, ...(r.reloaded ? { reloaded: true } : {}), ...(r.page ? { chars: String(r.page.text || '').length, read: r.page.used } : {}) });
      read = r.page;
      return { status: 200 };
    });
  } catch (e) {
    if (isStopped(st.run) || e?.closed) throw new StoppedError();
    if (e?.frozen) throw agentFrozen(st, url, e);
    throw e;
  }
  if (read.captcha) {
    st.blockedHosts.add(net.hostOf(url));
    throw captchaError(url);
  }
  // A redirect that ended somewhere else is refused by the navigation guard; say where it stopped.
  const now = read.url;
  if (now && now !== 'about:blank' && !siteAllowed(now, st.rules)) throw new Error(`That address led to ${net.hostOf(now)}, which isn’t allowed.`);
  st.full = read;
  st.current = url;
  return read;
}
async function agentOpen(id, url, offset = 0, o = {}) {
  const st = agentOf(id);
  let view;
  try {
    view = await agentOpenPage(st, url, offset, o);
  } catch (e) {
    const n = st.learn && !offset && !e?.stopped ? st.learn.failed(String(url || '').trim(), e) : '';
    if (n) e.message = `${e.message} ${n}`;
    throw e;
  }
  if (!offset) {
    const n = learnRead(st, String(url || '').trim(), view);
    if (n) view.address_note = n;
  }
  return view;
}
async function agentOpenPage(st, url, offset = 0, o = {}) {
  url = String(url || '').trim();
  offset = Number(offset) || 0;
  try {
    net.checkUrl(url, { allowLocal: st.allowLocal, httpsOnly: true });
  } catch (e) {
    st.refused.push(url);
    throw e;
  }
  if (!siteAllowed(url, st.rules)) {
    st.refused.push(url);
    throw new Error(`${new URL(url).host} isn’t one of the allowed sites for this step, so it wasn’t opened. Allowed: ${st.rules.map((r) => r.host).join(', ')}.`);
  }
  if (st.blockedHosts.has(net.hostOf(url))) throw new Error(`${net.hostOf(url)} showed a CAPTCHA earlier in this run, so it’s skipped.`);
  // A later part of the page just read: no reload.
  if (offset && st.full && pageCache.normalize(st.current) === pageCache.normalize(url)) return agentView(st, st.full, offset);
  // A copy read earlier in this run (or in the last few minutes): no download, no waiting.
  const ck = { run: st.run, ttlMs: st.signedIn ? 0 : st.cacheMs, variant: st.signedIn ? st.part : `agent|${st.content}`, refresh: !!o.refresh || !!o.render };
  const hit = o.render ? null : pageCache.get('agent', url, ck);
  if (hit) {
    st.log.push({ method: 'GET', url: hit.value.url || url, status: 200, cached: pageCache.age(hit.at) });
    st.cachedView = url;
    st.plainView = '';
    st.lastStatus = 200;
    return agentView(st, hit.value, offset, hit);
  }
  // Plain download first (not for a click, a signed-in session or render: true); the window when it needs its scripts.
  let read = st.plainFirst && !o.render ? await agentPlain(st, url) : null;
  let answer;
  if (read) {
    // (A click on it later loads it in the window first.)
    st.cachedView = url;
    st.plainView = url;
    st.full = read;
    st.current = url;
    answer = { status: read.status, noStore: read.noStore };
  } else {
    // (After a plain download, the window's read is the same page: not counted again for the site.)
    const tried = !!st.triedPlain;
    st.triedPlain = false;
    read = await agentLoad(st, url, { again: tried });
    st.cachedView = '';
    answer = mainAnswer.get(st.w.webContents.id) || {};
  }
  st.triedPlain = false;
  st.lastStatus = answer.status || 200;
  if (!read.signIn && !read.consentWall && (answer.status || 200) < 400) pageCache.put('agent', url, { url: read.url, title: read.title, text: read.text, links: read.links }, { run: st.run, variant: ck.variant, session: !st.signedIn, noStore: answer.noStore });
  else pageCache.drop('agent', url, { run: st.run, variant: ck.variant });
  return agentView(st, read, offset);
}
/**
 * The agent's plain download of `url` (one page of its limit): the page as the reader gives it, or null (with a note in
 * the run log) when it needs the window: then the window's read counts as this page.
 */
async function agentPlain(st, url) {
  if (st.pages >= st.maxPages) throw new Error(`The page limit for this run (${st.maxPages}) is reached. Collect what you have and finish with web_done.`);
  st.pages++;
  st.triedPlain = true;
  const t0 = Date.now();
  let got;
  try {
    got = await plainGet(url, { run: st.run, robots: st.robots, gapMs: st.gapMs, allowLocal: st.allowLocal, allowHop: (n) => siteAllowed(n, st.rules), httpsOnly: true, timeoutMs: Math.min(PLAIN_MS, Math.round(st.lim.pageMs / 3)) });
  } catch (e) {
    st.pages = Math.max(0, st.pages - 1);
    st.triedPlain = false;
    if (isStopped(st.run) || e?.message === 'Stopped.') throw new StoppedError();
    throw e;
  }
  let why = got.why;
  if (got.res) {
    st.log.push({ ...logLine(got.res), ms: Date.now() - t0 });
    // (Research stress test 2026-12-09: an error answer (404, 429 after waiting, 500) is the answer, said plainly;
    // before, the page was asked for again at once in the window and its error page given as the page.)
    const bad = answerError(url, got.res);
    if (bad) {
      st.triedPlain = false;
      throw bad;
    }
    const body = net.decode(got.res);
    why = mainContent.needsBrowser(got.res, body);
    if (!why) {
      const v = plainView(body, got.res.url, { content: st.content });
      if (st.content !== 'whole' && v.used !== 'main') why = 'it has little main content without its scripts';
      else return { ...v, consentWall: false, captcha: false, status: got.res.status, noStore: pageCache.noStore(got.res.headers) };
    }
  }
  if (isStopped(st.run)) throw new StoppedError();
  st.pages = Math.max(0, st.pages - 1);
  st.log.push({ method: 'NOTE', url, note: `Opening it with its scripts: ${why}.` });
  return null;
}
async function agentClick(id, label, nth = 1) {
  const st = agentOf(id);
  const { clickIn, NEVER } = require('../logins/pageRead.cjs');
  // (The AI's last page came from the saved copy: the window loads it first, so the click happens on that page.)
  if (st.cachedView) {
    // (A page just downloaded plainly is the same page: not another page of the limit, and no wait for the site.)
    const plain = st.plainView === st.cachedView;
    await agentLoad(st, st.cachedView, { again: plain });
    if (plain) st.pages = Math.max(0, st.pages - 1);
    st.cachedView = '';
    st.plainView = '';
  }
  let w = st.w;
  const before = w.webContents.getURL();
  if (!before || before === 'about:blank') throw new Error('Open a page with web_open first.');
  if (st.pages >= st.maxPages) throw new Error(`The page limit for this run (${st.maxPages}) is reached. Collect what you have and finish with web_done.`);
  let r;
  try {
    r = await guard.call(w, `(${clickIn.toString()})(${JSON.stringify(String(label))}, ${Number(nth) || 1}, ${JSON.stringify(NEVER.source)})`, st.lim.callMs);
  } catch (e) {
    if (e?.closed) throw new StoppedError();
    if (!e?.frozen) r = null;
    else {
      // Frozen before the click: reload the page once and say so; the AI can click again.
      await guard.endRenderer(w);
      st.pages = Math.max(0, st.pages - 1);
      await agentLoad(st, st.current || before);
      throw new Error(`The page froze before the click (${e.message}). Kea reloaded it: try the click again, or another page.`);
    }
  }
  if (!r) throw new Error('Kea couldn’t click on this page.');
  if (r.refused) throw new Error(`“${r.refused}” would send, buy, post or change something, so Kea doesn’t click it. The Web agent only reads.`);
  if (!r.clicked) throw new Error(`Nothing clickable called “${label}” here. Things that can be clicked: ${(r.options || []).slice(0, 50).join(' | ')}`);
  st.pages++;
  // What the click leads to: a new page (wait for its HTML, at most 2.5 s to start), then the usual settle.
  await new Promise((resolve) => {
    const t = setTimeout(done, 2500);
    function done() {
      clearTimeout(t);
      w.webContents.removeListener('dom-ready', done);
      w.webContents.removeListener('did-stop-loading', done);
      resolve();
    }
    w.webContents.once('dom-ready', done);
    w.webContents.once('did-stop-loading', done);
  });
  let read;
  try {
    await guard.settle(w, st.lim, Date.now(), 4000);
    read = await readAgentPage(st, w);
  } catch (e) {
    if (isStopped(st.run) || e?.closed) throw new StoppedError();
    if (!e?.frozen) throw e;
    // The page froze after the click: reload where it is once (or close it if that freezes too).
    const at = w.webContents.getURL() || before;
    await guard.endRenderer(w);
    st.pages = Math.max(0, st.pages - 1);
    read = await agentLoad(st, at);
  }
  w = st.w;
  const now = read.url || w.webContents.getURL();
  st.log.push({ method: 'CLICK', url: now, label: r.clicked });
  if (now !== before && !siteAllowed(now, st.rules)) {
    w.loadURL(before).catch(() => {});
    throw new Error(`That led to ${net.hostOf(now)}, which isn’t an allowed site, so Kea went back.`);
  }
  if (read.captcha) {
    st.blockedHosts.add(net.hostOf(now));
    throw captchaError(now);
  }
  st.full = read;
  st.current = now;
  st.lastStatus = 200;
  const view = { clicked: r.clicked, ...agentView(st, read, 0) };
  const n = learnRead(st, '', view, r.clicked);
  if (n) view.address_note = n;
  return view;
}
function agentEnd(id) {
  const st = agents.get(id);
  if (!st) return { log: [], refused: [] };
  agents.delete(id);
  closeWindow(st.w);
  limiter.endRun(st.run);
  runWindows.delete(st.run);
  return { log: st.log, refused: st.refused, pages: st.pages, captcha: [...st.blockedHosts], ...(st.learn ? { addressMap: st.learn.map('') } : {}) };
}

// Pages that worked in a pipeline run (the listing, the detail-page pattern), so its later steps can open them directly.
const notes = new Map(); // run scope -> { at, pages: [{ url, title, rows }], patterns: [] }
function runNotes(run) {
  const n = notes.get(pageCache.scopeOf(run));
  return n ? { pages: n.pages.slice(-20), patterns: n.patterns.slice(-5) } : { pages: [], patterns: [] };
}
function remember(run, { pages = [], pattern = '' } = {}) {
  const k = pageCache.scopeOf(run);
  if (!k) return false;
  for (const [key, n] of notes) if (Date.now() - n.at > 3 * 3600_000) notes.delete(key);
  let n = notes.get(k);
  if (!n) notes.set(k, (n = { at: Date.now(), pages: [], patterns: [] }));
  n.at = Date.now();
  for (const p of (Array.isArray(pages) ? pages : []).slice(0, 50)) if (p && /^https?:/.test(String(p.url)) && !n.pages.some((x) => x.url === p.url)) n.pages.push({ url: String(p.url).slice(0, 500), title: String(p.title || '').slice(0, 120), rows: Number(p.rows) || 0 });
  if (pattern && /^https?:/.test(pattern) && !n.patterns.includes(pattern)) n.patterns.push(String(pattern).slice(0, 300));
  return true;
}

/** A visible window on a pipeline's own session, so the person signs in once; resolves when they close it. */
function signIn({ profile, url, allowLocal }) {
  const part = `persist:pipeline-${String(profile || 'default').replace(/[^\w-]/g, '_')}`;
  net.checkUrl(url, { allowLocal: !!allowLocal, httpsOnly: true });
  const ses = prepare(electron().session.fromPartition(part));
  return new Promise((resolve) => {
    const w = new (electron().BrowserWindow)({ width: 1100, height: 820, title: 'Kea: sign in for this pipeline (close this window when you’re done)', autoHideMenuBar: true, webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false } });
    const wcId = w.webContents.id;
    localOk.set(wcId, !!allowLocal);
    w.webContents.once?.('destroyed', () => localOk.delete(wcId));
    w.webContents.setWindowOpenHandler(({ url: u }) => {
      if (/^https:/.test(u)) w.loadURL(u).catch(() => {});
      return { action: 'deny' };
    });
    w.on('closed', () => resolve({ ok: true }));
    w.loadURL(url).catch(() => {});
  });
}

function stop(run) {
  run = String(run);
  stoppedRuns.set(run, Date.now());
  const r = runs.get(run);
  if (r) for (const c of r.aborts) c.abort();
  runs.delete(run);
  limiter.endRun(run);
  for (const st of [...agents.values()]) if (st.run === run) agentEnd(st.id);
  // (Stop closes every hidden window the run opened: a rendered "Read a web page" too, frozen or not.)
  for (const w of [...(runWindows.get(run) || [])]) closeWindow(w);
  runWindows.delete(run);
  return true;
}

const plainError = (e) => ({ error: mask(String(e?.message || e)).replace(/^Error: /, ''), ...(e?.captcha ? { captcha: true } : {}), ...(e?.robots ? { robots: true } : {}), ...(e?.refused ? { refused: e.refused } : {}), ...(e?.frozen ? { frozen: true } : {}), ...(e?.stopped ? { stopped: true } : {}) });
/**
 * Kea's own checks, in a development copy only: KEA_FAKE_API="api.stripe.com=http://127.0.0.1:47202" sends a ready-made
 * app step's requests for that host to a fake server on this PC, so the screenshot harness never reaches a real service.
 */
function devApi(args) {
  const map = !electron().app.isPackaged && process.env.KEA_FAKE_API;
  if (!map || !args?.url) return args;
  for (const pair of String(map).split(',')) {
    const [h, to] = pair.split('=');
    try {
      const u = new URL(args.url);
      if (h && to && u.host === h.trim()) return { ...args, url: `${to.trim().replace(/\/$/, '')}${u.pathname}${u.search}`, allowLocal: true };
    } catch {}
  }
  return args;
}

function register() {
  const { handleApp } = require('../ipc/ipcGuard.cjs');
  handleApp(electron().ipcMain, 'pipelines:web', async (_e, op, args = {}) => {
    try {
      if (op === 'http') return await httpStep(devApi(args));
      if (op === 'fetch') return await fetchStep(args);
      if (op === 'agent-start') return agentStart(args);
      if (op === 'agent-open') return await agentOpen(args.id, args.url, args.offset, { refresh: !!args.refresh, render: !!args.render });
      if (op === 'agent-click') return await agentClick(args.id, args.text, args.nth);
      if (op === 'agent-end') return agentEnd(args.id);
      if (op === 'sign-in') return await signIn(args);
      if (op === 'stop') return stop(args.run);
      if (op === 'remember') return remember(args.run, args);
      if (op === 'run-pages') return runNotes(args.run);
      if (op === 'check-sites') return parseAllowlist(args.sites);
      // (Kea's own AI passes on web search only from a Kea account server with `webSearch`, KeaC 0.27.)
      // (Kea 0.138: the "Use a tool from an MCP server" step: core/connect/mcpClient.cjs.)
      if (op === 'mcp-tools') return await require('./mcpClient.cjs').listTools(args);
      if (op === 'mcp-call') return await require('./mcpClient.cjs').callTool(args);
      if (op === 'kea-web-search') return (await require('../account/features.cjs').accountFeatures().catch(() => [])).includes('webSearch');
      return { error: `Unknown web operation “${op}”.` };
    } catch (e) {
      return plainError(e);
    }
  });
}

module.exports = { register, httpStep, fetchStep, readPage, polite, plainGet, limiter, robotsCache, robotsCheck, stop, _agent: { agentStart, agentOpen, agentClick, agentEnd, remember, runNotes, plainView }, _test: { runs, localOk, runWindows, prepare, captchaIn, learnStart, learnRead } };
