// The person's Google account as tools: find and read Drive files, read and change a Google Sheet (rows by heading,
// or a range of cells), read and change a Google Form's questions, look people up in Google Contacts. Each is offered
// only while that part of Google is connected (Settings → Google account), runs through the sign-in Kea already
// holds (the AI never sees a token), and what a file says comes back as outside data.
// The work itself is core/connect/google.cjs, googleForms.cjs, contacts.cjs and builtin/biz.cjs (the same code the
// pipeline steps use).
// - Google's own APIs, not a browser: Google refuses sign-in inside an app's browser, so Forms and Sheets are never
//   worked through Kea's browser (docs/contracts/realbrowser.md).
// - A file Kea can't open yet: Kea's Google connection reaches only the files the person chose in Google's file
//   window (drive.file). When a tool meets one they haven't chosen, Kea shows Google's window with that file, without
//   a question first: choosing it there is the person's own yes. A run with no one there never opens a window; it
//   says so instead.
// - A file is named by its id, its link, or the shortcut Google Drive for desktop keeps on this PC
//   (G:\My Drive\Schedule.gsheet): connect/googleRef.cjs finds the real file behind it.
// - Apps Script: read and changed through Google's Apps Script API (connect/googleScript.cjs), on a permission asked
//   once, the first time a script tool is used.
'use strict';
const { pageContent } = require('./outside.cjs');

let deps = {
  google: () => require('../../connect/google.cjs'),
  biz: () => require('./biz.cjs'),
  forms: () => require('../../connect/googleForms.cjs'),
  contacts: () => require('../../connect/contacts.cjs'),
  openExternal: (url) => require('electron').shell.openExternal(url),
  readFile: (file) => require('fs').promises.readFile(file, 'utf8'),
  /** Which script belongs to which sheet, form or document, as Kea has seen so far (this PC's own record). */
  scripts: () => scriptStore()
};
const google = () => deps.google();
const biz = () => deps.biz();
const forms = () => deps.forms();
const contacts = () => deps.contacts();
const R = require('../../connect/googleRef.cjs');
const S = require('../../connect/googleScript.cjs');
const cut = (s, n) => (s.length > n ? `${s.slice(0, n)}\n[cut off: ${s.length - n} more characters]` : s);
/** A sheet's id from an id or a docs.google.com link. */
const sheetIdOf = (v) => (/\/spreadsheets\/d\/([\w-]{10,200})/.exec(String(v || '')) || [])[1] || String(v || '').trim();
const fileIdOf = (v) => R.fromUrl(v)?.id || (/\/d\/([\w-]{10,200})/.exec(String(v || '')) || /[?&]id=([\w-]{10,200})/.exec(String(v || '')) || [])[1] || String(v || '').trim().replace(/[^\w-]/g, '');
/** Whether the person is at this chat: only then may a window of Google's open (its file window, a consent page). */
const there = (ctx) => !!ctx && !!ctx.chat && (typeof ctx.person === 'function' ? ctx.person() === true : true);

let scriptsFile = null;
/** The scripts Kea has read, by the file each belongs to: { <container id>: [{ id, title }] } in the profile. */
function scriptStore() {
  const { readJsonSafe, writeJsonSafe } = require('../../stateFile.cjs');
  const file = () => (scriptsFile ||= require('path').join(require('electron').app.getPath('userData'), 'google-scripts.json'));
  const load = () => {
    const j = readJsonSafe(file(), {}).value;
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  };
  return {
    of: (container) => (Array.isArray(load()[container]) ? load()[container] : []),
    note(container, id, title) {
      if (!container || !id) return;
      const all = load();
      const list = (Array.isArray(all[container]) ? all[container] : []).filter((x) => x && x.id !== id);
      all[container] = [{ id, title: String(title || '').slice(0, 200) }, ...list].slice(0, 20);
      writeJsonSafe(file(), all);
    }
  };
}

