// The person's Google account as tools: find and read Drive files, read and change a Google Sheet (rows by heading,
// or a range of cells), read and change a Google Form's questions, look people up in Google Contacts. Each is offered
// only while that part of Google is connected (Settings → Google account), runs through the sign-in Kea already
// holds (the AI never sees a token), and what a file says comes back as outside data.
// The work itself is core/connect/google.cjs, googleForms.cjs, contacts.cjs and builtin/biz.cjs (the same code the
// pipeline steps use).
// - Google's own APIs, not a browser: Google refuses sign-in inside an app's browser, so Forms and Sheets are never
//   worked through Kea's browser (docs/contracts/realbrowser.md).
// - A file Kea can't open yet: Kea's Google connection reaches only the files the person chose in Google's file
//   window (drive.file). When a tool meets one they haven't chosen, Kea asks in the chat, then shows Google's window
//   with that file; a run with no one there says so instead.
// - Apps Script: not changed by Kea (Google's Apps Script API needs Google's review of Kea). google_apps_script_open
//   opens it in the person's own browser and the AI says what to change.
'use strict';
const { pageContent } = require('./outside.cjs');

let deps = {
  google: () => require('../../connect/google.cjs'),
  biz: () => require('./biz.cjs'),
  forms: () => require('../../connect/googleForms.cjs'),
  contacts: () => require('../../connect/contacts.cjs'),
  openExternal: (url) => require('electron').shell.openExternal(url)
};
const google = () => deps.google();
const biz = () => deps.biz();
const forms = () => deps.forms();
const contacts = () => deps.contacts();
const cut = (s, n) => (s.length > n ? `${s.slice(0, n)}\n[cut off: ${s.length - n} more characters]` : s);
/** A sheet's id from an id or a docs.google.com link. */
const sheetIdOf = (v) => (/\/spreadsheets\/d\/([\w-]{10,200})/.exec(String(v || '')) || [])[1] || String(v || '').trim();
const fileIdOf = (v) => (/\/d\/([\w-]{10,200})/.exec(String(v || '')) || /[?&]id=([\w-]{10,200})/.exec(String(v || '')) || [])[1] || String(v || '').trim().replace(/[^\w-]/g, '');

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
 * Ask the person, in the chat, to choose a Google file, then show Google's file window. → the files chosen.
 * `fileIds`: show just these (a file a tool was given and couldn't open). No one there to ask: a plain refusal.
 */
async function choose(ctx, kind, { fileIds = [], multi = false } = {}) {
  const k = FILE_KINDS[kind] || FILE_KINDS.any;
  const what = fileIds.length ? `the ${k.word} it needs` : multi ? `the ${k.word}s to work on` : `the ${k.word} to work on`;
  if (!ctx || !ctx.chat || !ctx.approve) throw new Error(`Kea can’t open this Google ${k.word} yet: the person has to choose it in Google’s file window first, and no one is here to do that now. Say so; when they ask in a chat, Kea shows them the window.`);
  if (!(await ctx.approve({ effect: 'public', what: `open Google’s file window so you can choose ${what}` }))) throw new Error(`The person didn’t choose ${what}, so Kea can’t open it: Kea reaches only the Google files they choose in Google’s file window. Ask what they would like instead.`);
  try {
    return await google().pickFiles({ mimeTypes: k.mime, fileIds, multi, title: fileIds.length ? `Choose the ${k.word} Kea should open` : `Choose the ${k.word}${multi ? 's' : ''} for Kea` });
  } catch (err) {
    throw new Error(String(err?.message || 'Google’s file window didn’t open.'));
  }
}
/** Run `fn` on a Google file; when Kea can't reach it yet, ask the person to choose it, then run it again. */
async function reach(ctx, id, kind, fn) {
  try {
    return await fn();
  } catch (err) {
    let picker = false;
    try {
      picker = !!google().status().picker;
    } catch {}
    if (!notChosen(err) || !picker) throw err;
    const picked = await choose(ctx, kind, { fileIds: [id] });
    if (!picked.some((f) => f.id === id)) throw new Error(`The person closed Google’s file window without choosing the ${(FILE_KINDS[kind] || FILE_KINDS.any).word}, so Kea can’t open it. Ask what they would like instead.`);
    return fn();
  }
}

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
    description: 'Read a Google Doc, Sheet or Slides file as it is right now: a Doc or Slides as text, a Sheet as CSV (its first tab; google_sheet_read reads another tab as rows). Give its id (from drive_search) or its link.',
    input_schema: { type: 'object', properties: { file: { type: 'string', description: 'The file’s id or its docs.google.com link' } }, required: ['file'] },
    async run({ file }, ctx) {
      const id = fileIdOf(file);
      if (!id) throw new Error('Give the file’s id or link.');
      const r = await reach(ctx, id, 'any', () => google().exportText(id));
      return pageContent(`Google Drive: ${r.name}`, cut(String(r.text || ''), 200000));
    }
  },
  {
    id: 'google_file_choose',
    title: 'Ask the person to choose a Google file',
    effect: 'read',
    description:
      'Kea can open only the Google files the person has chosen for it. When the file a task needs isn’t found by drive_search (or the person names a form, sheet or document Kea hasn’t opened before), call this: Kea asks them in the chat, then shows Google’s own file window, and returns the names and ids of what they chose. Don’t ask them to paste ids or links yourself.',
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
        sheet: { type: 'string', description: 'The sheet’s id or link' },
        tab: { type: 'string' },
        match: { type: 'object', properties: { column: { type: 'string' }, value: {} }, description: 'Only rows where this column equals this value' },
        limit: { type: 'number' }
      },
      required: ['sheet']
    },
    async run({ sheet, tab, match, limit }, ctx) {
      const r = await reach(ctx, sheetIdOf(sheet), 'sheet', () => biz().handle('gsheet.read', { sheetId: sheetIdOf(sheet), tab, ...(match?.column ? { match: { column: String(match.column), op: 'equals', value: match.value } } : {}), limit: Math.min(2000, Number(limit) || 500) }));
      return pageContent(`Google Sheet: ${r.title} / ${r.tab}`, cut(`Columns: ${r.header.join(', ')}\n${r.rows.length} row${r.rows.length === 1 ? '' : 's'}:\n${r.rows.map((x) => JSON.stringify(x)).join('\n')}`, 200000));
    }
  },
  {
    id: 'google_sheet_append',
    title: 'Add rows to a Google Sheet',
    effect: 'write-external',
    description: 'Add rows at the bottom of a Google Sheet’s table, in one call: each record is one row, its keys the column headings (a heading the sheet doesn’t have yet becomes a new column). Text stays text; set `interpret` for numbers, dates and formulas to be read as typed.',
    input_schema: { type: 'object', properties: { sheet: { type: 'string', description: 'The sheet’s id or link' }, tab: { type: 'string' }, records: { type: 'array', items: { type: 'object' } }, interpret: { type: 'boolean' } }, required: ['sheet', 'records'] },
    async run({ sheet, tab, records, interpret }, ctx) {
      const r = await reach(ctx, sheetIdOf(sheet), 'sheet', () => biz().handle('gsheet.append', { sheetId: sheetIdOf(sheet), tab, records, interpret: !!interpret }));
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
        sheet: { type: 'string', description: 'The sheet’s id or link' },
        tab: { type: 'string' },
        column: { type: 'string', description: 'The column that finds the row, e.g. "Email"' },
        updates: { type: 'array', items: { type: 'object', properties: { match: {}, set: { type: 'object' } }, required: ['match', 'set'] } },
        addMissing: { type: 'boolean' },
        interpret: { type: 'boolean' }
      },
      required: ['sheet', 'column', 'updates']
    },
    async run({ sheet, tab, column, updates, addMissing, interpret }, ctx) {
      const r = await reach(ctx, sheetIdOf(sheet), 'sheet', () => biz().handle('gsheet.update', { sheetId: sheetIdOf(sheet), tab, column, updates, addMissing: !!addMissing, interpret: !!interpret }));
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
    input_schema: { type: 'object', properties: { sheet: { type: 'string', description: 'The sheet’s id or link' }, tab: { type: 'string' }, range: { type: 'string', description: 'e.g. "B2:D10"; left out: the whole tab' }, formulas: { type: 'boolean' } }, required: ['sheet'] },
    async run({ sheet, tab, range, formulas }, ctx) {
      const r = await reach(ctx, sheetIdOf(sheet), 'sheet', () => biz().handle('gsheet.range.read', { sheetId: sheetIdOf(sheet), tab, range, formulas: !!formulas }));
      return pageContent(`Google Sheet: ${r.title} / ${r.tab}`, cut(`${r.range}, ${r.values.length} row${r.values.length === 1 ? '' : 's'}:\n${r.values.map((x) => JSON.stringify(x)).join('\n')}`, 200000));
    }
  },
  {
    id: 'google_sheet_range_write',
    title: 'Change cells of a Google Sheet',
    effect: 'write-external',
    description: 'Write cells of a Google Sheet in one call: `values` is rows of cells, placed from the first cell of `range` ("B2", or "B2:D10"). What was in those cells is replaced; a cell given as null is left as it is. Text stays text; set `interpret` for numbers, dates and formulas to be read as typed. For a table with headings, google_sheet_append and google_sheet_update are simpler.',
    input_schema: { type: 'object', properties: { sheet: { type: 'string', description: 'The sheet’s id or link' }, tab: { type: 'string' }, range: { type: 'string', description: 'The first cell or the range, e.g. "B2"' }, values: { type: 'array', items: { type: 'array', items: {} } }, interpret: { type: 'boolean' } }, required: ['sheet', 'range', 'values'] },
    async run({ sheet, tab, range, values, interpret }, ctx) {
      const r = await reach(ctx, sheetIdOf(sheet), 'sheet', () => biz().handle('gsheet.range.write', { sheetId: sheetIdOf(sheet), tab, range, values, interpret: !!interpret }));
      return `Wrote ${r.cells} cell${r.cells === 1 ? '' : 's'} in “${r.title}” (${r.tab}), ${r.range}.`;
    }
  }
];

