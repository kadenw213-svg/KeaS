// Google Apps Script through Google's own Apps Script API (script.googleapis.com), for the Google tools
// (tools/builtin/google.cjs): read a script project's files (its code and its manifest), change them, and make a new
// script on a sheet, form or document that has none.
// - No browser: Google refuses sign-in inside an app's own browser (docs/contracts/realbrowser.md).
// - Its own consent, asked once: the scope https://www.googleapis.com/auth/script.projects is added to Kea's Google
//   connection the first time a script tool is used (incremental consent, connect/google.cjs ensureScopes), so people
//   who never touch Apps Script are never asked for it. While Google hasn't verified Kea for this scope, the consent
//   screen shows Google's "unverified app" warning, and at most 100 people can give it.
// - Each person switches the API on once, for their own account, at https://script.google.com/home/usersettings.
//   Until then Google answers 403 "User has not enabled the Apps Script API": Kea opens that page and says one line.
// - Finding the script of a sheet or a form (a "bound" script). What Google allows, as far as its API goes:
//     * projects.get answers a script's `parentId` (the sheet, form or document it belongs to): script → container;
//     * there is no call the other way round. A bound script is not a file in Drive (files.list never returns it,
//       whatever the scope), and the Apps Script API has no search by parentId;
//     * projects.create with a parentId makes a NEW bound script on a container; it doesn't return an existing one.
//   So the first time, the script's own id or link is needed (the address of the editor tab: Extensions → Apps
//   Script). Kea then remembers which container it belongs to (from parentId), and from then on the sheet's or the
//   form's link is enough. A stand-alone script is a Drive file (application/vnd.google-apps.script) and is found
//   like any other.
// - scripts.run isn't here: it only runs a script deployed as an API executable in the same Google Cloud project as
//   the app that calls it, which a person's own script never is.
// Pure over `fetchJson(url, init)` (Kea's Google connection, or a stand-in in tests): test/connect/googleScript.test.mjs.
'use strict';

const SCRIPT = 'https://script.googleapis.com';
const SCOPE = 'https://www.googleapis.com/auth/script.projects';
const SCOPE_READ = 'https://www.googleapis.com/auth/script.projects.readonly';
const USER_SETTINGS = 'https://script.google.com/home/usersettings';
const USER_OFF = /User has not enabled the Apps Script API/i;
const API_OFF = /has not been used in project|it is disabled|SERVICE_DISABLED|accessNotConfigured/i;
const NO_SCOPE = /insufficient (authentication )?scopes|insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i;
const TYPES = ['SERVER_JS', 'HTML', 'JSON'];
const EXT = { SERVER_JS: '.gs', HTML: '.html', JSON: '.json' };

const plain = (message, more = {}) => Object.assign(new Error(message), { plain: true, ...more });

/** A script's id from an id or its editor's link (script.google.com/…/projects/<id>/edit, …/d/<id>/edit). '' when it is neither. */
function scriptIdOf(v) {
  const s = String(v || '').trim();
  if (/^https?:\/\//i.test(s)) {
    let u = null;
    try {
      u = new URL(s);
    } catch {}
    if (!u || u.hostname !== 'script.google.com') return '';
    return (/\/projects\/([\w-]{20,200})/.exec(u.pathname) || /\/d\/([\w-]{20,200})/.exec(u.pathname) || [])[1] || '';
  }
  return (/^([\w-]{20,200})$/.exec(s) || [])[1] || '';
}

/** Google's error in words the person can act on. `code`: USER_OFF (their own switch), API_OFF, SCOPE, NO_ACCOUNT. */
function scriptProblem(err) {
  if (err?.plain) return err;
  const msg = String(err?.message || err || '');
  const status = err?.status;
  const e = (() => {
    if (USER_OFF.test(msg)) return plain(`Apps Script isn’t switched on for the person’s Google account yet. Kea opened ${USER_SETTINGS} for them: tell them, in one line, to switch on “Google Apps Script API” there and say when it’s done; then make this call again.`, { status, code: 'USER_OFF' });
    if (API_OFF.test(msg) || err?.code === 'API_OFF') return plain('Apps Script isn’t switched on for Kea yet, so Kea can’t read or change scripts. (For Kea’s owner: turn on the Apps Script API in Kea’s Google Cloud project.)', { status, code: 'API_OFF' });
    if (err?.code === 'NO_ACCOUNT' || status === 401) return plain('Google isn’t connected. Connect it (connect_service, service "Google"), then try again.', { status, code: 'NO_ACCOUNT' });
    if (err?.code === 'SCOPE' || NO_SCOPE.test(msg)) return plain('Kea doesn’t have the person’s permission for Apps Script yet.', { status, code: 'SCOPE' });
    if (status === 404) return plain('Google has no script with that id, or the person can’t open it. Check the id: it is in the address of the script editor’s tab (…/projects/<id>/edit).', { status });
    if (status === 403) return plain('The person’s Google account may not open or change this script (they aren’t one of its editors).', { status });
    if (status === 429 || /rate limit|quota/i.test(msg)) return plain('Apps Script asked Kea to slow down. Try again in a few minutes.', { status });
    if (status === 400) return plain(`Google refused the script as written: ${msg || 'no reason given'}. Fix that and send it again; nothing was changed.`, { status });
    return plain(msg || 'Apps Script didn’t answer.', { status });
  })();
  e.cause = err;
  return e;
}