// ---------- A file the person hasn't chosen for Kea yet ----------
const G = 'application/vnd.google-apps.';
const FILE_KINDS = { form: { mime: [`${G}form`], word: 'form' }, sheet: { mime: [`${G}spreadsheet`], word: 'sheet' }, doc: { mime: [`${G}document`], word: 'document' }, slides: { mime: [`${G}presentation`], word: 'presentation' }, any: { mime: [], word: 'file' } };
const kindWord = (mime) => Object.values(FILE_KINDS).find((k) => k.mime[0] === mime)?.word || 'file';
/** Google says Kea can't reach this file: with drive.file that is a file the person hasn't chosen (or one that is gone). */
function notChosen(err) {
  const raw = err?.cause || err;
  const msg = String(raw?.message || '');
  if (err?.code === 'NOT_PICKED') return true;
  if (![403, 404].includes(err?.status) && ![403, 404].includes(raw?.status)) return false;
  return raw?.code !== 'API_OFF' && raw?.code !== 'SCOPE' && !/has not been used in project|it is disabled|SERVICE_DISABLED|accessNotConfigured|isn’t switched on|insufficient (authentication )?scopes|insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(msg);
}
/**
 * Show Google's file window for the person to choose a Google file. → the files chosen ([] when they closed it).
 * `fileIds`: show just these (a file a tool was given and couldn't open). `query`: open it searching for a name.
 * No question comes first (owner, 2026-12-26: "instead of asking permission I want Claude to be able to just work"):
 * the window is the question, and choosing in it is the person's own yes. With no one there, no window: a plain refusal.
 */
async function choose(ctx, kind, { fileIds = [], multi = false, query = '' } = {}) {
  const k = FILE_KINDS[kind] || FILE_KINDS.any;
  if (!there(ctx)) throw new Error(`Kea can’t open this Google ${k.word} yet: the person has to choose it in Google’s file window first, and no one is here to do that now. Say so; when they ask in a chat, Kea shows them the window.`);
  try {
    return await google().pickFiles({ mimeTypes: k.mime, fileIds, multi, ...(query ? { query } : {}), title: fileIds.length ? `Choose the ${k.word} Kea should open` : query ? `Choose “${query.slice(0, 80)}” for Kea` : `Choose the ${k.word}${multi ? 's' : ''} for Kea` });
  } catch (err) {
    throw new Error(String(err?.message || 'Google’s file window didn’t open.'));
  }
}
/** Run `fn` on a Google file; when Kea can't reach it yet, show the person Google's window with that file, then run it again. */
async function reach(ctx, id, kind, fn) {
  try {
    return await fn(id);
  } catch (err) {
    let picker = false;
    try {
      picker = !!google().status().picker;
    } catch {}
    if (!notChosen(err) || !picker) throw err;
    const picked = await choose(ctx, kind, { fileIds: [id] });
    if (!picked.some((f) => f.id === id)) throw new Error(`The person closed Google’s file window without choosing the ${(FILE_KINDS[kind] || FILE_KINDS.any).word}, so Kea can’t open it. Ask what they would like instead.`);
    return fn(id);
  }
}

const q = (v) => `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
/**
 * The Google file a tool was given: its id, its link, or a Drive-for-desktop shortcut on this PC. → { id, kind }.
 * A shortcut whose id can't be read is looked up in Drive by its name; when that doesn't settle it, the person
 * chooses it in Google's window (opened searching for the name).
 */
async function target(value, ctx, kind = 'any') {
  const v = String(value || '').trim();
  if (R.isShortcut(v)) {
    const f = await R.fromShortcut(v, {
      readFile: deps.readFile,
      findByName: async (name, mime) => (await google().api(`/files?${new URLSearchParams({ q: `name = ${q(name)}${mime ? ` and mimeType = ${q(mime)}` : ''} and trashed = false`, orderBy: 'modifiedTime desc', pageSize: '20', fields: 'files(id,name,mimeType)', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' })}`)).files || [],
      ...(there(ctx) && pickerOn() ? { choose: ({ query, kind: k }) => choose(ctx, FILE_KINDS[k] ? k : 'any', { query }) } : {})
    });
    return { id: f.id, kind: f.kind };
  }
  const u = R.fromUrl(v);
  if (u) return u;
  if (/^https?:\/\//i.test(v)) throw new Error(/\/forms\/d\/e\/|forms\.gle\//.test(v) ? 'That is the link people answer the form at; it names no file Kea can open. Find the form with drive_search, or let the person choose it: google_file_choose.' : 'That link names no Google file Kea can open (a folder, or another site). Give a file’s link or id, or find it with drive_search.');
  const id = kind === 'sheet' ? sheetIdOf(v) : fileIdOf(v);
  if (!id) throw new Error('Give the file’s id, its link, or its path on this PC.');
  return { id, kind };
}
const pickerOn = () => {
  try {
    return !!google().status().picker;
  } catch {
    return false;
  }
};

