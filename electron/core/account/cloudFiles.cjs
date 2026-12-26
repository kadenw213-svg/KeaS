// New and edited cloud files beyond Google (Kea 0.160): Microsoft 365 (OneDrive, or a work or school OneDrive) and
// Dropbox. The person's own sign-in from Settings → Connections ("Sign in with a service", core/connect/oauth.cjs) is
// reused: there is no second Microsoft or Dropbox sign-in. Its tokens stay in credentials.cjs, encrypted; this module
// asks for one per request with credentials.fresh(name, host), which only hands it out for that connection's own hosts,
// and every request here is checked against the provider's hosts before that (send()), never follows a redirect with
// the token on it, and is never logged.
//
// What it does, for each provider:
//   - make a new Word document, Excel workbook or PowerPoint presentation: Kea uploads a blank Office file
//     (blankOffice.cjs), never replacing a file of the same name, and opens it in its own editors;
//   - open a file by its id (the same shape google.cjs gives, so the renderer opens either the same way);
//   - save back over the version it opened: Microsoft with If-Match on the eTag, Dropbox with an "update" to the rev.
//     A file changed there since fails with [CHANGED], exactly like a Google file (lib/save.ts asks first);
//   - list folders, to choose where a new file goes.
//
// Microsoft Forms has no public API to make a form, so Kea doesn't offer one (no fake). Google stays in google.cjs.
'use strict';
const { app, ipcMain, net } = require('electron');
const { handleApp } = require('../ipc/ipcGuard.cjs');
const { blankOffice } = require('../../editors/blankOffice.cjs');

