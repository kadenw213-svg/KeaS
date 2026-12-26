// Business work in the main process (Kea biz2), for the Google tools (builtin/google.cjs) and the trigger service:
//   - Google Sheets: read rows, add rows, update a row, on a sheet the person picked in Google's picker (drive.file,
//     the same connection and access as the "Google Sheet new row" trigger). Values go in as RAW (never run as
//     formulas); "Read values like typing them" uses USER_ENTERED but still never sends text starting with = as one.
//   - Google Drive: upload a file into a "Kea" folder Kea made (drive.file), optionally as a Google Doc/Sheet/Slides.
//   - The Kea calendar: its items for a date range (the Calendar screen's own items, calendarShare.calendarItems).
//   - Named places: Kea cloud and shared work folders by name ("kea-cloud:Reports", "shared:<org>/<folder>:Sub"), so a
//     pipeline opened on another PC still finds them.
// The Google parts are pure over `fetchJson(url, init)` (Kea's Google connection, or a stand-in in tests), and test
// with no network: packs/pipelines/test/biz.test.mjs.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SHEETS = 'https://sheets.googleapis.com';
const DRIVE = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const API_OFF = /has not been used in project|it is disabled|SERVICE_DISABLED|accessNotConfigured|API_OFF/i;

// ---------- Plain words for Google's errors ----------
/** A Google error for a step, in words the person can act on. */
function googleStepError(err, what = 'sheet') {
  // (The status stays on the error: the Google tools ask the person to choose a file Kea can't reach yet.)
  const e = stepError(err, what);
  if (err?.status) e.status = err.status;
  e.cause = err;
  return e;
}
function stepError(err, what) {
  const msg = String(err?.message || err || '');
  const service = what === 'drive' ? 'Google Drive' : 'Google Sheets';
  if (API_OFF.test(msg) || err?.code === 'API_OFF') return new Error(`${service} isn’t switched on for Kea yet, so this step can’t run. (For Kea’s owner: turn on the ${service} API in Kea’s Google Cloud project.)`);
  if (err?.code === 'NO_ACCOUNT' || err?.status === 401) return new Error('Connect Google again (Settings → Google account), then run this again.');
  if (err?.code === 'SCOPE' || /insufficient|permission/i.test(msg)) return new Error(`Kea doesn’t have permission for ${service} yet. Connect Google again (Settings → Google account) and tick every box Google shows.`);
  if (err?.status === 403 || err?.status === 404) return new Error(what === 'drive' ? 'Google Drive refused the upload (the folder may have been deleted, or Kea lost access).' : 'Kea can’t reach this sheet any more (it was deleted, or you no longer have access). Choose it again in the step’s settings.');
  if (err?.status === 429 || /rate limit|quota/i.test(msg)) return new Error(`${service} asked Kea to slow down. Try again in a few minutes.`);
  return new Error(msg || `${service} didn’t answer.`);
}

