// Link cards: what the chat's message box shows for a link or a file that goes with the next message
// (src/core/chat/LinkCards.tsx), and what the AI is given for it when the message is sent.
//
// - A web page: its title, site and icon; on send, the page's main text (public https pages only, fetched without the
//   person's cookies, as an attached page is: vault/index.cjs pageFetch).
// - A document in a service the person connected (Google Drive, Microsoft 365, Dropbox): its real title and type, and
//   its text, read through that connection. Not connected: the card says which service to connect and nothing is read.
// - A file on this PC: its name and type, and its words when Kea can read the type (tools/builtin/docText.cjs).
//
// What a card looks like, by `state`:
//   loading   the link is known, its title is on the way
//   ready     title and type are in; its text goes with the message
//   connect   one plain line and a button: `action` "connect" (the service isn't connected) or "pick" (Google lets
//             Kea open only files the person chose: they choose this one in Google's own window)
//   problem   one plain line saying why Kea can't read it; the link itself still goes with the message
//
// The same reader serves a workspace's listed documents (the vault's attached list): vault_read "attached:<id>" reads
// a listed link through here when no text is kept for it.
//
// create(d) knows nothing of Electron: it is handed a page fetch and one adapter a service, so the tests run it as it
// is. register() at the end puts the real ones in.
'use strict';
const fs = require('fs');
const path = require('path');
const docText = require('../tools/builtin/docText.cjs');

/** How much of one link's text goes with a message unless Settings says otherwise (about 7,500 tokens). */
const TEXT_MAX = 30_000;
const TEXT_LIMITS = [2_000, 200_000];
const PAGE_BYTES = 4_000_000;
const ICON_BYTES = 60_000;
const CACHE_MS = 10 * 60_000;
const SERVICES = { google: 'Google Drive', microsoft: 'Microsoft 365', dropbox: 'Dropbox' };

const squeeze = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const clip = (s, n) => (String(s).length > n ? `${String(s).slice(0, n - 1).trimEnd()}…` : String(s));
const said = (e) => String((e && e.message) || e || '').replace(/^Error: /, '').replace(/^\[[A-Z_]+\] /, '');

const GOOGLE_KIND = { document: 'Google Doc', spreadsheets: 'Google Sheet', presentation: 'Google Slides', forms: 'Google Form', drawings: 'Google Drawing' };
const OFFICE_MARK = { w: 'Word document', x: 'Excel workbook', p: 'PowerPoint presentation', o: 'OneNote notebook', b: 'PDF', t: 'Text file', f: 'Folder' };
const FILE_TYPES = {
  docx: 'Word document', doc: 'Word document', odt: 'Document', rtf: 'Document', xlsx: 'Excel workbook', xls: 'Excel workbook', ods: 'Spreadsheet', csv: 'Spreadsheet', tsv: 'Spreadsheet',
  pptx: 'PowerPoint presentation', odp: 'Presentation', pdf: 'PDF', txt: 'Text file', md: 'Markdown file', json: 'JSON file', html: 'Web page', htm: 'Web page',
  png: 'Picture', jpg: 'Picture', jpeg: 'Picture', gif: 'Picture', webp: 'Picture', svg: 'Picture', bmp: 'Picture', mp4: 'Video', mov: 'Video', mp3: 'Audio', wav: 'Audio',
  gdoc: 'Google Doc', gsheet: 'Google Sheet', gslides: 'Google Slides', keapipe: 'Pipeline', keaflow: 'Pipeline', keavideo: 'Video project', zip: 'Zip file'
};
const extOf = (name) => (/\.([a-z0-9]{1,10})$/i.exec(String(name || '')) || [])[1]?.toLowerCase() || '';
/** What kind of file a name is, in words ("Word document"; "DOCX file" for one Kea has no word for). */
const typeOfName = (name) => FILE_TYPES[extOf(name)] || (extOf(name) ? `${extOf(name).toUpperCase()} file` : 'File');