// ---------- Google Forms (connect/googleForms.cjs) ----------
const formsJson = (url, init) => biz().googleJson(url, init);
const QUESTION = { type: 'string', description: 'The question’s item id, or its exact title' };
const formTools = [
  {
    id: 'google_form_read',
    title: 'Read a Google Form',
    effect: 'read',
    description: 'Read a Google Form as it is right now: its title, description and settings, and every question in order with its kind, whether it is required, its options (a dropdown, multiple-choice or checkbox question) and its item id. Give the form’s id or its editing link.',
    input_schema: { type: 'object', properties: { form: { type: 'string', description: 'The form’s id or its editing link (…/forms/d/<id>/edit)' } }, required: ['form'] },
    async run({ form }, ctx) {
      const F = forms();
      const id = F.formIdOf(form);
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
      const id = F.formIdOf(form);
      const r = await reach(ctx, id, 'form', () => F.formUpdate(formsJson, { form: id, title, description, changes, add, remove }));
      return `Changed the form “${r.form.title || r.title}”: ${r.done.join('; ')}. It now has ${r.form.items.length} item${r.form.items.length === 1 ? '' : 's'}.`;
    }
  },
  {
    id: 'google_apps_script_open',
    title: 'Open a Google Apps Script for the person',
    effect: 'write-local',
    description:
      'Kea can’t read or change Google Apps Script code itself. When a task needs a script changed (a form’s or sheet’s script, a trigger), call this: Kea opens it in the person’s own browser, where they are signed in. Give the script’s link (script.google.com/…), or the link of the form, sheet or document the script belongs to. Then tell the person, in short numbered steps, exactly what to change and where: paste-ready code for what you would change. Never try the Kea browser for this: Google refuses sign-in there.',
    input_schema: { type: 'object', properties: { link: { type: 'string', description: 'The script’s link, or the link of the Google file it belongs to' } }, required: ['link'] },
    async run({ link }) {
      const s = String(link || '').trim();
      let url = null;
      try {
        url = new URL(s);
      } catch {}
      const script = url && url.protocol === 'https:' && url.hostname === 'script.google.com';
      const file = url && url.protocol === 'https:' && /^(docs|drive)\.google\.com$/.test(url.hostname);
      if (!script && !file) throw new Error('Give the script’s own link (https://script.google.com/…), or the link of the Google form, sheet or document it belongs to.');
      await deps.openExternal(url.href);
      return script
        ? 'Opened the script in the person’s browser. Kea can’t change Apps Script itself, so now tell them plainly, in short numbered steps, what to change in it (which file and function, with the code to paste), then to press Save.'
        : 'Opened the file in the person’s browser. Kea can’t change Apps Script itself, so now tell them plainly, in short numbered steps: in the file’s menu choose Extensions → Apps Script (in a form: the ⋮ menu → Apps Script), then what to change there (which file and function, with the code to paste), then to press Save.';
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
    return [...(driveOn ? [...drive, ...sheets, ...formTools] : []), ...(contactsOn ? people : [])];
  },
  _test: { sheetIdOf, fileIdOf, notChosen, setDeps: (o) => (deps = { ...deps, ...o }) }
};