// ---------- Sheets ----------
const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const colName = (i) => {
  let s = '';
  for (i += 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return s;
};
const blank = (v) => v === null || v === undefined || (typeof v === 'string' && !v.trim());
const cellValue = (v) => (v === undefined || v === null ? '' : typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string' ? v : JSON.stringify(v));
/** A value to send: RAW keeps text as text; USER_ENTERED (interpret) never gets a formula from text. */
const outValue = (v, interpret) => {
  const x = cellValue(v);
  return interpret && typeof x === 'string' && /^[=+@]/.test(x) ? `'${x}` : x;
};
const quoteTab = (t) => `'${String(t).replace(/'/g, "''")}'`;
const sheetId = (id) => {
  const s = String(id || '').trim();
  if (!/^[\w-]{10,200}$/.test(s)) throw new Error('Choose the Google Sheet in this step’s settings.');
  return s;
};

async function tabOf(fetchJson, id, tab) {
  const t = String(tab || '').trim();
  const meta = await fetchJson(`${SHEETS}/v4/spreadsheets/${encodeURIComponent(id)}?fields=properties.title,sheets.properties.title`);
  const tabs = (meta?.sheets || []).map((x) => x.properties?.title).filter(Boolean);
  if (t && !tabs.some((x) => x.toLowerCase() === t.toLowerCase())) throw new Error(`The sheet has no tab called “${t}”. Its tabs: ${tabs.join(', ')}.`);
  return { tab: t ? tabs.find((x) => x.toLowerCase() === t.toLowerCase()) : tabs[0] || 'Sheet1', title: meta?.properties?.title || '' };
}
async function valuesOf(fetchJson, id, tab) {
  const v = await fetchJson(`${SHEETS}/v4/spreadsheets/${encodeURIComponent(id)}/values/${encodeURIComponent(`${quoteTab(tab)}!A1:ZZ`)}?majorDimension=ROWS&valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING`);
  return v?.values || [];
}
/** Header and rows from Google's values (leading empty rows skipped). */
function tableOf(values, header = true) {
  let start = 0;
  while (start < values.length && (values[start] || []).every(blank)) start++;
  if (start >= values.length) return { header: [], rows: [], headerRow: -1 };
  const head = header ? (values[start] || []).map((h, i) => String(h ?? '').trim() || `Column ${colName(i)}`) : [];
  const rows = values.slice(header ? start + 1 : start);
  const width = Math.max(head.length, ...rows.map((r) => r.length));
  for (let i = head.length; i < width; i++) head.push(`Column ${colName(i)}`);
  return { header: head, rows, headerRow: header ? start : start - 1 };
}
const rowJson = (t, i) => {
  const json = {};
  t.header.forEach((h, c) => (json[h] = t.rows[i]?.[c] ?? null));
  json.row = t.headerRow + 2 + i;
  return json;
};
const matches = (cell, op, want) => {
  if (op === 'empty') return blank(cell);
  if (op === 'notEmpty') return !blank(cell);
  const a = norm(cell);
  const b = norm(want);
  if (op === 'contains') return !!b && a.includes(b);
  if (op === 'startsWith') return !!b && a.startsWith(b);
  return a === b || (a !== '' && b !== '' && Number.isFinite(Number(a)) && Number(a) === Number(b));
};

/** Read rows (optionally only those whose `match.column` matches). Returns { title, tab, header, rows: [json] }. */
async function sheetRead(fetchJson, a) {
  const id = sheetId(a.sheetId);
  const { tab, title } = await tabOf(fetchJson, id, a.tab);
  const t = tableOf(await valuesOf(fetchJson, id, tab), a.header !== false);
  let idx = t.rows.map((r, i) => (r.every(blank) ? -1 : i)).filter((i) => i >= 0);
  if (a.match?.column) {
    const c = t.header.findIndex((h) => norm(h) === norm(a.match.column));
    if (c < 0) throw new Error(`The sheet has no column “${a.match.column}”. Its columns: ${t.header.join(', ') || '(none yet)'}.`);
    idx = idx.filter((i) => matches(t.rows[i][c], a.match.op || 'equals', a.match.value));
  }
  const limit = Math.max(1, Math.min(10000, Number(a.limit) || 10000));
  return { title, tab, header: t.header, rows: idx.slice(0, limit).map((i) => rowJson(t, i)) };
}

/** Add rows: header from the records when the tab is empty; new columns at the right. Returns { title, tab, rows, added }. */
async function sheetAppend(fetchJson, a) {
  const id = sheetId(a.sheetId);
  const records = (Array.isArray(a.records) ? a.records : []).filter((r) => r && typeof r === 'object').slice(0, 5000);
  if (!records.length) throw new Error('Nothing came in to add.');
  const { tab, title } = await tabOf(fetchJson, id, a.tab);
  const values = await valuesOf(fetchJson, id, tab);
  const t = tableOf(values, true);
  const header = [...t.header];
  const headerRow = t.headerRow < 0 ? 0 : t.headerRow;
  const added = [];
  const skipped = new Set();
  for (const rec of records)
    for (const k of Object.keys(rec)) {
      if (header.some((h) => norm(h) === norm(k))) continue;
      if (a.addColumns === false && t.headerRow >= 0) skipped.add(k);
      else header.push(k), added.push(k);
    }
  const interpret = !!a.interpret;
  const mode = interpret ? 'USER_ENTERED' : 'RAW';
  if (added.length || t.headerRow < 0) {
    await fetchJson(`${SHEETS}/v4/spreadsheets/${encodeURIComponent(id)}/values/${encodeURIComponent(`${quoteTab(tab)}!A${headerRow + 1}`)}?valueInputOption=RAW`, { method: 'PUT', body: JSON.stringify({ range: `${quoteTab(tab)}!A${headerRow + 1}`, majorDimension: 'ROWS', values: [header] }) });
  }
  const rows = records.map((rec) => header.map((h) => {
    const k = Object.keys(rec).find((x) => norm(x) === norm(h));
    return k === undefined ? '' : outValue(rec[k], interpret);
  }));
  // (Rows go right after the last row of the table, not wherever Google guesses a table ends.)
  const first = headerRow + 2 + t.rows.length;
  await fetchJson(`${SHEETS}/v4/spreadsheets/${encodeURIComponent(id)}/values/${encodeURIComponent(`${quoteTab(tab)}!A${first}`)}?valueInputOption=${mode}`, { method: 'PUT', body: JSON.stringify({ range: `${quoteTab(tab)}!A${first}`, majorDimension: 'ROWS', values: rows }) });
  return { title, tab, header, added, skipped: [...skipped], rows: rows.map((r, i) => ({ row: first + i, ...Object.fromEntries(header.map((h, c) => [h, r[c]])) })) };
}

/**
 * Update rows whose `column` equals each record's match value: the record's other values go into that row. With
 * `addMissing`, a record with no matching row is added at the bottom. Returns { title, tab, results: [{ row, matched }] }.
 */
async function sheetUpdate(fetchJson, a) {
  const id = sheetId(a.sheetId);
  const column = String(a.column || '').trim();
  if (!column) throw new Error('Say which column finds the row (for example Email).');
  const { tab, title } = await tabOf(fetchJson, id, a.tab);
  const t = tableOf(await valuesOf(fetchJson, id, tab), true);
  const c = t.header.findIndex((h) => norm(h) === norm(column));
  if (c < 0) throw new Error(`The sheet has no column “${column}”. Its columns: ${t.header.join(', ') || '(none yet)'}.`);
  const header = [...t.header];
  const interpret = !!a.interpret;
  const data = [];
  const results = [];
  const toAdd = [];
  for (const u of (Array.isArray(a.updates) ? a.updates : []).slice(0, 5000)) {
    const i = t.rows.findIndex((r) => !r.every(blank) && matches(r[c], 'equals', u.match));
    if (i < 0) {
      if (a.addMissing) toAdd.push({ [header[c]]: u.match, ...u.set });
      results.push({ match: u.match, matched: false, added: !!a.addMissing });
      continue;
    }
    const row = t.headerRow + 2 + i;
    for (const [k, v] of Object.entries(u.set || {})) {
      let col = header.findIndex((h) => norm(h) === norm(k));
      if (col < 0) {
        if (a.addColumns === false) continue;
        header.push(k);
        col = header.length - 1;
        data.push({ range: `${quoteTab(tab)}!${colName(col)}${t.headerRow + 1}`, values: [[k]] });
      }
      data.push({ range: `${quoteTab(tab)}!${colName(col)}${row}`, values: [[outValue(v, interpret)]] });
      t.rows[i][col] = v;
    }
    results.push({ match: u.match, matched: true, row });
  }
  if (data.length) await fetchJson(`${SHEETS}/v4/spreadsheets/${encodeURIComponent(id)}/values:batchUpdate`, { method: 'POST', body: JSON.stringify({ valueInputOption: interpret ? 'USER_ENTERED' : 'RAW', data }) });
  let addedRows = [];
  if (toAdd.length) addedRows = (await sheetAppend(fetchJson, { sheetId: id, tab, records: toAdd, interpret, addColumns: a.addColumns })).rows;
  return { title, tab, results, added: addedRows };
}

// ---------- Sheets: a range of cells as it is (A1 notation) ----------
const RANGE = /^[A-Za-z]{1,3}[0-9]{0,7}(:[A-Za-z]{1,3}[0-9]{0,7})?$|^[0-9]{1,7}:[0-9]{1,7}$/;
/** "B2:D10" (or "B2", "A:C", "2:5") checked; anything else is refused before Google sees it. */
function rangeOf(r, fallback = '') {
  const s = String(r || fallback).trim().replace(/\$/g, '');
  if (!RANGE.test(s)) throw new Error('Give the range the way a sheet names cells, for example B2:D10 (the tab’s name goes in `tab`).');
  return s.toUpperCase();
}
/** Read a range's cells. Returns { title, tab, range, values } (rows of cells; `formulas` reads what was typed). */
async function sheetRangeRead(fetchJson, a) {
  const id = sheetId(a.sheetId);
  const { tab, title } = await tabOf(fetchJson, id, a.tab);
  const range = rangeOf(a.range, 'A1:ZZ');
  const v = await fetchJson(`${SHEETS}/v4/spreadsheets/${encodeURIComponent(id)}/values/${encodeURIComponent(`${quoteTab(tab)}!${range}`)}?majorDimension=ROWS&valueRenderOption=${a.formulas ? 'FORMULA' : 'UNFORMATTED_VALUE'}&dateTimeRenderOption=FORMATTED_STRING`);
  return { title, tab, range, values: v?.values || [] };
}
/** Write rows of cells starting at a range's first cell. Text stays text unless `interpret`. Returns { title, tab, range, cells }. */
async function sheetRangeWrite(fetchJson, a) {
  const id = sheetId(a.sheetId);
  const rows = (Array.isArray(a.values) ? a.values : []).filter(Array.isArray).slice(0, 5000);
  if (!rows.length) throw new Error('Nothing came in to write: give `values` as rows of cells, for example [["Name","Email"],["Dana","dana@example.com"]].');
  const { tab, title } = await tabOf(fetchJson, id, a.tab);
  const range = rangeOf(a.range);
  const interpret = !!a.interpret;
  const values = rows.map((r) => r.slice(0, 700).map((v) => (v === null || v === undefined ? null : outValue(v, interpret))));
  const full = `${quoteTab(tab)}!${range}`;
  const r = await fetchJson(`${SHEETS}/v4/spreadsheets/${encodeURIComponent(id)}/values/${encodeURIComponent(full)}?valueInputOption=${interpret ? 'USER_ENTERED' : 'RAW'}`, { method: 'PUT', body: JSON.stringify({ range: full, majorDimension: 'ROWS', values }) });
  return { title, tab, range: String(r?.updatedRange || full).replace(/^.*!/, ''), cells: Number(r?.updatedCells) || values.reduce((n, x) => n + x.length, 0) };
}

// ---------- Drive: upload into a folder Kea made ----------
const GOOGLE_OF = { docx: 'application/vnd.google-apps.document', doc: 'application/vnd.google-apps.document', xlsx: 'application/vnd.google-apps.spreadsheet', csv: 'application/vnd.google-apps.spreadsheet', pptx: 'application/vnd.google-apps.presentation' };
const MIME = { pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', csv: 'text/csv', txt: 'text/plain', md: 'text/markdown', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', mp4: 'video/mp4', mp3: 'audio/mpeg', wav: 'audio/wav', json: 'application/json', html: 'text/html' };
const qs = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
/** The folder (by name) Kea uploads into, made the first time. With drive.file, only a folder Kea made is found. */
async function folderId(fetchJson, name) {
  const n = String(name || 'Kea').trim().slice(0, 100) || 'Kea';
  const r = await fetchJson(`${DRIVE}/files?q=${encodeURIComponent(`name = ${qs(n)} and mimeType = 'application/vnd.google-apps.folder' and trashed = false`)}&fields=files(id,name)&pageSize=5`);
  if (r?.files?.[0]?.id) return r.files[0].id;
  const made = await fetchJson(`${DRIVE}/files?fields=id`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: n, mimeType: 'application/vnd.google-apps.folder' }) });
  return made.id;
}
/** Upload one file (its bytes) into the folder. Returns { id, name, link }. */
async function driveUpload(fetchJson, { name, data, folder = 'Kea', convert = false }) {
  const ext = String(name).split('.').pop().toLowerCase();
  const parent = await folderId(fetchJson, folder);
  const meta = { name: convert && GOOGLE_OF[ext] ? String(name).replace(/\.[^.]+$/, '') : name, parents: [parent], ...(convert && GOOGLE_OF[ext] ? { mimeType: GOOGLE_OF[ext] } : {}) };
  const boundary = `kea${crypto.randomBytes(8).toString('hex')}`;
  const head = Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${MIME[ext] || 'application/octet-stream'}\r\n\r\n`);
  const body = Buffer.concat([head, Buffer.from(data), Buffer.from(`\r\n--${boundary}--`)]);
  const r = await fetchJson(`${UPLOAD}/files?uploadType=multipart&fields=id,name,webViewLink`, { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body });
  return { id: r.id, name: r.name || meta.name, link: r.webViewLink || (r.id ? `https://drive.google.com/open?id=${r.id}` : '') };
}