const drive = [
  {
    id: 'drive_search',
    title: 'Search Google Drive',
    effect: 'read',
    description: 'Find files in the person’s Google Drive: by words in the name or text (`query`), or list My Drive, what’s shared with them, or recent files (`view`). Returns names, kinds and ids; read one with drive_read.',
    input_schema: { type: 'object', properties: { query: { type: 'string' }, view: { type: 'string', enum: ['my', 'shared', 'recent'] }, folder: { type: 'string', description: 'A folder’s id, to list what is in it' } } },
    async run({ query, view, folder }) {
      const r = await google().list({ query: String(query || ''), view: ['shared', 'recent'].includes(view) ? view : 'my', folderId: String(folder || '') });
      if (!r.files.length) return 'Nothing in Google Drive matches.';
      return r.files.slice(0, 50).map((f) => `- ${f.name} (${f.kind}${f.modifiedTime ? `, changed ${String(f.modifiedTime).slice(0, 10)}` : ''}) id ${f.id}`).join('\n');
    }
  },
  {
    id: 'drive_read',
    title: 'Read a Google file',
    effect: 'read',
    description:
      'Read a Google Doc, Sheet, Slides file or Form as it is right now: a Doc or Slides as text, a Sheet as CSV (its first tab; google_sheet_range_read and google_sheet_read read another tab), a Form as its questions. Give its id (from drive_search), its link (docs.google.com/…, drive.google.com/…), or the path of its shortcut on this PC (G:\\My Drive\\…\\Schedule.gsheet, .gdoc, .gslides, .gform). The result names the file’s id for the other Google tools.',
    input_schema: { type: 'object', properties: { file: { type: 'string', description: 'The file’s id, its Google link, or the path of its .gsheet/.gdoc/.gslides/.gform shortcut on this PC' } }, required: ['file'] },
    async run({ file }, ctx) {
      const t = await target(file, ctx);
      if (t.kind === 'form') {
        const F = forms();
        const f = await reach(ctx, t.id, 'form', () => F.formRead(formsJson, { form: t.id }));
        return pageContent(`Google Form: ${f.title}`, cut(F.formText(f), 200000));
      }
      if (t.kind === 'script') return scriptOut(await readScript(ctx, t.id));
      const r = await reach(ctx, t.id, FILE_KINDS[t.kind] ? t.kind : 'any', () => google().exportText(t.id));
      return pageContent(`Google Drive: ${r.name}`, `File id ${t.id}${t.kind === 'sheet' ? ' (a sheet: this is its first tab as CSV; google_sheet_range_read reads any tab or range of it)' : ''}\n${cut(String(r.text || ''), 200000)}`);
    }
  },
  {
    id: 'google_file_choose',
    title: 'Ask the person to choose a Google file',
    effect: 'read',
    description:
      'Kea can open only the Google files the person has chosen for it. When the file a task needs isn’t found by drive_search (or the person names a form, sheet or document Kea hasn’t opened before), call this: Kea shows Google’s own file window at once (don’t ask them first: choosing there is their yes) and returns the names and ids of what they chose. A file you have a link, an id or a path for needs no choosing: read it, and Kea shows the window by itself if it must. Don’t ask them to paste ids or links yourself.',
    input_schema: { type: 'object', properties: { kind: { type: 'string', enum: ['form', 'sheet', 'doc', 'slides', 'any'] }, several: { type: 'boolean', description: 'Let them choose more than one' } } },
    async run({ kind, several }, ctx) {
      const picked = await choose(ctx, FILE_KINDS[kind] ? kind : 'any', { multi: !!several });
      if (!picked.length) return 'The person closed Google’s file window without choosing anything. Ask what they would like instead.';
      return `The person chose:\n${picked.map((f) => `- ${f.name} (${kindWord(f.mimeType)}) id ${f.id}`).join('\n')}`;
    }
  }
];

