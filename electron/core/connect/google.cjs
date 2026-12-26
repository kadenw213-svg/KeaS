// Google Docs, Sheets and Slides support. Google Drive for desktop only puts small shortcut files
// (.gdoc/.gsheet/.gslides) on disk; the documents themselves live in Google's cloud. Kea asks Google once for access to
// the person's Drive (OAuth for desktop apps: system browser + loopback redirect + PKCE, incremental consent), finds
// the document, downloads it as .docx/.xlsx/.pptx, and uploads changes back so it stays a Google Doc.
// It uses Kea's built-in Google client, the same one as "Sign in with Google" (oauthClients.cjs), and prefers the
// Google account the person signed in to Kea with (login_hint). Nothing to set up. Tokens are encrypted with the OS
// keychain (safeStorage) and never leave this computer except to talk to Google. While Google hasn't reviewed Kea for
// Drive, only its listed test users get through; everyone else is told plainly and offered the browser instead.
const { app, ipcMain, shell, net, safeStorage } = require('electron');
const http = require('http');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const settings = require('../settings.cjs');
const { handleApp } = require('../ipc/ipcGuard.cjs');
const oauthClients = require('../account/oauthClients.cjs');

// (The scope the feature needs; with include_granted_scopes the person's earlier Kea sign-in stays part of it.)
// Kea 0.115: drive.file (the files the person picks in Google's picker, drivePicker.cjs, and the ones Kea made) once
// Kea has a Picker key (google.pickerKey, from the build or the Kea account server). Without one, the whole Drive, as
// before. A connection made with the whole Drive keeps it and works either way.
const FULL = 'https://www.googleapis.com/auth/drive';
const FILE_ONLY = 'https://www.googleapis.com/auth/drive.file';
const pickerKey = () => {
  try {
    return oauthClients.clients().google.pickerKey || '';
  } catch {
    return '';
  }
};
const driveScopes = () => [pickerKey() ? FILE_ONLY : FULL];
/** Whether a connection can reach the whole Drive (its scopes include drive itself, not just drive.file). */
const hasFullDrive = (s) => !!s?.refresh_token && (!s.scope || /(^|\s)https:\/\/www\.googleapis\.com\/auth\/drive(\s|$)/.test(String(s.scope)));
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const TYPES = {
  gdoc: { google: 'application/vnd.google-apps.document', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ext: 'docx', kind: 'doc' },
  gsheet: { google: 'application/vnd.google-apps.spreadsheet', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: 'xlsx', kind: 'sheet' },
  gslides: { google: 'application/vnd.google-apps.presentation', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', ext: 'pptx', kind: 'slides' }
};

const tokenFile = () => path.join(app.getPath('userData'), 'google-account.bin');
let session = null; // { refresh_token, access_token, expires_at, email }

function loadSession() {
  if (session) return session;
  try {
    const raw = fs.readFileSync(tokenFile());
    session = JSON.parse(safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(raw) : raw.toString('utf8'));
  } catch {
    session = null;
  }
  return session;
}
function saveSession(s) {
  session = s;
  if (!s) return fs.rmSync(tokenFile(), { force: true });
  const json = JSON.stringify(s);
  fs.writeFileSync(tokenFile(), safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(json) : Buffer.from(json));
}

const coded = (code, message) => Object.assign(new Error(message), { code });
const NOT_HERE = 'Google Drive isn’t available in this copy of Kea. Google files open in your browser.';
const REFUSED = 'Google didn’t let Kea open your Drive yet. You can open the file in your browser instead.';
/** Kea's built-in Google client (the same as "Sign in with Google"). */
function client() {
  const g = oauthClients.clients().google;
  if (!g.id) throw coded('NO_CLIENT', NOT_HERE);
  return { id: g.id, secret: g.secret };
}
/**
 * A build with no client of its own (one built by GitHub Actions, Kea 0.160.1) gets it from the Kea account server:
 * asked before anything reads the client, so a fresh install (or the first start after updating to such a build)
 * never says Google isn't available, or "Connect Google Drive again", while that answer is on its way.
 */
async function haveClient() {
  if (!oauthClients.clients().google.id) await oauthClients.ensure();
}
/**
 * The client a saved Drive connection renews with: the one it was made with. (Kea 0.83 and older made it with the
 * person's own client, google.clientId in settings: that keeps working until they disconnect.)
 */
function clientFor(s) {
  let built = null;
  try {
    built = client();
  } catch {}
  if (s?.clientId && built && s.clientId === built.id) return built;
  const ownId = String(settings.get('google.clientId', '') || '').trim();
  if (ownId && (!s?.clientId || s.clientId === ownId)) return { id: ownId, secret: String(settings.get('google.clientSecret', '') || '').trim() };
  throw coded('NO_ACCOUNT', 'Connect Google Drive again.');
}
/** The Google account the person signed in to Kea with, if it was with Google (for login_hint). */
function keaGoogleEmail() {
  try {
    const a = require('../account/hub.cjs').current();
    return a?.hub && a.hub.provider !== 'microsoft' ? a.email : null;
  } catch {
    return null;
  }
}
/** The address that asks Google for Drive access: one consent, added to what the person already allowed Kea. */
function driveAuthorizeUrl({ clientId, port, challenge, state, loginHint, scopes = driveScopes() }) {
  const auth = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  auth.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: `http://127.0.0.1:${port}`,
    response_type: 'code',
    scope: scopes.join(' '),
    include_granted_scopes: 'true',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    access_type: 'offline',
    prompt: 'consent',
    state,
    ...(loginHint ? { login_hint: loginHint } : {})
  }).toString();
  return auth.toString();
}
/** Google saying no (the app isn't reviewed for Drive and this account isn't a test user, or access was declined). */
const refusedError = (detail) => /access_denied|unauthorized_client|invalid_client|admin_policy|disallowed|org_internal/i.test(String(detail || '')) || !detail;