/**
 * What a link is, from its address alone (no network).
 * → null (not a link Kea makes a card for) | { url, site, kind: 'web' }
 *   | { url, site, kind: 'cloud', provider, type, id?, folder? }
 */
function classify(raw) {
  let u;
  try {
    u = new URL(String(raw || '').trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if (!host.includes('.')) return null;
  const url = u.href;
  const p = u.pathname;
  if (host === 'docs.google.com') {
    // (A published copy, /d/e/…, is an ordinary web page: anyone can read it without Drive.)
    const m = /^\/(document|spreadsheets|presentation|forms|drawings)\/(?:u\/\d+\/)?d\/([\w-]{20,})/.exec(p);
    if (m && m[2] !== 'e') return { url, site: host, kind: 'cloud', provider: 'google', id: m[2], type: GOOGLE_KIND[m[1]] };
  }
  if (host === 'drive.google.com') {
    const folder = /^\/drive\/(?:u\/\d+\/)?folders\/([\w-]{10,})/.exec(p);
    if (folder) return { url, site: host, kind: 'cloud', provider: 'google', id: folder[1], type: 'Google Drive folder', folder: true };
    const id = (/^\/file\/(?:u\/\d+\/)?d\/([\w-]{20,})/.exec(p) || [])[1] || (/^\/(open|uc)$/.test(p) ? u.searchParams.get('id') : '');
    if (id && /^[\w-]{20,}$/.test(id)) return { url, site: host, kind: 'cloud', provider: 'google', id, type: 'Google Drive file' };
  }
  if (host === '1drv.ms' || host === 'onedrive.live.com' || host === 'd.docs.live.net' || /\.sharepoint\.com$/.test(host)) {
    // (A sharing link says what it is: /:w:/ Word, /:x:/ Excel, /:p:/ PowerPoint, /:f:/ a folder.)
    const mark = (/\/:([a-z]):\//.exec(p) || /^\/([a-z])\//.exec(host === '1drv.ms' ? p : '') || [])[1];
    const named = extOf(decodeURIComponent(p.split('/').pop() || ''));
    const type = (named && FILE_TYPES[named]) || OFFICE_MARK[mark] || 'OneDrive file';
    return { url, site: host, kind: 'cloud', provider: 'microsoft', type, ...(mark === 'f' ? { folder: true } : {}) };
  }
  if (host === 'dropbox.com' && /^\/(s|scl|sh|l)\//.test(p)) {
    const folder = /^\/(sh|scl\/fo)\//.test(p);
    const name = decodeURIComponent(p.split('/').filter(Boolean).pop() || '');
    return { url, site: host, kind: 'cloud', provider: 'dropbox', type: folder ? 'Dropbox folder' : FILE_TYPES[extOf(name)] || 'Dropbox file', ...(folder ? { folder: true } : {}) };
  }
  return { url, site: host, kind: 'web' };
}

/** What a card says before anything was fetched: the address without its clutter. */
const plainTitle = (url) => {
  try {
    const u = new URL(url);
    const tail = decodeURIComponent(u.pathname.replace(/\/+$/, '').split('/').pop() || '');
    return clip(tail && !/^[\w-]{20,}$/.test(tail) && !/^(edit|view|preview)$/.test(tail) ? `${u.hostname.replace(/^www\./, '')} › ${tail}` : u.hostname.replace(/^www\./, ''), 120);
  } catch {
    return clip(url, 120);
  }
};

/** The words of a page's HTML: its title and its main content (connect/mainContent.cjs), never its menus and footers. */
function pageOf(html, url) {
  const H = require('../connect/html.cjs');
  const { mainContent } = require('../connect/mainContent.cjs');
  const root = H.parse(String(html));
  const meta = H.metadata(root, url).meta;
  const title = squeeze(meta['og:title'] || meta.title || meta['twitter:title'] || '');
  let text = '';
  try {
    text = mainContent(root, url, { links: false }).text;
  } catch {
    text = H.pageText(root).text;
  }
  let icon = '';
  for (const l of H.selectAll(root, 'link[href]')) {
    if (!/(^|\s)(icon|shortcut icon|apple-touch-icon)(\s|$)/i.test(String(l.attrs.rel || ''))) continue;
    icon = H.absolute(l.attrs.href, url) || '';
    if (/(^|\s)icon(\s|$)/i.test(String(l.attrs.rel))) break;
  }
  return { title: clip(title, 200), text: String(text || '').trim(), icon };
}

/**
 * d.fetch(url, init) → Response   a public page (none: pages can't be read here)
 * d.providers                     { google, microsoft, dropbox }: each
 *     { connected() → boolean, canConnect?() → boolean,
 *       info(link) → { title, type? }           link: what classify() gave
 *       read(link) → { title, type?, text }
 *       grant?(link) → boolean }                 the person chooses the file in the service's own window
 *   info and read throw in plain words; an error with `pick: true` means "the person has to choose this file first".
 * d.max() → number                how much of one link's text goes with a message
 * d.now() → number
 */
function create(d = {}) {
  const now = d.now || (() => Date.now());
  const providers = d.providers || {};
  const cache = new Map(); // url -> { at, title, type, text, icon }
  const keep = (url, v) => {
    cache.delete(url);
    cache.set(url, { at: now(), ...v });
    if (cache.size > 60) cache.delete(cache.keys().next().value);
    return v;
  };
  const kept = (url) => {
    const c = cache.get(url);
    return c && now() - c.at < CACHE_MS ? c : null;
  };
  const maxOf = (given) => {
    const n = Number(given) || Number(d.max?.()) || TEXT_MAX;
    return Math.min(TEXT_LIMITS[1], Math.max(TEXT_LIMITS[0], Math.round(n)));
  };
  const base = (c) => ({ url: c.url, kind: c.kind, site: c.site, title: plainTitle(c.url), type: c.kind === 'cloud' ? c.type : 'Web page', ...(c.kind === 'cloud' ? { provider: c.provider, service: SERVICES[c.provider] } : {}) });
  const adapterOf = (c) => (c.kind === 'cloud' ? providers[c.provider] || null : null);

  /** A cloud link whose service isn't connected (or can't be, in this copy): the card's one line. */
  async function needs(c, a) {
    let on = false;
    try {
      on = !!(await a.connected());
    } catch {}
    if (on) return null;
    const can = a.canConnect ? !!(await a.canConnect()) : true;
    return can ? { state: 'connect', action: 'connect', note: `Connect ${SERVICES[c.provider]} to let Kea read this` } : { state: 'problem', note: `This copy of Kea can’t connect ${SERVICES[c.provider]}, so it can’t read this.` };
  }

  /** The card at once, from the address alone: what it is, and whether its service is connected. No network. */
  async function look(raw) {
    const c = classify(raw);
    if (!c) throw new Error('That isn’t a link.');
    const a = adapterOf(c);
    // (A service Kea has no reader for is read as the page it is.)
    if (c.kind === 'cloud' && !a) return { ...base({ ...c, kind: 'web' }), state: 'loading' };
    if (!a) return { ...base(c), state: 'loading' };
    if (c.folder) return { ...base(c), state: 'problem', note: 'Kea reads files, not folders. Paste a link to the file itself.' };
    return { ...base(c), ...((await needs(c, a)) || { state: 'loading' }) };
  }

  async function iconOf(page, url) {
    if (!d.fetch) return '';
    const tryOne = async (u) => {
      const res = await d.fetch(u, { redirect: 'follow', signal: AbortSignal.timeout(5000) });
      const type = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!res.ok || !/^image\//.test(type)) return '';
      const buf = Buffer.from(await res.arrayBuffer());
      return buf.length && buf.length <= ICON_BYTES ? `data:${type};base64,${buf.toString('base64')}` : '';
    };
    for (const u of [page.icon, new URL('/favicon.ico', url).href]) {
      if (!u || !/^https:/i.test(u)) continue;
      try {
        const got = await tryOne(u);
        if (got) return got;
      } catch {}
    }
    return '';
  }

  /** Fetch a page once: its title, words and icon (kept a few minutes, so sending the message doesn't fetch again). */
  async function page(c) {
    const have = kept(c.url);
    if (have) return have;
    if (!d.fetch) throw new Error('Kea can’t read web pages here.');
    if (!/^https:/i.test(c.url)) throw new Error('Kea reads pages whose address starts with https://.');
    let res;
    try {
      res = await d.fetch(c.url, { redirect: 'follow', signal: AbortSignal.timeout(15_000), headers: { Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5' } });
    } catch (e) {
      throw new Error(/Not a public page/i.test(said(e)) ? 'Kea reads public pages only, and this address isn’t one.' : 'Kea couldn’t reach this page.');
    }
    if (res.status === 401 || res.status === 403) throw new Error('This page needs a sign-in, so Kea couldn’t read it.');
    if (res.status === 404 || res.status === 410) throw new Error('There is no page at this address.');
    if (!res.ok) throw new Error(`The site answered ${res.status}, so Kea couldn’t read this page.`);
    const type = String(res.headers.get('content-type') || '').toLowerCase();
    if (/application\/pdf/.test(type)) throw Object.assign(new Error('This link is a PDF. Download it and drop the file here so Kea can read it.'), { type: 'PDF' });
    if (type && !/html|xml|text\/|json/.test(type)) throw Object.assign(new Error('This link is a file, not a page, so Kea couldn’t read it.'), { type: 'File' });
    const raw = (await res.text()).slice(0, PAGE_BYTES);
    const isHtml = /html/.test(type) || /^\s*<(!doctype|html)/i.test(raw);
    const p = isHtml ? pageOf(raw, res.url || c.url) : { title: '', text: raw.trim(), icon: '' };
    const icon = await iconOf(p, res.url || c.url);
    return keep(c.url, { title: p.title || plainTitle(c.url), type: isHtml ? 'Web page' : 'Text', text: p.text, icon });
  }

  /** A failed read as a card: a file the person has to choose first, or one plain line. */
  const failed = (c, e) => (e && e.pick ? { ...base(c), state: 'connect', action: 'pick', note: `Choose this file in ${c.provider === 'google' ? 'Google’s' : 'the service’s'} window to let Kea read it` } : { ...base(c), ...(e && e.type ? { type: e.type } : {}), state: 'problem', note: clip(said(e) || 'Kea couldn’t read this.', 200) });

  /** The card filled in: the real title and type (and a page's icon). Never throws: what went wrong is on the card. */
  async function info(raw) {
    const first = await look(raw);
    if (first.state !== 'loading') return first;
    const c = classify(raw);
    const a = adapterOf(c);
    try {
      if (!a) {
        const p = await page({ ...c, kind: 'web' });
        return { ...first, state: 'ready', title: p.title, type: p.type, ...(p.icon ? { icon: p.icon } : {}) };
      }
      const have = kept(c.url);
      const m = have || (await a.info(c));
      return { ...first, state: 'ready', title: clip(squeeze(m.title) || first.title, 200), type: m.type || first.type };
    } catch (e) {
      return failed(first.kind === 'web' ? { ...c, kind: 'web' } : c, e);
    }
  }

  /**
   * What the AI is given for a link: → { ok: true, title, type, site, text, cut } (cut: the text was longer than the
   * limit) | { ok: false, why } (one plain line: not connected, no access, not a page).
   */
  async function read(raw, o = {}) {
    const c = classify(raw);
    if (!c) return { ok: false, why: 'That isn’t a link.' };
    const a = adapterOf(c);
    const max = maxOf(o.max);
    try {
      let got;
      if (!a) got = await page({ ...c, kind: 'web' });
      else {
        if (c.folder) return { ok: false, why: 'Kea reads files, not folders.' };
        const need = await needs(c, a);
        if (need) return { ok: false, why: need.state === 'connect' ? `${SERVICES[c.provider]} isn’t connected, so Kea couldn’t read it.` : need.note };
        got = kept(c.url)?.text !== undefined ? kept(c.url) : keep(c.url, await a.read(c));
      }
      const text = String(got.text || '').replace(/\r\n/g, '\n').trim();
      if (!text) return { ok: false, why: 'Kea found no text in it.' };
      return { ok: true, title: squeeze(got.title) || plainTitle(c.url), type: got.type || (a ? c.type : 'Web page'), site: a ? SERVICES[c.provider] : c.site, text: text.length > max ? `${text.slice(0, max).trimEnd()}\n[The rest is left out: it is ${text.length.toLocaleString('en-US')} characters long.]` : text, cut: text.length > max };
    } catch (e) {
      return { ok: false, why: e && e.pick ? 'The person hasn’t let Kea open this file yet.' : clip(said(e) || 'Kea couldn’t read it.', 200) };
    }
  }

  /** The person chooses the file in the service's own window, so Kea may open it (Google, when it sees only chosen files). */
  async function grant(raw) {
    const c = classify(raw);
    const a = c && adapterOf(c);
    if (!a || !a.grant) return false;
    cache.delete(c.url);
    return !!(await a.grant(c));
  }

  // ---------- Files on this PC ----------
  /** A Google Drive for desktop shortcut (.gdoc, .gsheet, .gslides) that names its document: that document's link. */
  function shortcutLink(file) {
    const kind = { gdoc: 'document', gsheet: 'spreadsheets', gslides: 'presentation' }[extOf(file)];
    if (!kind) return '';
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      const id = j.doc_id || (/[?&]id=([\w-]+)|\/d\/([\w-]+)/.exec(String(j.url || '')) || []).slice(1).find(Boolean);
      return id && /^[\w-]{20,}$/.test(id) ? `https://docs.google.com/${kind}/d/${id}/edit` : '';
    } catch {
      return '';
    }
  }

  /** A file card: → { path, title, type, state, note?, link? } (link: a Drive shortcut's document, read as that link). */
  function file(raw) {
    const p = path.resolve(String(raw || '').trim().replace(/^"(.*)"$/, '$1'));
    const title = path.basename(p);
    let st = null;
    try {
      st = fs.statSync(p);
    } catch {}
    if (!st) return { path: p, title, type: typeOfName(title), state: 'problem', note: 'Kea can’t find this file.' };
    if (st.isDirectory()) return { path: p, title, type: 'Folder', state: 'ready' };
    const link = shortcutLink(p);
    if (link) return { path: p, title: title.replace(/\.(gdoc|gsheet|gslides)$/i, ''), type: typeOfName(title), state: 'ready', link };
    return { path: p, title, type: typeOfName(title), state: 'ready' };
  }

  /** What the AI is given for a file card: its words when Kea can read the type, else where it is. */
  function fileText(raw, o = {}) {
    const f = file(raw);
    if (f.state !== 'ready') return { ok: false, why: f.note || 'Kea can’t find this file.', path: f.path, title: f.title };
    const ext = extOf(f.path);
    if (f.type === 'Folder' || !docText.readable(ext)) return { ok: true, path: f.path, title: f.title, type: f.type, text: '', cut: false };
    const max = maxOf(o.max);
    let text = '';
    try {
      text = docText.textOf(f.path, ext).replace(/\r\n/g, '\n').trim();
    } catch {}
    return { ok: true, path: f.path, title: f.title, type: f.type, text: text.length > max ? `${text.slice(0, max).trimEnd()}\n[The rest is left out: it is ${text.length.toLocaleString('en-US')} characters long.]` : text, cut: text.length > max };
  }

  return { look, info, read, grant, file, fileText, _cache: cache };
}

// ---------- The services, on this PC ----------
/** Google Drive, through the Drive connection Kea already has (connect/google.cjs): Docs, Sheets and Slides as text, other files by their type. */
function googleAdapter(G = require('../connect/google.cjs')) {
  const NATIVE = { 'application/vnd.google-apps.document': ['Google Doc', 'text/plain'], 'application/vnd.google-apps.spreadsheet': ['Google Sheet', 'text/csv'], 'application/vnd.google-apps.presentation': ['Google Slides', 'text/plain'] };
  const OTHER = { 'application/vnd.google-apps.form': 'Google Form', 'application/vnd.google-apps.folder': 'Google Drive folder', 'application/vnd.google-apps.drawing': 'Google Drawing' };
  const typeOf = (meta) => (NATIVE[meta.mimeType] || [])[0] || OTHER[meta.mimeType] || typeOfName(meta.name);
  const st = () => G.status();
  /** Google says Kea can't reach the file: with the picker, the person can choose it; without, it isn't theirs to open. */
  const reach = (e) => {
    if (!G._drive.noAccess(e)) return e;
    return st().picker ? Object.assign(new Error('Kea can open this file once you choose it in Google’s window.'), { pick: true }) : new Error('The Google account Kea is connected to can’t open this file.');
  };
  const meta = async (id) => {
    try {
      return await G.api(`/files/${id}?fields=id,name,mimeType,size&supportsAllDrives=true`);
    } catch (e) {
      throw reach(e);
    }
  };
  return {
    connected: () => {
      const s = st();
      return !!(s.configured && s.signedIn);
    },
    canConnect: () => !!st().configured,
    async info(link) {
      const m = await meta(link.id);
      return { title: m.name, type: typeOf(m) };
    },
    async read(link) {
      const m = await meta(link.id);
      const type = typeOf(m);
      const native = NATIVE[m.mimeType];
      if (native) {
        const res = await G.api(`/files/${link.id}/export?mimeType=${encodeURIComponent(native[1])}`, {}, true);
        return { title: m.name, type, text: await res.text() };
      }
      if (OTHER[m.mimeType]) throw new Error(`Kea can’t read a ${type} from its link.`);
      const ext = extOf(m.name);
      if (!docText.readable(ext)) throw new Error(`Kea can’t read a ${type} from a link yet. Open it in Kea, or drop the file here.`);
      if (Number(m.size) > docText.MAX_BYTES) throw new Error('This file is too big for Kea to read from a link.');
      const res = await G.api(`/files/${link.id}?alt=media&supportsAllDrives=true`, {}, true);
      return { title: m.name, type, text: docText.textOfBuffer(Buffer.from(await res.arrayBuffer()), ext) };
    },
    async grant(link) {
      const picked = await G.pickFiles({ fileIds: [link.id], title: 'Let Kea read this file' });
      return picked.some((f) => f.id === link.id);
    }
  };
}

/** The words of a downloaded file, by its name; a type Kea can't read says so. */
function wordsOf(name, buf) {
  const ext = extOf(name);
  if (!docText.readable(ext)) throw new Error(`Kea can’t read a ${typeOfName(name)} from a link yet. Open it in Kea, or drop the file here.`);
  if (buf.length > docText.MAX_BYTES) throw new Error('This file is too big for Kea to read from a link.');
  return docText.textOfBuffer(buf, ext);
}

/** A OneDrive or SharePoint sharing link, through the person's Microsoft 365 connection (account/cloudFiles.cjs). */
function microsoftAdapter(C = require('../account/cloudFiles.cjs')) {
  const GRAPH = 'https://graph.microsoft.com/v1.0';
  /** Graph's id for a sharing link: "u!" and the address in URL-safe base64. */
  const shareId = (url) => `u!${Buffer.from(url, 'utf8').toString('base64').replace(/=+$/, '').replace(/\//g, '_').replace(/\+/g, '-')}`;
  const item = async (link) => {
    const account = C.readAccount('microsoft');
    const res = await C.send('microsoft', account, `${GRAPH}/shares/${shareId(link.url)}/driveItem`);
    if (res.status === 403 || res.status === 404) throw new Error('The Microsoft account Kea is connected to can’t open this file.');
    if (!res.ok) throw await C.failure('microsoft', res, 'Kea couldn’t open the file');
    return res.json();
  };
  return {
    connected: () => !!C.readAccount('microsoft'),
    async info(link) {
      const it = await item(link);
      return { title: it.name, type: it.folder ? 'Folder' : typeOfName(it.name) };
    },
    async read(link) {
      const it = await item(link);
      if (it.folder) throw new Error('Kea reads files, not folders.');
      // (The download address is pre-signed and short-lived: it's fetched without the token.)
      const dl = String(it['@microsoft.graph.downloadUrl'] || '');
      if (!/^https:\/\//.test(dl)) throw new Error('OneDrive didn’t give Kea the file. Try again.');
      const got = await C._test.hooks.fetch(dl, {});
      if (!got.ok) throw new Error(`OneDrive didn’t give Kea the file (${got.status}).`);
      return { title: it.name, type: typeOfName(it.name), text: wordsOf(it.name, Buffer.from(await got.arrayBuffer())) };
    }
  };
}

/** A Dropbox shared link, through the person's Dropbox connection. */
function dropboxAdapter(C = require('../account/cloudFiles.cjs')) {
  const headerJson = C._test.headerJson;
  const meta = async (link) => {
    const res = await C.send('dropbox', C.readAccount('dropbox'), 'https://api.dropboxapi.com/2/sharing/get_shared_link_metadata', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: link.url }) });
    if (res.status === 409) throw new Error('The Dropbox account Kea is connected to can’t open this link.');
    if (!res.ok) throw await C.failure('dropbox', res, 'Kea couldn’t open the file');
    return res.json();
  };
  return {
    connected: () => !!C.readAccount('dropbox'),
    async info(link) {
      const m = await meta(link);
      return { title: m.name, type: m['.tag'] === 'folder' ? 'Folder' : typeOfName(m.name) };
    },
    async read(link) {
      const m = await meta(link);
      if (m['.tag'] === 'folder') throw new Error('Kea reads files, not folders.');
      const res = await C.send('dropbox', C.readAccount('dropbox'), 'https://content.dropboxapi.com/2/sharing/get_shared_link_file', { method: 'POST', headers: { 'Dropbox-API-Arg': headerJson({ url: link.url }) } });
      if (!res.ok) throw await C.failure('dropbox', res, 'Kea couldn’t open the file');
      return { title: m.name, type: typeOfName(m.name), text: wordsOf(m.name, Buffer.from(await res.arrayBuffer())) };
    }
  };
}

/**
 * Stand-ins for a development copy's screenshots and walk (KEA_LINKS_STANDIN=<file>; never in an installed Kea):
 *   { "connected": ["google"], "docs": { "<link>": { "title", "type", "text" } }, "pages": { "<link>": { "title", "text" } } }
 * Nothing is fetched and no service is asked.
 */
function standinDeps(j = {}) {
  const on = new Set(Array.isArray(j.connected) ? j.connected : []);
  const docs = j.docs || {};
  const pages = j.pages || {};
  const adapter = (id) => ({
    connected: () => on.has(id),
    async info(link) {
      const doc = docs[link.url];
      if (!doc) throw new Error(`The ${SERVICES[id]} account Kea is connected to can’t open this file.`);
      return { title: doc.title, type: doc.type };
    },
    async read(link) {
      const doc = docs[link.url];
      if (!doc) throw new Error(`The ${SERVICES[id]} account Kea is connected to can’t open this file.`);
      return { title: doc.title, type: doc.type, text: doc.text || '' };
    }
  });
  return {
    providers: { google: adapter('google'), microsoft: adapter('microsoft'), dropbox: adapter('dropbox') },
    async fetch(url) {
      const p = pages[url];
      if (!p) return new Response('', { status: 404 });
      return new Response(`<!doctype html><html><head><title>${String(p.title || '').replace(/</g, '&lt;')}</title></head><body><main>${String(p.text || '').split(/\n+/).map((l) => `<p>${l.replace(/</g, '&lt;')}</p>`).join('')}</main></body></html>`, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
    }
  };
}

// ---------- Electron side ----------
let here = null;
/** The reader on this PC: the real services and pages, or a development copy's stand-ins. */
function get() {
  if (here) return here;
  const { app } = require('electron');
  const settings = require('../settings.cjs');
  const max = () => Number(settings.get('chat.linkTextMax', TEXT_MAX)) || TEXT_MAX;
  const standin = !app.isPackaged && process.env.KEA_LINKS_STANDIN;
  if (standin) {
    let j = {};
    try {
      j = JSON.parse(fs.readFileSync(standin, 'utf8'));
    } catch {}
    here = create({ ...standinDeps(j), max });
    return here;
  }
  const pageFetch = async (url, init = {}) => {
    const { publicHttps } = require('../logins/hopFetch.cjs');
    if (!publicHttps(url)) throw new Error('Not a public page.');
    const res = await require('electron').net.fetch(url, { ...init, credentials: 'omit' });
    if (!publicHttps(res.url || url)) throw new Error('Not a public page.');
    return res;
  };
  here = create({ fetch: pageFetch, providers: { google: googleAdapter(), microsoft: microsoftAdapter(), dropbox: dropboxAdapter() }, max });
  return here;
}

/** A link's text was handed to a chat: text from outside, so the step it goes into is one that has read the web (tools/outsideText.cjs). */
function sawOutside(chat) {
  if (!chat) return;
  try {
    require('../tools/index.cjs').gate.sawOutside(String(chat), { id: 'read_link', outside: 'web' }, {});
  } catch {}
}

/** A listed link (the vault's attached list) read now, for vault_read "attached:<id>": → { title, text } or null. */
async function readListed(item, chat) {
  const url = item && item.ref && typeof item.ref.url === 'string' ? item.ref.url : '';
  if (!url || !classify(url)) return null;
  const r = await get().read(url);
  if (!r.ok) return { title: item.title, text: '', why: r.why };
  sawOutside(chat);
  return { title: r.title, text: r.text };
}

function register(ipcMain) {
  const { handleApp } = require('../ipc/ipcGuard.cjs');
  handleApp(ipcMain, 'links:op', async (_e, name, a) => {
    const args = a && typeof a === 'object' ? a : {};
    try {
      const L = get();
      switch (String(name || '')) {
        case 'look':
          return { ok: true, value: await L.look(String(args.url || '')) };
        case 'info':
          return { ok: true, value: await L.info(String(args.url || '')) };
        case 'read': {
          const r = await L.read(String(args.url || ''), { max: args.max });
          if (r.ok) sawOutside(args.chat);
          return { ok: true, value: r };
        }
        case 'grant':
          return { ok: true, value: await L.grant(String(args.url || '')) };
        case 'file':
          return { ok: true, value: L.file(String(args.path || '')) };
        case 'fileText':
          return { ok: true, value: L.fileText(String(args.path || ''), { max: args.max }) };
        default:
          throw new Error(`Unknown link operation “${name}”.`);
      }
    } catch (e) {
      return { ok: false, error: said(e) };
    }
  });
}

module.exports = { create, classify, register, get, readListed, standinDeps, googleAdapter, microsoftAdapter, dropboxAdapter, typeOfName, plainTitle, TEXT_MAX, SERVICES, _test: { pageOf } };