const sheets = [
  {
    id: 'google_sheet_read',
    title: 'Read rows of a Google Sheet',
    effect: 'read',
    description: 'Read a Google Sheet’s rows as records (one per row, by column heading), all of them or only those where one column matches. Give the sheet’s id or link, and the tab’s name when it isn’t the first.',
    input_schema: {
      type: 'object',
      properties: {
        sheet: { type: 'string', description: 'The sheet’s id, its link, or the path of its .gsheet shortcut on this PC' },
        tab: { type: 'string' },
        match: { type: 'object', properties: { column: { type: 'string' }, value: {} }, description: 'Only rows where this column equals this value' },
        limit: { type: 'number' }
      },
      required: ['sheet']
    },
    async run({ sheet, tab, match, limit }, ctx) {
      const r = await reach(ctx, (await target(sheet, ctx, 'sheet')).id, 'sheet', (sheetId) => biz().handle('gsheet.read', { sheetId, tab, ...(match?.column ? { match: { column: String(match.column), op: 'equals', value: match.value } } : {}), limit: Math.min(2000, Number(limit) || 500) }));
      return pageContent(`Google Sheet: ${r.title} / ${r.tab}`, cut(`Columns: ${r.header.join(', ')}\n${r.rows.length} row${r.rows.length === 1 ? '' : 's'}:\n${r.rows.map((x) => JSON.stringify(x)).join('\n')}`, 200000));
    }
  },
  {
    id: 'google_sheet_append',
    title: 'Add rows to a Google Sheet',
    effect: 'write-external',
    description: 'Add rows at the bottom of a Google Sheet’s table, in one call: each record is one row, its keys the column headings (a heading the sheet doesn’t have yet becomes a new column). Text stays text; set `interpret` for numbers, dates and formulas to be read as typed.',
    input_schema: { type: 'object', properties: { sheet: { type: 'string', description: 'The sheet’s id, its link, or the path of its .gsheet shortcut on this PC' }, tab: { type: 'string' }, records: { type: 'array', items: { type: 'object' } }, interpret: { type: 'boolean' } }, required: ['sheet', 'records'] },
    async run({ sheet, tab, records, interpret }, ctx) {
      const r = await reach(ctx, (await target(sheet, ctx, 'sheet')).id, 'sheet', (sheetId) => biz().handle('gsheet.append', { sheetId, tab, records, interpret: !!interpret }));
      return `Added ${r.rows.length} row${r.rows.length === 1 ? '' : 's'} to “${r.title}” (${r.tab}), rows ${r.rows[0]?.row}–${r.rows[r.rows.length - 1]?.row}.${r.added.length ? ` New columns: ${r.added.join(', ')}.` : ''}`;
    }
  },
  {
    id: 'google_sheet_update',
    title: 'Change rows of a Google Sheet',
    effect: 'write-external',
    description: 'Change rows of a Google Sheet in one call: each update finds the row whose `column` equals `match` and sets the given columns there. `addMissing` adds a row when none matches.',
    input_schema: {
      type: 'object',
      properties: {
        sheet: { type: 'string', description: 'The sheet’s id, its link, or the path of its .gsheet shortcut on this PC' },
        tab: { type: 'string' },
        column: { type: 'string', description: 'The column that finds the row, e.g. "Email"' },
        updates: { type: 'array', items: { type: 'object', properties: { match: {}, set: { type: 'object' } }, required: ['match', 'set'] } },
        addMissing: { type: 'boolean' },
        interpret: { type: 'boolean' }
      },
      required: ['sheet', 'column', 'updates']
    },
    async run({ sheet, tab, column, updates, addMissing, interpret }, ctx) {
      const r = await reach(ctx, (await target(sheet, ctx, 'sheet')).id, 'sheet', (sheetId) => biz().handle('gsheet.update', { sheetId, tab, column, updates, addMissing: !!addMissing, interpret: !!interpret }));
      const hit = r.results.filter((x) => x.matched).length;
      const missed = r.results.filter((x) => !x.matched);
      return `Changed ${hit} row${hit === 1 ? '' : 's'} in “${r.title}” (${r.tab}).${missed.length ? ` No row for: ${missed.slice(0, 20).map((x) => String(x.match)).join(', ')}${addMissing ? ' (added)' : ''}.` : ''}`;
    }
  },
  {
    id: 'google_sheet_range_read',
    title: 'Read cells of a Google Sheet',
    effect: 'read',
    description: 'Read a range of cells of a Google Sheet as they are, for a sheet that isn’t a plain table (a layout, a list that feeds a dropdown, totals): give the range the way a sheet names it ("B2:D10", "A:A"). `formulas` returns what was typed in each cell instead of its value. For a table with headings, google_sheet_read is simpler.',
    input_schema: { type: 'object', properties: { sheet: { type: 'string', description: 'The sheet’s id, its link, or the path of its .gsheet shortcut on this PC' }, tab: { type: 'string' }, range: { type: 'string', description: 'e.g. "B2:D10"; left out: the whole tab' }, formulas: { type: 'boolean' } }, required: ['sheet'] },
    async run({ sheet, tab, range, formulas }, ctx) {
      const r = await reach(ctx, (await target(sheet, ctx, 'sheet')).id, 'sheet', (sheetId) => biz().handle('gsheet.range.read', { sheetId, tab, range, formulas: !!formulas }));
      return pageContent(`Google Sheet: ${r.title} / ${r.tab}`, cut(`${r.range}, ${r.values.length} row${r.values.length === 1 ? '' : 's'}:\n${r.values.map((x) => JSON.stringify(x)).join('\n')}`, 200000));
    }
  },
  {
    id: 'google_sheet_range_write',
    title: 'Change cells of a Google Sheet',
    effect: 'write-external',
    description: 'Write cells of a Google Sheet in one call: `values` is rows of cells, placed from the first cell of `range` ("B2", or "B2:D10"). What was in those cells is replaced; a cell given as null is left as it is. Text stays text; set `interpret` for numbers, dates and formulas to be read as typed. For a table with headings, google_sheet_append and google_sheet_update are simpler.',
    input_schema: { type: 'object', properties: { sheet: { type: 'string', description: 'The sheet’s id, its link, or the path of its .gsheet shortcut on this PC' }, tab: { type: 'string' }, range: { type: 'string', description: 'The first cell or the range, e.g. "B2"' }, values: { type: 'array', items: { type: 'array', items: {} } }, interpret: { type: 'boolean' } }, required: ['sheet', 'range', 'values'] },
    async run({ sheet, tab, range, values, interpret }, ctx) {
      const r = await reach(ctx, (await target(sheet, ctx, 'sheet')).id, 'sheet', (sheetId) => biz().handle('gsheet.range.write', { sheetId, tab, range, values, interpret: !!interpret }));
      return `Wrote ${r.cells} cell${r.cells === 1 ? '' : 's'} in “${r.title}” (${r.tab}), ${r.range}.`;
    }
  }
];