const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function tokenRequest(params) {
  const res = await net.fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString()
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(j.error_description || j.error || `Google sign-in failed (${res.status})`), { oauthError: j.error || '' });
  return j;
}

let pendingLogin = null;
/**
 * Ask Google for access (system browser, loopback redirect, PKCE, incremental consent) and return the tokens:
 * { clientId, refresh_token, access_token, expires_at }. Used for Drive (signIn) and Google Calendar (gcal.cjs).
 */
async function authorize(scopes = driveScopes()) {
  await haveClient();
  const { id, secret } = client();
  const loginHint = keaGoogleEmail();
  if (pendingLogin) pendingLogin.cancel();
  return new Promise((resolve, reject) => {
    const verifier = b64url(crypto.randomBytes(48));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const state = b64url(crypto.randomBytes(16));
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname !== '/') return res.writeHead(404).end();
      const done = (ok, msg) => {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          `<!doctype html><meta charset="utf-8"><title>Kea</title><body style="font-family:Segoe UI,system-ui,sans-serif;background:#131314;color:#e3e3e3;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h2 style="font-weight:500">${ok ? 'Signed in to Google' : 'Sign-in did not finish'}</h2><p style="color:#9aa0a6">${msg}</p></div></body>`
        );
      };
      if (url.searchParams.get('state') !== state) return done(false, 'Please try again from Kea.');
      const code = url.searchParams.get('code');
      if (!code) {
        const err = url.searchParams.get('error') || '';
        done(false, 'You can close this tab and go back to Kea.');
        finish(refusedError(err) ? coded('REFUSED', REFUSED) : new Error('Google didn’t finish connecting. Try again from Kea.'));
        return;
      }
      try {
        const port = server.address().port;
        const t = await tokenRequest({ code, client_id: id, client_secret: secret, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: `http://127.0.0.1:${port}` });
        if (!t.refresh_token) throw new Error('Google didn’t give Kea lasting access. Try again from Kea.');
        done(true, 'You can close this tab and go back to Kea.');
        finish(null, { clientId: id, refresh_token: t.refresh_token, access_token: t.access_token, expires_at: Date.now() + (t.expires_in - 60) * 1000, scope: t.scope || '' });
      } catch (err) {
        done(false, String(err.message || err));
        finish(err.oauthError && refusedError(err.oauthError) ? coded('REFUSED', REFUSED) : err);
      }
    });
    // (Google's "access blocked" page never comes back to Kea: after a few minutes, the same plain message.)
    const timer = setTimeout(() => finish(coded('REFUSED', `Google didn’t finish connecting. ${REFUSED}`)), 3 * 60e3);
    const finish = (err, val) => {
      clearTimeout(timer);
      pendingLogin = null;
      setTimeout(() => server.close(), 500);
      err ? reject(err) : resolve(val);
    };
    pendingLogin = { cancel: () => finish(new Error('Replaced by a newer try.')) };
    server.listen(0, '127.0.0.1', () => {
      shell.openExternal(driveAuthorizeUrl({ clientId: id, port: server.address().port, challenge, state, loginHint, scopes }));
    });
  });
}

/** Connect Google Drive: ask for access, keep it, and note which Google account it is. */
/**
 * Connect Google (Kea 0.102.1): one consent for everything Kea uses Google for: Drive (Docs, Sheets, Slides), Contacts
 * (read-only, to find people) and Gmail: sending (messages Kea drafted) and, unless it is switched off in Settings,
 * reading, so Kea can take a site's sign-in code or confirmation link from the email itself (logins/mailCodes.cjs). Each part keeps
 * its own copy of the connection, so disconnecting one leaves the others.
 */
