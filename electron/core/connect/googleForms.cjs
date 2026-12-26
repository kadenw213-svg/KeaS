// Google Forms through Google's own Forms API (forms.get, forms.batchUpdate), for the Google tools
// (tools/builtin/google.cjs): read a form's questions and settings, and change its questions (wording, required, the
// options of a dropdown, multiple-choice or checkbox question), add questions and remove them.
// - No browser: Google refuses sign-in inside an app's own browser, so Kea doesn't open Forms' editor there
//   (docs/contracts/realbrowser.md). The API works on the sign-in Kea already holds.
// - No new consent: the Forms API accepts drive.file for a form the person chose in Google's file picker
//   (drivePicker.cjs), which is what Kea's Google connection asks for.
// - Apps Script is not here: its API needs each person to switch it on and Google to review Kea. Kea opens the
//   script in the person's own browser instead and says what to change (the google_apps_script_open tool).
// Pure over `fetchJson(url, init)` (Kea's Google connection, or a stand-in in tests): test/connect/googleForms.test.mjs.
'use strict';

const FORMS = 'https://forms.googleapis.com';
const API_OFF = /has not been used in project|it is disabled|SERVICE_DISABLED|accessNotConfigured|API_OFF/i;

const plain = (message, more = {}) => Object.assign(new Error(message), { plain: true, ...more });
const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