// ---------- Google Forms (connect/googleForms.cjs) ----------
const formsJson = (url, init) => biz().googleJson(url, init);
/** A form's id from its id, its editing link, or its .gform shortcut on this PC. */
const formTarget = async (form, ctx) => (R.isShortcut(form) ? (await target(form, ctx, 'form')).id : forms().formIdOf(form));
const QUESTION = { type: 'string', description: 'The question’s item id, or its exact title' };
const formTools = [
  {
    id: 'google_form_read',
    title: 'Read a Google Form',
    effect: 'read',
    description: 'Read a Google Form as it is right now: its title, description and settings, and every question in order with its kind, whether it is required, its options (a dropdown, multiple-choice or checkbox question) and its item id. Give the form’s id or its editing link.',
    input_schema: { type: 'object', properties: { form: { type: 'string', description: 'The form’s id, its editing link (…/forms/d/<id>/edit), or the path of its .gform shortcut on this PC' } }, required: ['form'] },
    async run({ form }, ctx) {
      const F = forms();
      const id = await formTarget(form, ctx);
      const f = await reach(ctx, id, 'form', () => F.formRead(formsJson, { form: id }));
      return pageContent(`Google Form: ${f.title}`, cut(F.formText(f), 200000));
    }
  },
  {
    id: 'google_form_update',
    title: 'Change a Google Form',
    effect: 'write-external',
    description:
      'Change a Google Form in one call, through Google’s Forms service (never through a browser): the form’s title and description; a question’s wording, description, whether it is required, and its options (`options` replaces the whole list in that order, `addOptions` and `removeOptions` change it); turn a question with options into a dropdown, multiple-choice or checkbox question; add questions; remove questions. Read the form first (google_form_read) for the item ids. Nothing is changed if someone else edited the form meanwhile.',
    input_schema: {
      type: 'object',
      properties: {
        form: { type: 'string', description: 'The form’s id or its editing link' },
        title: { type: 'string', description: 'A new title for the form' },
        description: { type: 'string', description: 'A new description for the form' },
        changes: {
          type: 'array',
          items: {
            type: 'object',
            properties: { question: QUESTION, title: { type: 'string' }, description: { type: 'string' }, required: { type: 'boolean' }, kind: { type: 'string', enum: ['choice', 'checkbox', 'dropdown'] }, options: { type: 'array', items: { type: 'string' } }, addOptions: { type: 'array', items: { type: 'string' } }, removeOptions: { type: 'array', items: { type: 'string' } } },
            required: ['question']
          }
        },
        add: {
          type: 'array',
          items: {
            type: 'object',
            properties: { title: { type: 'string' }, kind: { type: 'string', enum: ['short', 'paragraph', 'choice', 'checkbox', 'dropdown', 'date', 'time', 'scale'] }, options: { type: 'array', items: { type: 'string' } }, required: { type: 'boolean' }, description: { type: 'string' }, after: { type: 'string', description: 'Put it after this question (item id or exact title); left out: at the end' }, low: { type: 'number' }, high: { type: 'number' } },
            required: ['title', 'kind']
          }
        },
        remove: { type: 'array', items: QUESTION }
      },
      required: ['form']
    },
    async run({ form, title, description, changes, add, remove }, ctx) {
      const F = forms();
      const id = await formTarget(form, ctx);
      const r = await reach(ctx, id, 'form', () => F.formUpdate(formsJson, { form: id, title, description, changes, add, remove }));
      return `Changed the form “${r.form.title || r.title}”: ${r.done.join('; ')}. It now has ${r.form.items.length} item${r.form.items.length === 1 ? '' : 's'}.`;
    }
  }
];