const fileName = (f) => `${f.name}${EXT[f.type] || ''}`;
/** A file's name as Google keeps it (no extension), and the type its extension names. */
function nameAndType(raw, type) {
  const s = String(raw || '').trim().replace(/[\u0000-\u001f]/g, '');
  const m = /^(.*)\.(gs|js|html|json)$/i.exec(s);
  const name = (m ? m[1] : s).slice(0, 200);
  const byExt = m ? { gs: 'SERVER_JS', js: 'SERVER_JS', html: 'HTML', json: 'JSON' }[m[2].toLowerCase()] : '';
  const t = name === 'appsscript' ? 'JSON' : TYPES.includes(String(type || '').toUpperCase()) ? String(type).toUpperCase() : byExt || '';
  return { name, type: t };
}

const meta = (fetchJson, id) => fetchJson(`${SCRIPT}/v1/projects/${encodeURIComponent(id)}`);
const content = (fetchJson, id) => fetchJson(`${SCRIPT}/v1/projects/${encodeURIComponent(id)}/content`);
const shape = (m, c) => ({
  id: String(m?.scriptId || c?.scriptId || ''),
  title: String(m?.title || '').trim(),
  parentId: String(m?.parentId || ''),
  files: (c?.files || []).map((f) => ({ name: String(f.name || ''), type: TYPES.includes(f.type) ? f.type : 'SERVER_JS', source: String(f.source ?? '') }))
});

/** Read a script project: { id, title, parentId ('' for a stand-alone script), files: [{ name, type, source }] }. */
async function scriptRead(fetchJson, a) {
  const id = scriptIdOf(a.script);
  if (!id) throw plain('Give the script’s id or the link of its editor tab (https://script.google.com/…/projects/<id>/edit).');
  try {
    const m = await meta(fetchJson, id);
    return shape(m, await content(fetchJson, id));
  } catch (err) {
    throw scriptProblem(err);
  }
}

/** A read project as text for the AI (the code is whoever's wrote it: outside data). */
function scriptText(p, max = 180000) {
  const lines = [`Apps Script project “${p.title || '(no title)'}” (script id ${p.id})${p.parentId ? `, bound to the Google file with id ${p.parentId}` : ', stand-alone'}`, `Files: ${p.files.map(fileName).join(', ') || '(none)'}`];
  let left = max;
  for (const f of p.files) {
    const src = f.source.length > left ? `${f.source.slice(0, Math.max(0, left))}\n[cut off: ${f.source.length - Math.max(0, left)} more characters]` : f.source;
    left -= src.length;
    lines.push('', `===== ${fileName(f)} =====`, src);
  }
  return lines.join('\n');
}

/**
 * The project's files after a change (pure; tested):
 *   a.files   [{ name, source, type? }]   a file written whole: replaces the one of that name, or is added
 *   a.edits   [{ file, find, replace }]   one exact passage of a file replaced (it must be there exactly once)
 *   a.remove  [name]                      files taken out (never the manifest)
 * → { files, done: [what changed, in words] }
 */