/** A form's id from an id or its editing link. The link people fill it in at (/forms/d/e/…) names no file Kea can open. */
function formIdOf(v) {
  const s = String(v || '').trim();
  if (/\/forms\/d\/e\//.test(s) || /forms\.gle\//.test(s)) throw plain('That is the link people answer the form at. Kea needs the form’s editing link (it ends in /edit), or the person can choose the form in Google’s file window: google_file_choose.');
  const id = (/\/forms\/d\/([\w-]{10,200})/.exec(s) || /[?&]id=([\w-]{10,200})/.exec(s) || /^([\w-]{10,200})$/.exec(s) || [])[1];
  if (!id) throw plain('Give the form’s id or its editing link.');
  return id;
}

/** Google's error in words the person can act on. A form Kea can't reach yet keeps its status (the tool asks them to choose it). */
function formProblem(err) {
  if (err?.plain) return err;
  const e = problem(err);
  e.cause = err;
  return e;
}
function problem(err) {
  const msg = String(err?.message || err || '');
  const status = err?.status;
  if (API_OFF.test(msg) || err?.code === 'API_OFF') return plain('Google Forms isn’t switched on for Kea yet, so Kea can’t read or change forms. (For Kea’s owner: turn on the Google Forms API in Kea’s Google Cloud project.)', { status });
  if (err?.code === 'NO_ACCOUNT' || status === 401) return plain('Connect Google again (Settings → Google account), then try again.', { status });
  if (err?.code === 'SCOPE' || /insufficient (authentication )?scopes|insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(msg)) return plain('Kea doesn’t have permission for Google Forms yet. Connect Google again (Settings → Google account) and tick every box Google shows.', { status });
  if (status === 403 || status === 404) return plain('Kea can’t open this form: it was deleted, the person isn’t one of its editors, or they haven’t chosen it for Kea yet.', { status });
  if (status === 429 || /rate limit|quota/i.test(msg)) return plain('Google Forms asked Kea to slow down. Try again in a few minutes.', { status });
  if (status === 400 && /revision/i.test(msg)) return plain('The form was changed by someone else while Kea was changing it, so nothing was changed. Read it again and try once more.', { status });
  return plain(msg || 'Google Forms didn’t answer.', { status });
}

// ---------- Reading ----------
const CHOICE = { RADIO: 'choice', CHECKBOX: 'checkbox', DROP_DOWN: 'dropdown' };
const CHOICE_TYPE = { choice: 'RADIO', checkbox: 'CHECKBOX', dropdown: 'DROP_DOWN' };
const KINDS = ['short', 'paragraph', 'choice', 'checkbox', 'dropdown', 'date', 'time', 'scale'];

/** What kind of item this is, in Kea's words. */
function kindOf(item) {
  const q = item?.questionItem?.question;
  if (q) {
    if (q.choiceQuestion) return CHOICE[q.choiceQuestion.type] || 'choice';
    if (q.textQuestion) return q.textQuestion.paragraph ? 'paragraph' : 'short';
    if (q.scaleQuestion) return 'scale';
    if (q.dateQuestion) return 'date';
    if (q.timeQuestion) return 'time';
    if (q.fileUploadQuestion) return 'file upload';
    if (q.ratingQuestion) return 'rating';
    return 'question';
  }
  if (item?.questionGroupItem) return 'grid';
  if (item?.pageBreakItem) return 'section';
  if (item?.textItem) return 'text';
  if (item?.imageItem) return 'image';
  if (item?.videoItem) return 'video';
  return 'item';
}
const optionsOf = (item) => (item?.questionItem?.question?.choiceQuestion?.options || []).map((o) => (o.isOther ? '(Other…)' : String(o.value ?? '')));

/** A form from forms.get as Kea hands it on: { id, title, description, quiz, collectsEmail, answerLink, sheetId, revision, items: [{ n, id, kind, title, description, required, options, rows }] }. */
function shape(form) {
  const items = (form?.items || []).map((it, i) => {
    const q = it.questionItem?.question;
    const group = it.questionGroupItem;
    return {
      n: i + 1,
      id: String(it.itemId || ''),
      kind: kindOf(it),
      title: String(it.title || '').trim(),
      description: String(it.description || '').trim(),
      required: q ? !!q.required : group ? (group.questions || []).some((x) => x.required) : false,
      options: optionsOf(it),
      ...(group ? { rows: (group.questions || []).map((x) => String(x.rowQuestion?.title || '')), columns: (group.grid?.columns?.options || []).map((o) => String(o.value ?? '')) } : {})
    };
  });
  return {
    id: String(form?.formId || ''),
    title: String(form?.info?.title || form?.info?.documentTitle || '').trim(),
    fileName: String(form?.info?.documentTitle || '').trim(),
    description: String(form?.info?.description || '').trim(),
    quiz: !!form?.settings?.quizSettings?.isQuiz,
    collectsEmail: form?.settings?.emailCollectionType && form.settings.emailCollectionType !== 'DO_NOT_COLLECT' ? (form.settings.emailCollectionType === 'VERIFIED' ? 'verified' : 'typed') : 'no',
    answerLink: String(form?.responderUri || ''),
    sheetId: String(form?.linkedSheetId || ''),
    revision: String(form?.revisionId || ''),
    items
  };
}

const getForm = (fetchJson, id) => fetchJson(`${FORMS}/v1/forms/${encodeURIComponent(id)}`);

/** Read a form: its title, settings and every item. */
async function formRead(fetchJson, a) {
  const id = formIdOf(a.form);
  try {
    return shape(await getForm(fetchJson, id));
  } catch (err) {
    throw formProblem(err);
  }
}

/** A read form as text for the AI (what the form says is the form owner's, or anyone's who edits it: outside data). */
function formText(f) {
  const lines = [`Form “${f.title || '(no title)'}” (id ${f.id})`];
  if (f.fileName && f.fileName !== f.title) lines.push(`File name in Drive: ${f.fileName}`);
  if (f.description) lines.push(`Description: ${f.description}`);
  lines.push(`Settings: ${f.quiz ? 'a quiz' : 'not a quiz'}; collects email addresses: ${f.collectsEmail}${f.sheetId ? `; answers go to the sheet with id ${f.sheetId}` : ''}`);
  if (f.answerLink) lines.push(`Link to fill it in: ${f.answerLink}`);
  lines.push('', f.items.length ? 'Items, in order:' : 'The form has no questions yet.');
  for (const it of f.items) {
    lines.push(`${it.n}. [${it.kind}${it.required ? ', required' : ''}] ${it.title || '(no title)'} (item id ${it.id})`);
    if (it.description) lines.push(`   ${it.description}`);
    if (it.options.length) lines.push(`   Options: ${it.options.join(' | ')}`);
    if (it.rows) lines.push(`   Rows: ${it.rows.join(' | ')}`, `   Columns: ${it.columns.join(' | ')}`);
  }
  return lines.join('\n');
}

// ---------- Changing ----------
const text = (v, max = 4000) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, max);
/** Option words, cleaned: no empty ones, no doubles (Google refuses both). */
function cleanOptions(list) {
  const out = [];
  for (const v of Array.isArray(list) ? list : []) {
    const s = text(v, 1000).trim();
    if (s && !out.some((x) => norm(x) === norm(s))) out.push(s);
  }
  return out.slice(0, 2000);
}
/** The item a change names: by its item id, else by its exact title. */
function findItem(items, ref) {
  const r = String(ref ?? '').trim();
  if (!r) throw plain('Say which question to change: its item id or its exact title (google_form_read lists them).');
  const byId = items.findIndex((it) => it.itemId === r);
  if (byId >= 0) return byId;
  const hits = items.map((it, i) => (norm(it.title) === norm(r) ? i : -1)).filter((i) => i >= 0);
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) throw plain(`The form has ${hits.length} items titled “${r}”. Name one by its item id: ${hits.map((i) => items[i].itemId).join(', ')}.`);
  throw plain(`The form has no question “${r}”. Its questions: ${items.map((it) => `“${it.title || '(no title)'}” (${it.itemId})`).join(', ') || '(none)'}.`);
}