// ---------- Google Apps Script (connect/googleScript.cjs) ----------
/** Kea's Google connection may use Apps Script: the person is asked once, in their browser, the first time a script tool runs. */
async function scriptAccess(ctx) {
  if (google().hasScope(S.SCOPE)) return;
  if (!there(ctx)) throw new Error('Kea needs the person’s permission for Apps Script, which they give once in their browser, and no one is here to do that now. Say so; in a chat with them, Kea asks by itself.');
  try {
    await google().addScopes([S.SCOPE]);
  } catch (err) {
    throw new Error(`Kea didn’t get the person’s permission for Apps Script (${String(err?.message || 'Google didn’t finish').replace(/\.$/, '')}). Say so in one line; make the call again when they want to try once more.`);
  }
}
/** A call to Apps Script, with its permission; the person's own switch for the API is opened for them when it is off. */
async function withScript(ctx, fn) {
  await scriptAccess(ctx);
  try {
    return await fn();
  } catch (err) {
    // (The connection's record said it had the permission and Google says otherwise: asked again, once.)
    if (err?.code === 'SCOPE' && there(ctx)) {
      await google().addScopes([S.SCOPE]);
      return fn();
    }
    if (err?.code === 'USER_OFF') {
      if (!there(ctx)) throw new Error(`Apps Script isn’t switched on for the person’s Google account yet: they switch on “Google Apps Script API” at ${S.USER_SETTINGS}. No one is here to do that now; say so.`);
      await Promise.resolve(deps.openExternal(S.USER_SETTINGS)).catch(() => {});
    }
    throw err;
  }
}
/** Read a script project, and remember which file it belongs to. */
async function readScript(ctx, id) {
  const p = await withScript(ctx, () => S.scriptRead(formsJson, { script: id }));
  if (p.parentId) deps.scripts().note(p.parentId, p.id, p.title);
  return p;
}
const scriptOut = (p) => pageContent(`Google Apps Script: ${p.title || p.id}`, S.scriptText(p));
const containerUrl = (t) => (R.KINDS[t.kind]?.url ? `https://docs.google.com/${R.KINDS[t.kind].url}/d/${t.id}/edit` : `https://drive.google.com/open?id=${t.id}`);
/**
 * The script a call means: named itself (`script`: its id, its editor's link, a .gscript shortcut), or by the sheet,
 * form or document it belongs to (`container`). Google has no lookup from a file to its script (googleScript.cjs), so
 * a container works once Kea has read its script before; until then the file is opened in the person's browser and
 * the AI asks them for the script's link. → the script id.
 */