// ---------- Named places ----------
const CLOUD = 'kea-cloud:';
const SHARED = /^shared:([\w-]{1,80})\/([\w-]{1,80}):(.*)$/;
/** The folders offered by name: Kea cloud and every shared work folder kept on this PC. */
function placesFrom({ cloudRoot = '', shared = [] } = {}) {
  const out = [];
  if (cloudRoot) out.push({ value: `${CLOUD}`, label: 'Kea cloud', path: cloudRoot, kind: 'cloud' });
  for (const f of shared) if (f && f.root && !f.gone) out.push({ value: `shared:${f.orgId}/${f.folderId}:`, label: `${f.name} (${f.orgName || 'shared'})`, path: f.root, kind: 'shared', readOnly: f.access === 'view' });
  return out;
}
/** A folder setting as a path on this PC: a named place is looked up here; anything else is kept as it is. */
function resolvePlace(value, where = {}) {
  const v = String(value || '').trim();
  const sub = (rest) => String(rest || '').replace(/^[\\/]+/, '').split(/[\\/]+/).filter((x) => x && x !== '..' && x !== '.');
  if (v.startsWith(CLOUD)) {
    if (!where.cloudRoot) throw new Error('This step saves into Kea cloud, which isn’t on for this PC. Turn on Kea cloud (Settings → Kea cloud) or choose another folder.');
    return { path: path.join(where.cloudRoot, ...sub(v.slice(CLOUD.length))), kind: 'cloud' };
  }
  const m = SHARED.exec(v);
  if (m) {
    const f = (where.shared || []).find((x) => x.orgId === m[1] && x.folderId === m[2] && !x.gone);
    if (!f) throw new Error('This step uses a shared work folder that isn’t kept on this PC. Open it once in Work → Shared folders, then run this again.');
    if (f.access === 'view') throw Object.assign(new Error(`You can only view “${f.name}”, so a pipeline can’t save into it.`), { readOnly: true, path: path.join(f.root, ...sub(m[3])) });
    return { path: path.join(f.root, ...sub(m[3])), kind: 'shared', orgId: m[1], folderId: m[2] };
  }
  return { path: v, kind: 'local' };
}
function placesHere() {
  let cloudRoot = '';
  let shared = [];
  try {
    const kc = require('../../account/keaCloud.cjs');
    if (kc.enabled()) cloudRoot = kc.root();
  } catch {}
  try {
    shared = require('../../account/teamFolders.cjs')._internal.core().list();
  } catch {}
  return { cloudRoot, shared };
}