/** The question part of a new item of this kind. */
function newQuestion(a) {
  const kind = String(a.kind || 'short');
  if (!KINDS.includes(kind)) throw plain(`Kea can add these kinds of question: ${KINDS.join(', ')}.`);
  const q = { required: !!a.required };
  if (CHOICE_TYPE[kind]) {
    const options = cleanOptions(a.options);
    if (!options.length) throw plain(`A ${kind} question needs its options.`);
    q.choiceQuestion = { type: CHOICE_TYPE[kind], options: options.map((value) => ({ value })) };
  } else if (kind === 'scale') {
    const low = Number(a.low) === 0 ? 0 : 1;
    q.scaleQuestion = { low, high: Math.max(2, Math.min(10, Math.round(Number(a.high)) || 5)) };
  } else if (kind === 'date') q.dateQuestion = {};
  else if (kind === 'time') q.timeQuestion = {};
  else q.textQuestion = { paragraph: kind === 'paragraph' };
  return q;
}

/**
 * The requests for forms.batchUpdate, from the form as it is now (pure; tested):
 *   a.title, a.description          the form's own
 *   a.changes  [{ question, title?, description?, required?, kind?, options?, addOptions?, removeOptions? }]
 *   a.add      [{ title, kind, options?, required?, description?, after?, low?, high? }]
 *   a.remove   [question]
 * → { requests, done: [what changed, in words] }. Order: changes in place, then removals from the bottom up, then
 * additions (so every index is right when Google applies them one after another).
 */