async function connectAll() {
  await oauthClients.ensure();
  const s = await authorize([...driveScopes(), 'https://www.googleapis.com/auth/contacts.readonly', ...require('./mail.cjs').connectScopes()]);
  saveSession(s);
  try {
    const about = await api('/about?fields=user(emailAddress,displayName)');
    s.email = about.user?.emailAddress;
    s.name = about.user?.displayName;
    saveSession(s);
  } catch {}
  const has = (scope) => !s.scope || String(s.scope).includes(scope);
  if (has('contacts.readonly')) require('./contacts.cjs').adopt({ ...s });
  if (has('gmail.send')) require('./mail.cjs').adopt({ ...s });
  return { email: s.email, name: s.name, contacts: has('contacts.readonly'), mail: has('gmail.send') };
}

async function signIn() {
  await oauthClients.ensure();
  const s = await authorize(driveScopes());
  saveSession(s);
  try {
    const about = await api('/about?fields=user(emailAddress,displayName)');
    s.email = about.user?.emailAddress;
    s.name = about.user?.displayName;
    saveSession(s);
  } catch {}
  return { email: s.email, name: s.name };
}

/** Whether Kea's Google connection already holds one of these scopes. */
function hasScope(...scopes) {
  const s = loadSession();
  const held = String(s?.scope || '').split(/\s+/);
  return !!s?.refresh_token && scopes.some((x) => held.includes(x));
}
/**
 * Add scopes to the Google connection there is (incremental consent: Google shows only what is new, and what the
 * person allowed before stays). For a part of Google few people use (Apps Script): asked the first time it is
 * needed, never at connecting. Opens the person's browser, so only ever from a chat with the person in it.
 */
async function addScopes(scopes) {
  const old = loadSession();
  if (!old?.refresh_token) throw coded('NO_ACCOUNT', 'Connect Google Drive first.');
  await oauthClients.ensure();
  const s = await authorize([...new Set([...driveScopes(), ...scopes])]);
  saveSession({ ...s, email: old.email, name: old.name });
  return true;
}

/** A fresh access token for a saved connection (renewed with its refresh token when it has expired). */
async function refreshed(s) {
  if (s.access_token && Date.now() < s.expires_at) return s;
  await haveClient();
  const { id, secret } = clientFor(s);
  const t = await tokenRequest({ client_id: id, client_secret: secret, refresh_token: s.refresh_token, grant_type: 'refresh_token' });
  return { ...s, access_token: t.access_token, expires_at: Date.now() + (t.expires_in - 60) * 1000 };
}

async function accessToken() {
  const s = loadSession();
  if (!s || !s.refresh_token) {
    const e = new Error('Connect Google Drive first.');
    e.code = 'NO_ACCOUNT';
    throw e;
  }
  if (s.access_token && Date.now() < s.expires_at) return s.access_token;
  await haveClient();
  const { id, secret } = clientFor(s);
  try {
    const t = await tokenRequest({ client_id: id, client_secret: secret, refresh_token: s.refresh_token, grant_type: 'refresh_token' });
    s.access_token = t.access_token;
    s.expires_at = Date.now() + (t.expires_in - 60) * 1000;
    saveSession(s);
    return s.access_token;
  } catch (err) {
    if (/invalid_grant|expired|revoked/i.test(err.message)) {
      saveSession(null);
      const e = new Error('Your Google Drive connection ended. Connect it again.');
      e.code = 'NO_ACCOUNT';
      throw e;
    }
    throw err;
  }
}

const API_OFF = /has not been used in project|it is disabled|SERVICE_DISABLED|accessNotConfigured/i;
const API_OFF_TEXT = 'Google Drive isn’t switched on for Kea yet, so Kea can’t open Drive files. (For Kea’s owner: turn on the Google Drive API in Kea’s Google Cloud project.)';
/**
 * Google's error for a service (Gmail, Contacts, Calendar) in words a person can act on: the service switched off in
 * Kea's Google Cloud project, a permission they didn't give, or Google's own message for anything else.
 */