function plan(current, a) {
  const files = current.map((f) => ({ name: f.name, type: f.type, source: f.source }));
  const done = [];
  const find = (raw) => {
    const { name, type } = nameAndType(raw);
    const hits = files.filter((f) => f.name.toLowerCase() === name.toLowerCase() && (!type || f.type === type));
    return hits.length === 1 ? hits[0] : hits.find((f) => f.name === name) || null;
  };
  const names = () => files.map(fileName).join(', ') || '(none)';
  for (const w of (Array.isArray(a.files) ? a.files : []).slice(0, 100)) {
    if (!w || typeof w !== 'object') continue;
    const { name, type } = nameAndType(w.name, w.type);
    if (!name) throw plain('A file needs its name (“Code.gs”, “Sidebar.html”).');
    if (typeof w.source !== 'string') throw plain(`“${name}” needs its \`source\`: the whole file as text.`);
    const have = find(w.name);
    if (name === 'appsscript') {
      try {
        JSON.parse(w.source);
      } catch {
        throw plain('The manifest (appsscript.json) must be valid JSON. Nothing was changed.');
      }
    }
    if (have) {
      if (have.source === w.source) continue;
      have.source = w.source;
      done.push(`rewrote ${fileName(have)}`);
    } else {
      const f = { name, type: type || 'SERVER_JS', source: w.source };
      files.push(f);
      done.push(`added ${fileName(f)}`);
    }
  }
  for (const e of (Array.isArray(a.edits) ? a.edits : []).slice(0, 200)) {
    if (!e || typeof e !== 'object') continue;
    const f = find(e.file);
    if (!f) throw plain(`The script has no file “${e.file}”. Its files: ${names()}. Nothing was changed.`);
    const from = String(e.find ?? '');
    if (!from) throw plain(`An edit to ${fileName(f)} needs \`find\`: the exact passage to replace.`);
    const n = f.source.split(from).length - 1;
    if (n !== 1) throw plain(`${n ? `That passage is in ${fileName(f)} ${n} times` : `That passage isn’t in ${fileName(f)}`}: \`find\` must be copied exactly from the file as it is now and be there once${n ? ' (take more of the lines around it)' : ' (read the script again)'}. Nothing was changed.`);
    f.source = f.source.replace(from, () => String(e.replace ?? ''));
    if (!done.includes(`edited ${fileName(f)}`)) done.push(`edited ${fileName(f)}`);
  }
  for (const r of (Array.isArray(a.remove) ? a.remove : []).slice(0, 100)) {
    const f = find(r);
    if (!f) throw plain(`The script has no file “${r}” to remove. Its files: ${names()}. Nothing was changed.`);
    if (f.name === 'appsscript') throw plain('The manifest (appsscript.json) can’t be removed: every script needs it.');
    files.splice(files.indexOf(f), 1);
    done.push(`removed ${fileName(f)}`);
  }
  const manifest = files.find((f) => f.name === 'appsscript');
  if (manifest) {
    try {
      JSON.parse(manifest.source);
    } catch {
      throw plain('The manifest (appsscript.json) would no longer be valid JSON. Nothing was changed.');
    }
  }
  return { files, done };
}

/**
 * Change a script project in one call to Google. What it held before is kept as a version of the project first
 * (Project history in the script editor), so a change can be taken back there.
 * → { id, title, done, files: [names], version (its number, or 0 when Google made none) }
 */
async function scriptUpdate(fetchJson, a, now = () => new Date()) {
  const id = scriptIdOf(a.script);
  if (!id) throw plain('Give the script’s id or the link of its editor tab.');
  try {
    const m = await meta(fetchJson, id);
    const before = shape(m, await content(fetchJson, id));
    const { files, done } = plan(before.files, a);
    if (!done.length) throw plain('Nothing to change: the script already says that. (Give `files`, `edits` or `remove`.)');
    let version = 0;
    try {
      const v = await fetchJson(`${SCRIPT}/v1/projects/${encodeURIComponent(id)}/versions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ description: `Before Kea’s change, ${now().toISOString().slice(0, 16).replace('T', ' ')}` }) });
      version = Number(v?.versionNumber) || 0;
    } catch (err) {
      // (No restore point is not a reason to refuse the change the person asked for; an account or permission problem is.)
      if (USER_OFF.test(String(err?.message)) || NO_SCOPE.test(String(err?.message)) || err?.status === 401) throw err;
    }
    const r = await fetchJson(`${SCRIPT}/v1/projects/${encodeURIComponent(id)}/content`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ files }) });
    return { id, title: before.title, parentId: before.parentId, done, files: (r?.files || files).map(fileName), version };
  } catch (err) {
    throw scriptProblem(err);
  }
}

/** Make a new script on a sheet, form or document (`container`: its id), or a stand-alone one. → { id, title, parentId }. */
async function scriptCreate(fetchJson, a) {
  const title = String(a.title || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 200) || 'Kea script';
  const parentId = String(a.container || '').replace(/[^\w-]/g, '');
  try {
    const r = await fetchJson(`${SCRIPT}/v1/projects`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title, ...(parentId ? { parentId } : {}) }) });
    return { id: String(r?.scriptId || ''), title: String(r?.title || title), parentId: String(r?.parentId || parentId) };
  } catch (err) {
    throw scriptProblem(err);
  }
}

module.exports = { SCRIPT, SCOPE, SCOPE_READ, USER_SETTINGS, scriptIdOf, scriptRead, scriptText, scriptUpdate, scriptCreate, scriptProblem, _test: { plan, nameAndType, fileName } };