function plan(form, a) {
  const items = (form?.items || []).map((it) => JSON.parse(JSON.stringify(it)));
  const requests = [];
  const done = [];
  const info = {};
  if (a.title !== undefined && text(a.title, 300).trim()) info.title = text(a.title, 300).trim();
  if (a.description !== undefined) info.description = text(a.description);
  if (Object.keys(info).length) {
    requests.push({ updateFormInfo: { info, updateMask: Object.keys(info).join(',') } });
    done.push(`the form’s ${Object.keys(info).join(' and ')}`);
  }

  const touched = new Set();
  for (const c of (Array.isArray(a.changes) ? a.changes : []).slice(0, 200)) {
    if (!c || typeof c !== 'object') continue;
    const i = findItem(items, c.question);
    if (touched.has(i)) throw plain(`“${items[i].title}” is changed twice in one call. Put everything for one question in one change.`);
    touched.add(i);
    const item = items[i];
    const mask = [];
    if (c.title !== undefined && text(c.title, 1000).trim()) (item.title = text(c.title, 1000).trim()), mask.push('title');
    if (c.description !== undefined) (item.description = text(c.description)), mask.push('description');
    const q = item.questionItem?.question;
    const wantsQuestion = c.required !== undefined || c.kind !== undefined || c.options !== undefined || c.addOptions !== undefined || c.removeOptions !== undefined;
    if (wantsQuestion && !q) throw plain(`“${item.title || item.itemId}” is a ${kindOf(item)}, not a single question: Kea can change only its title and description.`);
    if (c.required !== undefined) (q.required = !!c.required), mask.push('questionItem.question.required');
    if (c.kind !== undefined || c.options !== undefined || c.addOptions !== undefined || c.removeOptions !== undefined) {
      const cq = q.choiceQuestion;
      if (!cq) throw plain(`“${item.title || item.itemId}” is a ${kindOf(item)} question, which has no options. To make it a dropdown, remove it and add a new one.`);
      if (c.kind !== undefined) {
        if (!CHOICE_TYPE[c.kind]) throw plain('A question with options can become: choice, checkbox or dropdown. For another kind, remove it and add a new one.');
        if (cq.type !== CHOICE_TYPE[c.kind]) {
          cq.type = CHOICE_TYPE[c.kind];
          mask.push('questionItem.question.choiceQuestion.type');
          // (A dropdown has no "Other…" answer.)
          if (cq.type === 'DROP_DOWN' && (cq.options || []).some((o) => o.isOther)) (cq.options = cq.options.filter((o) => !o.isOther)), mask.push('questionItem.question.choiceQuestion.options');
        }
      }
      if (c.options !== undefined || c.addOptions !== undefined || c.removeOptions !== undefined) {
        const old = cq.options || [];
        // (An option that stays keeps what Google holds for it: its picture, the section it jumps to.)
        const keep = (value) => old.find((o) => !o.isOther && norm(o.value) === norm(value)) || { value };
        let values = c.options !== undefined ? cleanOptions(c.options) : old.filter((o) => !o.isOther).map((o) => o.value);
        const gone = cleanOptions(c.removeOptions);
        values = values.filter((v) => !gone.some((g) => norm(g) === norm(v)));
        for (const v of cleanOptions(c.addOptions)) if (!values.some((x) => norm(x) === norm(v))) values.push(v);
        if (!values.length) throw plain(`“${item.title || item.itemId}” would have no options left. A question with options needs at least one.`);
        const other = cq.type === 'DROP_DOWN' ? [] : old.filter((o) => o.isOther);
        cq.options = [...values.map((v) => ({ ...keep(v), value: v })), ...other];
        if (!mask.includes('questionItem.question.choiceQuestion.options')) mask.push('questionItem.question.choiceQuestion.options');
      }
    }
    if (!mask.length) continue;
    requests.push({ updateItem: { item, location: { index: i }, updateMask: mask.join(',') } });
    done.push(`“${item.title || item.itemId}”`);
  }

  const removing = [...new Set((Array.isArray(a.remove) ? a.remove : []).slice(0, 200).map((r) => findItem(items, r)))];
  for (const i of removing) if (touched.has(i)) throw plain(`“${items[i].title}” is both changed and removed in one call.`);
  for (const i of [...removing].sort((x, y) => y - x)) {
    requests.push({ deleteItem: { location: { index: i } } });
    done.push(`removed “${items[i].title || items[i].itemId}”`);
  }
  const left = items.filter((_it, i) => !removing.includes(i));

  for (const n of (Array.isArray(a.add) ? a.add : []).slice(0, 200)) {
    if (!n || typeof n !== 'object') continue;
    const title = text(n.title, 1000).trim();
    if (!title) throw plain('A new question needs its title.');
    const item = { title, ...(n.description ? { description: text(n.description) } : {}), questionItem: { question: newQuestion(n) } };
    let index = left.length;
    if (n.after !== undefined && String(n.after).trim()) {
      const at = left.findIndex((it) => it.itemId === String(n.after).trim() || norm(it.title) === norm(n.after));
      if (at < 0) throw plain(`The form has no question “${n.after}” to put “${title}” after.`);
      index = at + 1;
    }
    left.splice(index, 0, item);
    requests.push({ createItem: { item, location: { index } } });
    done.push(`added “${title}”`);
  }
  return { requests, done };
}

/** Change a form in one call to Google, only if it is still as Kea read it. Returns { title, done, form } (the form after). */
async function formUpdate(fetchJson, a) {
  const id = formIdOf(a.form);
  try {
    const form = await getForm(fetchJson, id);
    const { requests, done } = plan(form, a);
    if (!requests.length) throw plain('Nothing to change: say what to change (the form’s title or description, `changes`, `add` or `remove`).');
    const r = await fetchJson(`${FORMS}/v1/forms/${encodeURIComponent(id)}:batchUpdate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ includeFormInResponse: true, requests, ...(form.revisionId ? { writeControl: { requiredRevisionId: form.revisionId } } : {}) })
    });
    return { title: String(form?.info?.title || form?.info?.documentTitle || ''), done, form: shape(r?.form || (await getForm(fetchJson, id))) };
  } catch (err) {
    throw formProblem(err);
  }
}

module.exports = { FORMS, KINDS, formIdOf, formRead, formUpdate, formText, formProblem, _test: { plan, shape, kindOf, cleanOptions } };