function googleError(service, msg, status) {
  const m = String(msg || '');
  if (API_OFF.test(m)) return Object.assign(new Error(`${service} isn’t switched on for Kea yet. (For Kea’s owner: turn on the ${service} API in Kea’s Google Cloud project.)`), { code: 'API_OFF', status });
  if (/insufficient (authentication )?scopes|insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(m)) return Object.assign(new Error(`Kea doesn’t have permission for ${service} yet. Connect Google again (Settings → Google account) and tick every box Google shows.`), { code: 'SCOPE', status });
  if (status === 429 || /rate limit|quota/i.test(m)) return Object.assign(new Error(`${service} is busy for Kea right now. Try again in a few minutes.`), { code: 'BUSY', status });
  return Object.assign(new Error(m || `${service} answered with an error (${status}).`), { status });
}
async function api(pathAndQuery, init = {}, raw = false) {
  const token = await accessToken();
  const url = pathAndQuery.startsWith('http') ? pathAndQuery : API + pathAndQuery;
  const res = await net.fetch(url, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${token}` } });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    const msg = j.error?.message || `Google Drive error ${res.status}`;
    // (Kea's Google Cloud project has the Drive API switched off: nobody's Drive works until its owner turns it on.)
    if (API_OFF.test(msg)) throw Object.assign(new Error(API_OFF_TEXT), { code: 'API_OFF', status: res.status });
    const e = new Error(/exportSizeLimitExceeded|too large/i.test(msg) ? 'This file is too large for Google to export (over 10 MB).' : msg);
    e.status = res.status;
    throw e;
  }
  return raw ? res : res.json();
}

// Escape a value for a Drive search query string.
const q = (s) => "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";

// ---------- Google's file picker (Kea 0.115, drive.file) ----------
/** Whether Kea opens Drive through Google's picker here: it has a Picker key and the connection isn't whole-Drive. */
const pickerMode = () => !!pickerKey() && !hasFullDrive(loadSession());
/**
 * Show Google's picker: the files chosen ([{ id, name, mimeType, size }], [] when closed). Connects Google first when
 * it isn't. Picking a file is what lets Kea open it.
 */
async function pickFiles(opts = {}) {
  if (!pickerKey()) await oauthClients.ensure();
  const key = pickerKey();
  if (!key) throw coded('NO_PICKER', 'Google Drive’s file picker isn’t set up in this copy of Kea yet.');
  if (!loadSession()?.refresh_token) await signIn();
  const token = await accessToken();
  const { BrowserWindow } = require('electron');
  return require('./drivePicker.cjs').pick({ token, apiKey: key, clientId: client().id, parent: BrowserWindow.getFocusedWindow(), ...opts });
}
/** Kea can't reach this file yet (drive.file: it wasn't picked). */
const noAccess = (err) => err && (err.status === 404 || err.status === 403) && !API_OFF.test(err.message || '');
/**
 * Run `fn` on a Drive file; when Google says Kea can't reach it (a link or shortcut to a file that was never picked),
 * ask the person once in Google's picker, showing just that file, then try again.
 */
async function withAccess(id, fn, what = 'this file') {
  try {
    return await fn();
  } catch (err) {
    if (!noAccess(err) || !pickerMode()) throw err;
    const picked = await pickFiles({ fileIds: [id], title: `Let Kea open ${what}` });
    if (!picked.some((f) => f.id === id)) throw coded('NOT_PICKED', `Kea can open ${what} once you choose it in Google’s window.`);
    return fn();
  }
}
/** Picked files sorted for a context folder: Docs, Sheets and Slides linked live, the rest copied (pure; tested). */
function sortPicked(files, canLink = true) {
  const links = [];
  const copies = [];
  for (const f of files || []) {
    const kind = kindOfMime(f.mimeType);
    if (canLink && (kind === 'doc' || kind === 'sheet' || kind === 'slides')) links.push({ id: f.id, name: f.name, kind });
    else copies.push(f.id);
  }
  return { links, copies };
}

/**
 * Find the Drive file behind a local shortcut such as G:\My Drive\School\Essay.gdoc.
 * Older shortcut files contain the document id; newer ones can't be read, so walk the folder path.
 */
async function resolve(localPath) {
  const ext = path.extname(localPath).slice(1).toLowerCase();
  const type = TYPES[ext];
  if (!type) throw new Error('Not a Google Docs file.');
  try {
    const j = JSON.parse(fs.readFileSync(localPath, 'utf8'));
    const id = j.doc_id || (j.url && /[?&]id=([\w-]+)|\/d\/([\w-]+)/.exec(j.url)?.slice(1).find(Boolean));
    if (id) return { id, type };
  } catch {}

  const parts = path.resolve(localPath).split(/[\\/]/).filter(Boolean);
  // (drive.file can't search the Drive by folder names: the person picks the file, with Google's picker searching for it.)
  if (pickerMode()) {
    const title = parts[parts.length - 1].replace(/\.(gdoc|gsheet|gslides)$/i, '');
    const picked = await pickFiles({ query: title, mimeTypes: [type.google], title: `Choose “${title}” in Google Drive` });
    if (!picked.length) throw coded('NOT_PICKED', `Kea can open “${title}” once you choose it in Google’s window.`);
    return { id: picked[0].id, type };
  }
  let i = parts.findIndex((p) => p === 'My Drive' || p === 'Shared drives');
  if (i < 0) throw new Error("Kea couldn't tell where this file is in your Google Drive.");
  let parent = 'root';
  let driveId = null;
  if (parts[i] === 'Shared drives') {
    const drives = await api(`/drives?pageSize=100&q=${encodeURIComponent('name = ' + q(parts[i + 1]))}`);
    if (!drives.drives?.length) throw new Error(`Shared drive "${parts[i + 1]}" was not found.`);
    driveId = parent = drives.drives[0].id;
    i++;
  }
  const folders = parts.slice(i + 1, -1);
  const title = parts[parts.length - 1].replace(/\.(gdoc|gsheet|gslides)$/i, '');
  const extra = driveId ? `&corpora=drive&driveId=${driveId}&includeItemsFromAllDrives=true&supportsAllDrives=true` : '';
  for (const f of folders) {
    const r = await api(`/files?fields=files(id)&pageSize=5${extra}&q=${encodeURIComponent(`${q(parent)} in parents and name = ${q(f)} and mimeType = 'application/vnd.google-apps.folder' and trashed = false`)}`);
    if (!r.files?.length) throw new Error(`Folder "${f}" was not found in Google Drive.`);
    parent = r.files[0].id;
  }
  const r = await api(`/files?fields=files(id,name,modifiedTime)&orderBy=modifiedTime desc&pageSize=5${extra}&q=${encodeURIComponent(`${q(parent)} in parents and name = ${q(title)} and mimeType = ${q(type.google)} and trashed = false`)}`);
  if (!r.files?.length) throw new Error(`"${title}" was not found in Google Drive.`);
  return { id: r.files[0].id, type };
}

// (Tests swap these for stand-ins: no real Google calls, no browser.)
const hooks = { api: (...a) => api(...a), openExternal: (url) => shell.openExternal(url), withAccess: (...a) => withAccess(...a) };
const cleanId = (s) => String(s || '').replace(/[^\w-]/g, '').slice(0, 200);
const META_FIELDS = 'id,name,mimeType,modifiedTime,capabilities(canEdit)';

/**
 * A Google Doc, Sheet or Slides exported as its Office file, in the shape the renderer opens as a tab (`google:open`,
 * `google:openById`, `google:create`). `meta` is the file's Drive metadata (name, modifiedTime, capabilities).
 */
async function exportForEditing(id, type, meta) {
  const res = await hooks.api(`/files/${id}/export?mimeType=${encodeURIComponent(type.mime)}`, {}, true);
  const data = new Uint8Array(await res.arrayBuffer());
  return { id, name: meta.name, ext: type.ext, kind: type.kind, google: type.google, canEdit: meta.capabilities?.canEdit !== false, modifiedTime: meta.modifiedTime, data };
}

async function openFile(localPath) {
  const { id, type } = await resolve(localPath);
  const meta = await hooks.withAccess(id, () => hooks.api(`/files/${id}?fields=id,name,modifiedTime,capabilities(canEdit)&supportsAllDrives=true`), `“${path.basename(localPath).replace(/\.(gdoc|gsheet|gslides)$/i, '')}”`);
  return exportForEditing(id, type, meta);
}

/** Google's own editor for a Drive file (by its Google type; any other file: Drive's viewer). */
function editUrl(id, mimeType) {
  const kind = Object.values(NEW_KINDS).find((k) => k.google === mimeType)?.path;
  return kind ? `https://docs.google.com/${kind}/d/${id}/edit` : `https://drive.google.com/open?id=${id}`;
}

/**
 * Open a Drive file by its id (a file Kea made, a linked file, one from the Drive browser): Docs, Sheets and Slides
 * come back like `google:open` and save back with `google:save`. A Form or any other file can't be edited in Kea: it
 * comes back as { id, name, url, browser: true } (Google's address for it), and the renderer opens the browser.
 */
async function openById(rawId) {
  const id = cleanId(rawId);
  if (!id) throw new Error('That isn’t a Google Drive file.');
  const meta = await hooks.withAccess(id, () => hooks.api(`/files/${id}?fields=${META_FIELDS}&supportsAllDrives=true`), 'this file');
  const type = Object.values(TYPES).find((t) => t.google === meta.mimeType);
  if (!type) return { id, name: meta.name, url: editUrl(id, meta.mimeType), browser: true };
  return exportForEditing(id, type, meta);
}

// ---------- New Google files (Kea 0.159) ----------
// Made through Drive (files.create with the Google type): drive.file allows files Kea makes, so this works on either
// connection. Docs, Sheets and Slides then open in Kea's editors and save back; Forms open in Google's editor.
const NEW_KINDS = {
  doc: { google: TYPES.gdoc.google, label: 'Google Doc', path: 'document' },
  sheet: { google: TYPES.gsheet.google, label: 'Google Sheet', path: 'spreadsheets' },
  slides: { google: TYPES.gslides.google, label: 'Google Slides', path: 'presentation' },
  form: { google: 'application/vnd.google-apps.form', label: 'Google Form', path: 'forms' }
};
/** A Drive file name: no control characters, at most 200 characters, "Untitled <type>" when empty. */
const cleanTitle = (s, kind) => String(s || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200) || `Untitled ${NEW_KINDS[kind]?.label || 'file'}`;
/** The Drive request that makes a new Google file (pure; tested). folderId empty: My Drive. */
function createRequest({ kind, name, folderId } = {}) {
  const k = NEW_KINDS[kind];
  if (!k) throw new Error('Kea can make a new Google Doc, Sheet, Slides or Form.');
  const parent = cleanId(folderId);
  const body = { name: cleanTitle(name, kind), mimeType: k.google, ...(parent ? { parents: [parent] } : {}) };
  return { path: `/files?supportsAllDrives=true&fields=${encodeURIComponent(META_FIELDS)}`, init: { method: 'POST', headers: { 'Content-Type': 'application/json; charset=UTF-8' }, body: JSON.stringify(body) } };
}
/**
 * Make a new Google file. Docs, Sheets and Slides come back ready to open as a tab (the `google:open` shape, plus
 * created: true and its url), unless `inBrowser`: then, like a Form, Google's editor opens in the browser and it
 * returns { id, name, kind, url, browser: true }.
 */
async function createFile(a = {}) {
  const { path: p, init } = createRequest(a);
  const made = await hooks.api(p, init);
  const id = cleanId(made?.id);
  if (!id) throw new Error('Google Drive didn’t make the file. Try again.');
  const url = editUrl(id, NEW_KINDS[a.kind].google);
  if (a.kind === 'form' || a.inBrowser) {
    await hooks.openExternal(url);
    return { id, name: made.name, kind: a.kind, url, browser: true };
  }
  const type = Object.values(TYPES).find((t) => t.google === NEW_KINDS[a.kind].google);
  return { ...(await exportForEditing(id, type, made)), created: true, url };
}

/** A Google Doc, Sheet or Slides link (or its id): the file's id. */
const idFromLink = (s) => (/\/d\/([\w-]{20,})/.exec(String(s)) || /[?&]id=([\w-]{20,})/.exec(String(s)) || /^([\w-]{20,})$/.exec(String(s).trim()) || [])[1] || null;

/** What a linked Google file is (for adding it to a project): { id, name, kind }. */
async function linkInfo(link) {
  const id = idFromLink(link);
  if (!id) throw new Error('That isn’t a Google Docs, Sheets or Slides link.');
  const meta = await withAccess(id, () => api(`/files/${id}?fields=id,name,mimeType&supportsAllDrives=true`), 'the linked file');
  const kind = Object.values(TYPES).find((t) => t.google === meta.mimeType)?.kind;
  if (!kind) throw new Error('Kea can read Google Docs, Sheets and Slides from a project.');
  return { id, name: meta.name, kind };
}

/**
 * A Google file's text as it is now, for Claude reading a project: a Sheet as CSV (its first tab), a Doc or Slides as
 * plain text. Read through the Drive connection (Settings → Google account), never stored.
 */
async function exportText(id) {
  const meta = await api(`/files/${id}?fields=name,mimeType&supportsAllDrives=true`).catch((err) => {
    if (noAccess(err) && pickerMode()) throw coded('NOT_PICKED', 'Kea can’t open this Google file any more. Add it to the folder again with Add files → From Google Drive.');
    throw err;
  });
  const mime = meta.mimeType === TYPES.gsheet.google ? 'text/csv' : 'text/plain';
  const res = await api(`/files/${id}/export?mimeType=${encodeURIComponent(mime)}`, {}, true);
  return { name: meta.name, text: await res.text() };
}

/**
 * A Google Doc, Sheet or Slides as an Office file (.docx / .xlsx / .pptx), for a context folder that is being shared
 * (Kea 0.102): everyone it's shared with gets the same copy, kept in Kea cloud.
 */
async function exportOffice(id) {
  const meta = await api(`/files/${id}?fields=name,mimeType&supportsAllDrives=true`);
  const t = Object.values(TYPES).find((x) => x.google === meta.mimeType);
  if (!t) throw new Error(`${meta.name} isn’t a Google Doc, Sheet or Slides file.`);
  const res = await api(`/files/${id}/export?mimeType=${encodeURIComponent(t.mime)}`, {}, true);
  return { name: `${meta.name}.${t.ext}`, data: Buffer.from(await res.arrayBuffer()) };
}

// ---------- Adding files straight from Drive (Kea 0.108.1) ----------
// The context folder's "From Google Drive…" browses the person's Drive in Kea (My Drive and its folders, Shared with
// me, Recent, or a search) and adds what they tick: Google Docs, Sheets and Slides as live links (read as they are
// now, every time), everything else (PDFs, Word files, pictures…) copied into the folder.
const FOLDER = 'application/vnd.google-apps.folder';
const MAX_DOWNLOAD = 200 * 1024 * 1024;
const kindOfMime = (mime) => (mime === FOLDER ? 'folder' : Object.values(TYPES).find((t) => t.google === mime)?.kind || (String(mime).startsWith('application/vnd.google-apps.') ? 'other-google' : 'file'));
/** The Drive search for one view of the browser (pure; tested). */
function listQuery({ view = 'my', folderId = '', query = '' } = {}) {
  const words = String(query || '').trim().slice(0, 200);
  const id = String(folderId || '').replace(/[^\w-]/g, '');
  if (words) return { q: `(name contains ${q(words)} or fullText contains ${q(words)}) and trashed = false`, orderBy: '' };
  if (id) return { q: `${q(id)} in parents and trashed = false`, orderBy: 'folder,name_natural' };
  if (view === 'shared') return { q: 'sharedWithMe = true and trashed = false', orderBy: 'folder,sharedWithMeTime desc' };
  if (view === 'recent') return { q: `mimeType != ${q(FOLDER)} and trashed = false`, orderBy: 'viewedByMeTime desc' };
  return { q: "'root' in parents and trashed = false", orderBy: 'folder,name_natural' };
}
async function list(opts = {}) {
  const { q: query, orderBy } = listQuery(opts);
  const params = new URLSearchParams({ q: query, pageSize: '100', fields: 'nextPageToken,files(id,name,mimeType,modifiedTime,size)', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' });
  if (orderBy) params.set('orderBy', orderBy);
  if (opts.pageToken) params.set('pageToken', String(opts.pageToken).slice(0, 500));
  const r = await api(`/files?${params}`);
  return { files: (r.files || []).map((f) => ({ id: f.id, name: f.name, kind: kindOfMime(f.mimeType), size: f.size ? Number(f.size) : null, modifiedTime: f.modifiedTime || null })), next: r.nextPageToken || null };
}
/** A name that's safe as a Windows file name. */
const safeName = (s) => String(s || 'Google file').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').slice(0, 150) || 'Google file';
/**
 * Copy Drive files into a context folder (`dir`, which must be one: it has a .kea-project.json). Google Docs, Sheets
 * and Slides come as .docx/.xlsx/.pptx. Returns { names, skipped: [{ name, why }] }.
 */
async function copyInto({ ids, dir }) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir) || !fs.existsSync(path.join(dir, '.kea-project.json'))) throw new Error('That isn’t a context folder.');
  const names = [];
  const skipped = [];
  for (const raw of (Array.isArray(ids) ? ids : []).slice(0, 100)) {
    const id = String(raw).replace(/[^\w-]/g, '');
    const meta = await api(`/files/${id}?fields=id,name,mimeType,size&supportsAllDrives=true`);
    const kind = kindOfMime(meta.mimeType);
    let name;
    let data;
    if (kind === 'folder' || kind === 'other-google') {
      skipped.push({ name: meta.name, why: kind === 'folder' ? 'a folder (open it and tick its files)' : 'a Google file Kea can’t read (only Docs, Sheets and Slides)' });
      continue;
    }
    if (kind === 'file') {
      if (Number(meta.size) > MAX_DOWNLOAD) {
        skipped.push({ name: meta.name, why: 'over 200 MB' });
        continue;
      }
      const res = await api(`/files/${id}?alt=media&supportsAllDrives=true`, {}, true);
      name = meta.name;
      data = Buffer.from(await res.arrayBuffer());
    } else ({ name, data } = await exportOffice(id));
    const clean = safeName(name);
    const ext = path.extname(clean);
    const base = clean.slice(0, clean.length - ext.length);
    let to = clean;
    for (let i = 2; fs.existsSync(path.join(dir, to)); i++) to = `${base} (${i})${ext}`;
    await fs.promises.writeFile(path.join(dir, to), data, { flag: 'wx' });
    names.push(to);
  }
  return { names, skipped };
}