const GRAPH = 'https://graph.microsoft.com/v1.0';
const DBX_API = 'https://api.dropboxapi.com/2';
const DBX_CONTENT = 'https://content.dropboxapi.com/2';
const OFFICE = {
  doc: { ext: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', untitled: 'Untitled document' },
  sheet: { ext: 'xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', untitled: 'Untitled workbook' },
  slides: { ext: 'pptx', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', untitled: 'Untitled presentation' }
};
const kindOfExt = (ext) => Object.keys(OFFICE).find((k) => OFFICE[k].ext === String(ext || '').toLowerCase()) || null;

/**
 * The providers: which saved sign-in is theirs (preset, or the hosts it's for), what it must be allowed to do, and the
 * hosts a token may go to. `write`: the scopes that let Kea write files (an empty scope list is the service's default:
 * everything the app was given, so it's tried).
 */
const PROVIDERS = {
  microsoft: {
    label: 'Microsoft 365',
    preset: 'microsoft',
    hosts: ['graph.microsoft.com'],
    write: /(^|\s)files\.readwrite(\.all)?(\s|$)/i,
    noWrite: 'This Microsoft 365 connection can’t change files. Sign in to it again (Settings → Connections) so Kea may save to OneDrive.'
  },
  dropbox: {
    label: 'Dropbox',
    preset: 'dropbox',
    hosts: ['api.dropboxapi.com', 'content.dropboxapi.com'],
    write: /(^|\s)files\.content\.write(\s|$)/i,
    noWrite: 'This Dropbox connection can only read files. In the Dropbox App Console tick files.content.write on Permissions, then sign in to it again (Settings → Connections).'
  }
};

// (Tests swap these: no real network, no real Connections store.)
const hooks = {
  fetch: (url, init) => net.fetch(url, init),
  list: () => require('../connect/credentials.cjs').list(),
  fresh: (name, host) => require('../connect/credentials.cjs').fresh(name, host),
  builtInMicrosoft: () => {
    try {
      return !!require('./oauthClients.cjs').clients().microsoft.id;
    } catch {
      return false;
    }
  },
  /** A development copy only: KEA_FAKE_CLOUD=microsoft,dropbox shows those as connected (screenshots; no requests). */
  fakeConnected: () => (!app.isPackaged && process.env.KEA_FAKE_CLOUD ? String(process.env.KEA_FAKE_CLOUD).split(',').map((s) => s.trim()) : [])
};

const coded = (code, message, extra = {}) => Object.assign(new Error(message), { code, ...extra });

/** The saved sign-ins that belong to a provider: [{ name, canWrite, signInAgain }]. */
function accountsOf(id, list) {
  const p = PROVIDERS[id];
  return (list || [])
    // (Its preset, or a sign-in set up by hand for the same service; either way allowed on every host Kea calls.)
    .filter((c) => c && c.kind === 'oauth' && (c.oauth?.preset === p.preset || p.hosts.some((h) => (c.allowedHosts || []).includes(h))))
    .filter((c) => p.hosts.every((h) => (c.allowedHosts || []).includes(h)))
    .map((c) => ({ name: c.name, canWrite: !String(c.oauth?.scopes || '').trim() || p.write.test(String(c.oauth?.scopes || '')), signInAgain: !!c.oauth?.signInAgain }));
}

/** Each provider's state for the New menus and the dialog. No secrets: names and yes/no only. */
function status() {
  let list = [];
  let problem = '';
  try {
    list = hooks.list() || [];
  } catch (e) {
    problem = String(e?.message || e);
  }
  const fake = hooks.fakeConnected();
  const out = {};
  for (const id of Object.keys(PROVIDERS)) {
    const all = fake.includes(id) ? [{ name: `${PROVIDERS[id].label} (test)`, canWrite: true, signInAgain: false }] : accountsOf(id, list);
    const usable = all.filter((a) => a.canWrite);
    out[id] = {
      connected: usable.length > 0,
      accounts: usable.map((a) => a.name),
      // (A sign-in of this kind that can't write: said plainly instead of offering to make a file that would fail.)
      ...(all.length && !usable.length ? { problem: PROVIDERS[id].noWrite } : {}),
      ...(usable.length && usable.every((a) => a.signInAgain) ? { signInAgain: true } : {}),
      ...(id === 'microsoft' ? { builtIn: hooks.builtInMicrosoft() } : {}),
      ...(problem ? { problem } : {})
    };
  }
  return out;
}

/** The connection to use: the one named (if it's this provider's), else the first that can write. */
function pickAccount(id, wanted) {
  const s = status()[id];
  if (!s?.accounts.length) throw coded('NO_ACCOUNT', s?.problem || `Connect ${PROVIDERS[id].label} first (Settings → Connections).`);
  const w = String(wanted || '').trim().toLowerCase();
  return s.accounts.find((n) => n.toLowerCase() === w) || s.accounts[0];
}

/**
 * The connection to read a linked file with (the chat's link cards, core/vault/linkCards.cjs): any sign-in of this
 * provider, since reading needs no permission to write. '' when there is none.
 */
function readAccount(id) {
  if (!PROVIDERS[id]) return '';
  try {
    return accountsOf(id, hooks.list() || [])[0]?.name || '';
  } catch {
    return '';
  }
}

/**
 * One request to a provider with its connection's token. The address must be https and one of the provider's own hosts
 * (the token never goes anywhere else), and redirects are refused so it can't be carried to another site.
 */
async function send(id, account, url, init = {}) {
  const p = PROVIDERS[id];
  const u = new URL(url);
  if (u.protocol !== 'https:' || !p.hosts.includes(u.hostname.toLowerCase())) throw new Error(`Kea only sends your ${p.label} sign-in to ${p.hosts.join(' and ')}.`);
  let conn;
  try {
    conn = await hooks.fresh(account, u.hostname);
  } catch (e) {
    throw coded('NO_ACCOUNT', String(e?.message || e));
  }
  if (!conn?.value) throw coded('NO_ACCOUNT', `Kea can’t find the ${p.label} connection “${account}”. Check it in Settings → Connections.`);
  return hooks.fetch(u.toString(), { ...init, redirect: 'error', headers: { ...(init.headers || {}), Authorization: `Bearer ${conn.value}` } });
}

/** A failed answer in plain words (never the token, never the raw body beyond the service's own message). */
async function failure(id, res, what) {
  let j = {};
  try {
    j = await res.json();
  } catch {}
  const msg = String(j?.error?.message || j?.error_summary || '').slice(0, 300);
  if (res.status === 401) {
    if (/missing_scope/.test(msg)) return coded('NO_ACCOUNT', PROVIDERS[id].noWrite, { status: 401 });
    return coded('NO_ACCOUNT', `${PROVIDERS[id].label} didn’t accept the sign-in. Sign in again (Settings → Connections).`, { status: 401 });
  }
  if (res.status === 403) return coded('DENIED', `You can’t change this file in ${PROVIDERS[id].label}.`, { status: 403 });
  if (res.status === 404) return coded('GONE', `${what}: it isn’t in ${PROVIDERS[id].label} any more.`, { status: 404 });
  if (res.status === 507 || /insufficient_space/.test(msg)) return coded('FULL', `Your ${id === 'microsoft' ? 'OneDrive' : 'Dropbox'} is full.`, { status: res.status });
  return Object.assign(new Error(`${what}: ${msg || `${PROVIDERS[id].label} answered ${res.status}`}`), { status: res.status });
}

// ---------- Names and ids ----------
/** A file name OneDrive and Dropbox both take: no control or reserved characters, no trailing dot, at most 200. */
function cleanName(s, kind) {
  const base = String(s || '')
    .replace(/[\u0000-\u001f\u007f"*:<>?/\\|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')
    .slice(0, 200)
    .trim();
  const ext = OFFICE[kind].ext;
  const stem = base.replace(new RegExp(`\\.${ext}$`, 'i'), '');
  return `${stem || OFFICE[kind].untitled}.${ext}`;
}
/** A OneDrive item id (personal ones have "!", work ones are letters and digits). */
const msId = (s) => String(s || '').replace(/[^\w!.-]/g, '').slice(0, 300);
/** A Dropbox file id ("id:…"). */
const dbxId = (s) => {
  const v = String(s || '').trim();
  return /^id:[\w-]{4,200}$/.test(v) ? v : '';
};
/** A Dropbox folder path ("/Work/Notes"); '' is the top of the Dropbox. */
const dbxFolder = (s) => {
  const v = String(s || '').trim();
  if (!v || v === '/') return '';
  if (!v.startsWith('/') || /(^|\/)\.\.?(\/|$)/.test(v) || /[\u0000-\u001f]/.test(v)) throw new Error('That isn’t a Dropbox folder.');
  return v.replace(/\/+$/, '').slice(0, 1000);
};
/** Dropbox-API-Arg is a header: JSON with everything outside ASCII escaped. */
const headerJson = (o) => JSON.stringify(o).replace(/[\u007f-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
const stripExt = (name) => String(name || '').replace(/\.(docx|xlsx|pptx)$/i, '');

// ---------- Microsoft 365 (Microsoft Graph, the signed-in person's OneDrive) ----------
const microsoft = {
  /** The upload that makes a new file: PUT …:/<name>:/content, renamed (never replacing) when the name is taken. */
  createRequest({ kind, name, folderId }) {
    const k = OFFICE[kind];
    if (!k) throw new Error('Kea can make a new Word document, Excel workbook or PowerPoint presentation in OneDrive.');
    const file = cleanName(name, kind);
    const parent = msId(folderId);
    const where = parent ? `/me/drive/items/${encodeURIComponent(parent)}:/${encodeURIComponent(file)}:/content` : `/me/drive/root:/${encodeURIComponent(file)}:/content`;
    return { url: `${GRAPH}${where}?@microsoft.graph.conflictBehavior=rename`, init: { method: 'PUT', headers: { 'Content-Type': k.mime }, body: blankOffice(k.ext) } };
  },
  /** The upload that saves over a file: only over the version Kea opened (If-Match), unless replacing. */
  saveRequest({ id, ext, data, base }) {
    const kind = kindOfExt(ext);
    if (!kind) throw new Error('Kea saves Word, Excel and PowerPoint files to OneDrive.');
    const item = msId(id);
    if (!item) throw new Error('That isn’t a OneDrive file.');
    return { url: `${GRAPH}/me/drive/items/${encodeURIComponent(item)}/content`, init: { method: 'PUT', headers: { 'Content-Type': OFFICE[kind].mime, ...(base ? { 'If-Match': base } : {}) }, body: Buffer.from(data) } };
  },
  async create(account, a) {
    const { url, init } = this.createRequest(a);
    const res = await send('microsoft', account, url, init);
    if (!res.ok) throw await failure('microsoft', res, 'Couldn’t make the file');
    const made = await res.json();
    if (!made?.id) throw new Error('OneDrive didn’t make the file. Try again.');
    const k = OFFICE[a.kind];
    return { provider: 'microsoft', account, id: made.id, name: stripExt(made.name), ext: k.ext, kind: a.kind, canEdit: true, rev: made.eTag || '', url: made.webUrl || '', data: new Uint8Array(init.body), created: true };
  },
  async open(account, rawId) {
    const id = msId(rawId);
    if (!id) throw new Error('That isn’t a OneDrive file.');
    const res = await send('microsoft', account, `${GRAPH}/me/drive/items/${encodeURIComponent(id)}`);
    if (!res.ok) throw await failure('microsoft', res, 'Couldn’t open the file');
    const item = await res.json();
    const ext = /\.(docx|xlsx|pptx)$/i.exec(String(item.name || ''))?.[1]?.toLowerCase();
    if (!ext) return { provider: 'microsoft', account, id, name: item.name, url: item.webUrl, browser: true };
    // (The download address is pre-signed and short-lived: it's fetched without the token.)
    const dl = String(item['@microsoft.graph.downloadUrl'] || '');
    if (!/^https:\/\//.test(dl)) throw new Error('OneDrive didn’t give Kea the file. Try again.');
    const got = await hooks.fetch(dl, {});
    if (!got.ok) throw new Error(`OneDrive didn’t give Kea the file (${got.status}).`);
    return { provider: 'microsoft', account, id: item.id, name: stripExt(item.name), ext, kind: kindOfExt(ext), canEdit: true, rev: item.eTag || '', url: item.webUrl || '', data: new Uint8Array(await got.arrayBuffer()) };
  },
  async save(account, a) {
    const { url, init } = this.saveRequest(a);
    const res = await send('microsoft', account, url, init);
    if (res.status === 412) throw coded('CHANGED', 'This file was changed in OneDrive after Kea opened it.');
    if (!res.ok) throw await failure('microsoft', res, 'Couldn’t save');
    const item = await res.json();
    return { id: item.id || a.id, rev: item.eTag || '' };
  },
  async folders(account, folderId) {
    const parent = msId(folderId);
    const url = `${GRAPH}/me/drive/${parent ? `items/${encodeURIComponent(parent)}` : 'root'}/children?$select=id,name,folder&$top=200`;
    const res = await send('microsoft', account, url);
    if (!res.ok) throw await failure('microsoft', res, 'Couldn’t list the folders');
    const j = await res.json();
    return (j.value || []).filter((f) => f.folder).map((f) => ({ id: f.id, name: f.name })).sort((x, y) => x.name.localeCompare(y.name));
  }
};

// ---------- Dropbox ----------
const dropbox = {
  createRequest({ kind, name, folderId }) {
    const k = OFFICE[kind];
    if (!k) throw new Error('Kea can make a new Word document, Excel workbook or PowerPoint presentation in Dropbox.');
    const path = `${dbxFolder(folderId)}/${cleanName(name, kind)}`;
    return { url: `${DBX_CONTENT}/files/upload`, init: { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'Dropbox-API-Arg': headerJson({ path, mode: 'add', autorename: true, mute: false }) }, body: blankOffice(k.ext) } };
  },
  /** Save over the rev Kea opened ("update": a newer one fails with a conflict), or replace it ("overwrite"). */
  saveRequest({ id, ext, data, base }) {
    if (!kindOfExt(ext)) throw new Error('Kea saves Word, Excel and PowerPoint files to Dropbox.');
    const file = dbxId(id);
    if (!file) throw new Error('That isn’t a Dropbox file.');
    const mode = base ? { '.tag': 'update', update: String(base).replace(/[^\w]/g, '') } : 'overwrite';
    return { url: `${DBX_CONTENT}/files/upload`, init: { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'Dropbox-API-Arg': headerJson({ path: file, mode, autorename: false, mute: false }) }, body: Buffer.from(data) } };
  },
  async create(account, a) {
    const { url, init } = this.createRequest(a);
    const res = await send('dropbox', account, url, init);
    if (!res.ok) throw await failure('dropbox', res, 'Couldn’t make the file');
    const made = await res.json();
    if (!made?.id) throw new Error('Dropbox didn’t make the file. Try again.');
    const k = OFFICE[a.kind];
    return { provider: 'dropbox', account, id: made.id, name: stripExt(made.name), ext: k.ext, kind: a.kind, canEdit: true, rev: made.rev || '', url: '', data: new Uint8Array(init.body), created: true };
  },
  async open(account, rawId) {
    const id = dbxId(rawId);
    if (!id) throw new Error('That isn’t a Dropbox file.');
    const res = await send('dropbox', account, `${DBX_CONTENT}/files/download`, { method: 'POST', headers: { 'Dropbox-API-Arg': headerJson({ path: id }) } });
    if (!res.ok) throw await failure('dropbox', res, 'Couldn’t open the file');
    let meta = {};
    try {
      meta = JSON.parse(res.headers.get('dropbox-api-result') || '{}');
    } catch {}
    const ext = /\.(docx|xlsx|pptx)$/i.exec(String(meta.name || ''))?.[1]?.toLowerCase();
    if (!ext) throw new Error('Kea edits Word, Excel and PowerPoint files from Dropbox.');
    return { provider: 'dropbox', account, id: meta.id || id, name: stripExt(meta.name), ext, kind: kindOfExt(ext), canEdit: true, rev: meta.rev || '', url: '', data: new Uint8Array(await res.arrayBuffer()) };
  },
  async save(account, a) {
    const { url, init } = this.saveRequest(a);
    const res = await send('dropbox', account, url, init);
    if (res.status === 409) {
      const j = await res.json().catch(() => ({}));
      if (/conflict/.test(String(j?.error_summary || ''))) throw coded('CHANGED', 'This file was changed in Dropbox after Kea opened it.');
      throw new Error(`Couldn’t save: ${String(j?.error_summary || 'Dropbox refused it').slice(0, 200)}`);
    }
    if (!res.ok) throw await failure('dropbox', res, 'Couldn’t save');
    const meta = await res.json();
    return { id: meta.id || a.id, rev: meta.rev || '' };
  },
  async folders(account, folderId) {
    const res = await send('dropbox', account, `${DBX_API}/files/list_folder`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: dbxFolder(folderId), limit: 500 }) });
    if (!res.ok) throw await failure('dropbox', res, 'Couldn’t list the folders');
    const j = await res.json();
    return (j.entries || []).filter((f) => f['.tag'] === 'folder').map((f) => ({ id: f.path_display, name: f.name })).sort((x, y) => x.name.localeCompare(y.name));
  }
};

const IMPL = { microsoft, dropbox };
const impl = (id) => {
  const p = IMPL[String(id || '')];
  if (!p) throw new Error('Kea makes and saves cloud files in Google Drive, Microsoft 365 and Dropbox.');
  return p;
};

/** Make a new file: { provider, kind, name, folderId?, account? } → the opened shape, ready to be a tab. */
async function create(a = {}) {
  const p = impl(a.provider);
  return p.create(pickAccount(a.provider, a.account), { kind: String(a.kind || ''), name: String(a.name || ''), folderId: String(a.folderId || '') });
}
async function open(a = {}) {
  const p = impl(a.provider);
  return p.open(pickAccount(a.provider, a.account), String(a.id || ''));
}
async function save(a = {}) {
  const p = impl(a.provider);
  if (!(a.data instanceof Uint8Array)) throw new Error('Nothing to save.');
  return p.save(pickAccount(a.provider, a.account), { id: String(a.id || ''), ext: String(a.ext || ''), data: a.data, base: typeof a.base === 'string' && a.base ? a.base : null });
}
async function folders(a = {}) {
  const p = impl(a.provider);
  return p.folders(pickAccount(a.provider, a.account), String(a.folderId || ''));
}

function register({ log }) {
  const wrap = (fn) => async (_e, a) => {
    try {
      return await fn(a && typeof a === 'object' ? a : {});
    } catch (err) {
      // (Plain words only: no token is ever in these messages.)
      log('cloud', err?.message);
      throw new Error(`${err.code ? `[${err.code}] ` : ''}${err.message || err}`);
    }
  };
  handleApp(ipcMain, 'cloud:status', wrap(() => status()));
  handleApp(ipcMain, 'cloud:create', wrap(create));
  handleApp(ipcMain, 'cloud:open', wrap(open));
  handleApp(ipcMain, 'cloud:save', wrap(save));
  handleApp(ipcMain, 'cloud:folders', wrap(folders));
}

module.exports = { register, status, send, readAccount, failure, _test: { hooks, PROVIDERS, OFFICE, accountsOf, status, pickAccount, send, cleanName, msId, dbxId, dbxFolder, headerJson, microsoft, dropbox, create, open, save, folders } };