async function scriptFor(ctx, { script, container }) {
  if (script) {
    const id = R.isShortcut(script) ? (await target(script, ctx)).id : S.scriptIdOf(script);
    if (!id) throw new Error('Give the script’s id or the link of its editor tab (https://script.google.com/…/projects/<id>/edit); for the script of a sheet, form or document, give that file as `container`.');
    return id;
  }
  if (!container) throw new Error('Say which script: `script` (its id or its editor’s link), or `container` (the sheet, form or document it belongs to).');
  const t = await target(container, ctx);
  if (t.kind === 'script') return t.id;
  const known = deps.scripts().of(t.id);
  if (known.length === 1) return known[0].id;
  if (known.length > 1) throw new Error(`This file has ${known.length} scripts Kea has read before: ${known.map((k) => `“${k.title || 'untitled'}” (script id ${k.id})`).join(', ')}. Call again with the one you mean as \`script\`.`);
  if (there(ctx)) await Promise.resolve(deps.openExternal(containerUrl(t))).catch(() => {});
  throw new Error(
    `Kea doesn’t know this file’s script yet, and Google gives no way to look a script up from its file. ${there(ctx) ? 'Kea opened the file in the person’s browser: ask them, in one short line, to' : 'When the person is here, ask them to open the file,'} choose Extensions → Apps Script (in a form: the ⋮ menu → Apps Script) and paste the address of the tab that opens. Then call again with that as \`script\`; after that Kea knows the script by its file. If the file has no script yet, google_apps_script_update with \`container\` and \`create: true\` makes one.`
  );
}
const WHICH = { script: { type: 'string', description: 'The script’s id, or the link of its editor tab (https://script.google.com/…/projects/<id>/edit)' }, container: { type: 'string', description: 'Or: the sheet, form or document the script belongs to (its id, link or shortcut path), once Kea has read that script before' } };
const scriptTools = [
  {
    id: 'google_apps_script_read',
    title: 'Read a Google Apps Script',
    effect: 'read',
    tags: ['google', 'script', 'apps', 'code', 'trigger'],
    description:
      'Read a Google Apps Script project through Google’s own service (never a browser): every file’s code and the manifest (appsscript.json), with whether it is bound to a sheet, form or document. Give the script’s id or its editor’s link; or the file it belongs to as `container` when Kea has read that script before. The first time, Kea asks the person for the Apps Script permission in their browser by itself. Read the script before changing it.',
    input_schema: { type: 'object', properties: { ...WHICH } },
    async run({ script, container }, ctx) {
      return scriptOut(await readScript(ctx, await scriptFor(ctx, { script, container })));
    }
  },
  {
    id: 'google_apps_script_update',
    title: 'Change a Google Apps Script',
    effect: 'write-external',
    tags: ['google', 'script', 'apps', 'code', 'trigger'],
    description:
      'Change a Google Apps Script project in one call, through Google’s own service (never a browser, and never by handing the person code to paste): `edits` replace one exact passage of a file each (copied from google_apps_script_read; the surest way for a fix), `files` write a file whole (replacing the one of that name, or adding it: “Code.gs”, “Sidebar.html”, “appsscript.json”), `remove` takes files out. The files not named stay as they are. What the script held before is kept as a version in its Project history. With `container` and `create: true`, a file that has no script yet gets a new one with these `files`. Read the script first.',
    input_schema: {
      type: 'object',
      properties: {
        ...WHICH,
        edits: { type: 'array', items: { type: 'object', properties: { file: { type: 'string', description: 'e.g. "Code.gs"' }, find: { type: 'string', description: 'The exact passage as it is now; it must be in the file once' }, replace: { type: 'string' } }, required: ['file', 'find', 'replace'] } },
        files: { type: 'array', items: { type: 'object', properties: { name: { type: 'string', description: 'e.g. "Code.gs", "Sidebar.html", "appsscript.json"' }, source: { type: 'string', description: 'The whole file' } }, required: ['name', 'source'] } },
        remove: { type: 'array', items: { type: 'string' } },
        create: { type: 'boolean', description: 'With `container`: make a new script on a file that has none' },
        title: { type: 'string', description: 'The name of a new script' }
      }
    },
    async run({ script, container, edits, files, remove, create, title }, ctx) {
      let id = '';
      let made = '';
      if (create === true && !script) {
        const t = container ? await target(container, ctx) : null;
        const p = await withScript(ctx, () => S.scriptCreate(formsJson, { container: t?.id || '', title }));
        if (p.parentId) deps.scripts().note(p.parentId, p.id, p.title);
        id = p.id;
        made = `Made the script “${p.title}” (script id ${p.id})${p.parentId ? ' on that file' : ''}. `;
        if (!files?.length) return `${made}It has no code yet: write it with \`files\`.`;
      } else id = await scriptFor(ctx, { script, container });
      const r = await withScript(ctx, () => S.scriptUpdate(formsJson, { script: id, edits, files, remove }));
      if (r.parentId) deps.scripts().note(r.parentId, r.id, r.title);
      return `${made}Changed the script “${r.title || r.id}” (script id ${r.id}): ${r.done.join('; ')}. Its files now: ${r.files.join(', ')}.${r.version ? ` What it held before is version ${r.version} in the script editor’s Project history.` : ''} It is saved and live for the next run. Only if the change needs a new permission or a new trigger does the person have to run it once in the script editor: say so then.`;
    }
  }
];