/** Upload new contents; Google converts the .docx/.xlsx/.pptx back into its own format. */
async function saveFile(id, kindExt, data, base = null) {
  const type = Object.values(TYPES).find((t) => t.ext === kindExt);
  if (!type) throw new Error('Unsupported format for Google Drive.');
  // (Kea 0.116: only over the version Kea opened. Changed in Drive since: the person is asked, never replaced quietly.)
  if (base) {
    const meta = await api(`/files/${String(id).replace(/[^\w-]/g, '')}?fields=modifiedTime&supportsAllDrives=true`);
    if (meta.modifiedTime && meta.modifiedTime !== base) throw coded('CHANGED', 'This file was changed in Google Drive after Kea opened it.');
  }
  const boundary = 'kea' + crypto.randomBytes(8).toString('hex');
  const head = Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ mimeType: type.google })}\r\n--${boundary}\r\nContent-Type: ${type.mime}\r\n\r\n`);
  const tail = Buffer.from(`\r\n--${boundary}--`);
  const body = Buffer.concat([head, Buffer.from(data), tail]);
  try {
    return await api(`${UPLOAD}/files/${id}?uploadType=multipart&supportsAllDrives=true&fields=id,modifiedTime`, { method: 'PATCH', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body });
  } catch (err) {
    // Some files reject changing metadata; a plain media upload converts the same way.
    if (err.status !== 400 && err.status !== 403) throw err;
    return api(`${UPLOAD}/files/${id}?uploadType=media&supportsAllDrives=true&fields=id,modifiedTime`, { method: 'PATCH', headers: { 'Content-Type': type.mime }, body: Buffer.from(data) });
  }
}

function register({ log }) {
  const wrap = (fn) => async (...args) => {
    try {
      return await fn(...args);
    } catch (err) {
      log('google', err?.message);
      // Keep a machine-readable code at the front so the renderer can react.
      throw new Error(`${err.code ? `[${err.code}] ` : ''}${err.message || err}`);
    }
  };
  handleApp(ipcMain, 'google:status', async () => {
    // (No client yet: fetch it from the Kea account server first, so Settings doesn't say Google isn't available.)
    if (!oauthClients.clients().google.id) await oauthClients.ensure();
    return status();
  });
  handleApp(ipcMain, 'google:sign-in', wrap(() => signIn()));
  handleApp(ipcMain, 'google:connect-all', wrap(() => connectAll()));
  handleApp(ipcMain, 'google:sign-out', async () => {
    const s = loadSession();
    if (s?.refresh_token) net.fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(s.refresh_token)}`, { method: 'POST' }).catch(() => {});
    saveSession(null);
    // (The person's own client from Kea 0.83 and older was only kept for that connection.)
    if (settings.get('google.clientId', '') || settings.get('google.clientSecret', '')) settings.set({ 'google.clientId': null, 'google.clientSecret': null });
    return true;
  });
  handleApp(ipcMain, 'google:open', wrap((_e, p) => openFile(p)));
  handleApp(ipcMain, 'google:openById', wrap((_e, id) => openById(id)));
  handleApp(ipcMain, 'google:create', wrap((_e, a) => {
    const o = a && typeof a === 'object' ? a : {};
    return createFile({ kind: String(o.kind || ''), name: String(o.name || ''), folderId: String(o.folderId || ''), inBrowser: o.inBrowser === true });
  }));
  handleApp(ipcMain, 'google:linkInfo', wrap((_e, link) => linkInfo(String(link || ''))));
  handleApp(ipcMain, 'google:exportText', wrap((_e, id) => exportText(String(id || '').replace(/[^\w-]/g, ''))));
  handleApp(ipcMain, 'google:save', wrap((_e, id, ext, data, base) => saveFile(id, ext, data, typeof base === 'string' ? base : null)));
  handleApp(ipcMain, 'google:list', wrap((_e, opts) => list(opts && typeof opts === 'object' ? opts : {})));
  handleApp(ipcMain, 'google:copyInto', wrap((_e, a) => copyInto(a || {})));
  // (Kea 0.115: Google's picker for a context folder: what was chosen, sorted into live links and copies.)
  handleApp(ipcMain, 'google:pickForFolder', wrap(async (_e, a) => sortPicked(await pickFiles({ multi: true, title: 'Add from Google Drive' }), a?.canLink !== false)));
  require('./drivePicker.cjs').register(ipcMain);
}

/** Whether Drive can be used here (the built-in client), and who's connected. */
function status() {
  const s = loadSession();
  let configured = true;
  try {
    client();
  } catch {
    configured = false;
  }
  return { configured, signedIn: !!s?.refresh_token, email: s?.email || null, name: s?.name || null, picker: configured && pickerMode() };
}

/** The Google account signed in to Kea, if any (its email). */
const signedInEmail = () => loadSession()?.email || null;

// (createFile: also for main-process code that makes a Google file. api and pickFiles: pipeline triggers read a picked Google Form or Sheet, pipelineTriggers.cjs.)
module.exports = { register, googleError, signedInEmail, authorize, refreshed, exportOffice, exportText, list, status, api, pickFiles, createFile, hasScope, addScopes, _drive: { haveClient, accessToken, hooks, cleanId, cleanTitle, createRequest, createFile, openById, openFile, editUrl, NEW_KINDS, TYPES, hasFullDrive, sortPicked, noAccess, FULL, FILE_ONLY, idFromLink, listQuery, kindOfMime, safeName, API_OFF, client, clientFor, driveAuthorizeUrl, status, keaGoogleEmail, refusedError, REFUSED, NOT_HERE } };