// ---------- The window's side ----------
async function googleJson(url, init = {}) {
  const { app, net } = require('electron');
  const fake = !app.isPackaged && process.env.KEA_FAKE_GOOGLE;
  if (fake) {
    const res = await net.fetch(url.replace(/^https:\/\/(sheets|www|forms|script)\.googleapis\.com/, fake.replace(/\/$/, '')), init);
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(j.error?.message || `Google error ${res.status}`), { status: res.status });
    return j;
  }
  const headers = { ...(init.headers || {}) };
  if (init.body && typeof init.body === 'string' && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  return require('../../connect/google.cjs').api(url, { ...init, headers });
}

async function handle(op, args = {}, fetchJson = googleJson) {
  const a = args && typeof args === 'object' ? args : {};
  const sheetOp = (fn) => fn(fetchJson, a).catch((e) => {
    throw /^(The sheet has no|Choose the Google|Nothing came|Say which|Give the range)/.test(String(e?.message)) ? e : googleStepError(e, 'sheet');
  });
  switch (op) {
    case 'gsheet.read':
      return sheetOp(sheetRead);
    case 'gsheet.append':
      return sheetOp(sheetAppend);
    case 'gsheet.update':
      return sheetOp(sheetUpdate);
    case 'gsheet.range.read':
      return sheetOp(sheetRangeRead);
    case 'gsheet.range.write':
      return sheetOp(sheetRangeWrite);
    case 'drive.upload': {
      const file = String(a.path || '');
      if (!path.isAbsolute(file) || !fs.existsSync(file)) throw new Error(`Kea can’t find ${path.basename(file) || 'the file'} to upload.`);
      const st = fs.statSync(file);
      if (st.size > 200 * 1024 * 1024) throw new Error(`${path.basename(file)} is over 200 MB, too large to upload from a pipeline.`);
      return driveUpload(fetchJson, { name: path.basename(file), data: fs.readFileSync(file), folder: a.folder, convert: !!a.convert }).catch((e) => {
        throw googleStepError(e, 'drive');
      });
    }
    case 'calendar.read': {
      const items = (await require('../../packs/loader.cjs').ask('calendar.items', { from: String(a.from || ''), to: String(a.to || '') })) || [];
      return items.slice(0, 2000);
    }
    case 'places.list':
      return placesFrom(placesHere());
    case 'places.resolve':
      return resolvePlace(a.value, placesHere());
    default:
      throw new Error(`Unknown step operation “${op}”.`);
  }
}

module.exports = { handle, googleJson, sheetRead, sheetAppend, sheetUpdate, sheetRangeRead, sheetRangeWrite, driveUpload, googleStepError, placesFrom, resolvePlace, placesHere, tableOf };