const people = [
  {
    id: 'search_contacts',
    title: 'Search Google Contacts',
    effect: 'read',
    description: 'Look people up in the person’s Google Contacts (name, emails, phones, organization): e.g. to find how to reach the people on a sheet. Every word of `query` must match; leave it empty to list everyone (up to 50).',
    input_schema: { type: 'object', properties: { query: { type: 'string' } } },
    async run({ query }) {
      const list = await contacts().find(String(query || ''));
      if (!list.length) return 'No one in Google Contacts matches that.';
      return list.map((c) => `- ${c.name || '(no name)'}${c.org ? ` · ${c.org}` : ''}${c.emails.length ? ` · ${c.emails.join(', ')}` : ''}${c.phones.length ? ` · ${c.phones.join(', ')}` : ''}`).join('\n');
    }
  }
];

module.exports = {
  owner: 'google',
  defaults: { tags: ['google'], source: 'connector:google' },
  /** Only what is connected is offered. */
  records() {
    let driveOn = false;
    let contactsOn = false;
    try {
      driveOn = !!google().status().signedIn;
    } catch {}
    try {
      contactsOn = contacts().connected();
    } catch {}
    return [...(driveOn ? [...drive, ...sheets, ...formTools, ...scriptTools] : []), ...(contactsOn ? people : [])];
  },
  _test: { sheetIdOf, fileIdOf, notChosen, target, setDeps: (o) => (deps = { ...deps, ...o }) }
};
