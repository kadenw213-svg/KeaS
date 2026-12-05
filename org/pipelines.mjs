// Organization pipelines (KeaS 0.11, Kea's Pipelines P5 org part): Kea's automations that belong to an organization.
// Mounted by mountOrg (./index.mjs), so the KeaS server (self-hosted organizations) and KeaC (hosted organizations,
// vendored) serve the same routes. Pipelines always RUN in Kea on a PC; this server only keeps who may do what, which
// PCs run them, the triggers it answers, the queue with leases, assigned checkpoints and notices.
//
// - Abilities (./roles.mjs): pipelines.view, .run, .edit, .runner and .notify, organization-wide only.
// - A pipeline saved in one of the organization's shared folders belongs to the organization: every save of a .keaflow
//   file is read here (onFileSaved) for its steps and the saved connections it uses.
// - Credential safety: a pipeline that uses a saved connection (a key, a secret address, the runner's Gmail or Google
//   account, a provider key) only runs a version someone with pipelines.runner approved. A save by someone without it
//   leaves the approved version in place; its events wait, and the runner holders are told who changed what.
// - Runner PCs: one main and one backup. The backup gets events only while the main has been quiet for
//   backupAfterMin minutes (10 by default), the same takeover as a person's PCs (KeaC server/pipelines.mjs).
// - Triggers: webhooks (POST /h/o<id>/<secret>), Kea forms (/f/o<id>) and organization events (emitEvent, beside the
//   engine's audit() calls; never payroll). Each queues for the organization's runner PCs.
// - Notify a person or role (pipelines.notify): a Kea notification and, if asked, a to-do. Plain text, rate limited.
// - Assigned checkpoints: a run waits for a person or role, with a deadline and a fallback (remind, another person, or
//   reject). They see it in their notifications and to-do box and decide in their own Kea.
//
// Routes (GET and POST only, so Kea's org bridge can pass them): /v1/orgs/:id/pipelines[/…], listed in mountPipelines.
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { checkNoPayroll, payrollKey, PAYROLL_MESSAGE } from './payroll.mjs';

export const PIPELINE_DEFAULTS = {
  backupAfterMin: 10,
  leaseMs: 5 * 60_000,
  waitMs: 25_000,
  maxAttempts: 3,
  bodyBytes: 256 * 1024,
  maxQueued: 500,
  expireMs: 7 * 86400_000,
  perTriggerHour: 60,
  perIpMinute: 120,
  formPerIpHour: 10,
  maxTriggers: 200,
  notifyPerOrgHour: 30,
  notifyPerPersonHour: 10,
  maxRecipients: 200,
  maxFlowBytes: 2 * 1024 * 1024,
  keepRunsMs: 90 * 86400_000,
};

// ---------- What a pipeline file uses ----------
/** Step types that use something saved on the runner PC (its Google or Gmail sign-in, a provider key). */
export const CREDENTIAL_TYPES = new Set(['email', 'gen-voice', 'gen-music', 'gen-sfx', 'gen-image', 'gen-video', 'gen-avatar', 'ideas-youtube',
  'gsheet', 'gform', 'gsheet-add', 'gsheet-read', 'gsheet-update', 'chat-slack', 'chat-discord', 'chat-teams', 'hookout']);
const sha = (s) => createHash('sha256').update(s).digest('hex');
const stable = (v) => (v && typeof v === 'object' ? (Array.isArray(v) ? `[${v.map(stable).join(',')}]` : `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`) : JSON.stringify(v ?? null));
/**
 * A .keaflow file's steps and saved connections: { name, nodes: [{ id, type, title, sig }], connections: [names] }, or
 * null when it isn't a pipeline.
 */
export function analyzeFlow(text) {
  let f;
  try { f = JSON.parse(String(text).replace(/^﻿/, '')); } catch { return null; }
  if (!f || typeof f !== 'object' || !Array.isArray(f.nodes)) return null;
  const nodes = [];
  const connections = new Set();
  for (const n of f.nodes.slice(0, 2000)) {
    if (!n || typeof n !== 'object') continue;
    const c = n.config && typeof n.config === 'object' ? n.config : {};
    const type = String(n.type || '').slice(0, 60);
    const title = String(n.title || type).replace(/[\x00-\x1f]/g, ' ').slice(0, 120);
    nodes.push({ id: String(n.id ?? '').slice(0, 80), type, title, sig: sha(stable({ type, title, config: c })).slice(0, 16) });
    for (const k of ['connection', 'credential']) if (typeof c[k] === 'string' && c[k].trim()) connections.add(c[k].trim().slice(0, 80));
    if (CREDENTIAL_TYPES.has(type)) connections.add(typeof c.connection === 'string' && c.connection.trim() ? c.connection.trim().slice(0, 80) : `${title} (this PC’s sign-in)`);
  }
  return { name: String(f.name || '').slice(0, 120), nodes, connections: [...connections].sort() };
}
/** What changed between two node lists: [{ what: added | removed | changed, title, type }]. */
export function flowChanges(before, after) {
  const b = new Map((before || []).map((n) => [n.id, n]));
  const a = new Map((after || []).map((n) => [n.id, n]));
  const out = [];
  for (const [id, n] of a) { const o = b.get(id); if (!o) out.push({ what: 'added', title: n.title, type: n.type }); else if (o.sig !== n.sig) out.push({ what: 'changed', title: n.title, type: n.type }); }
  for (const [id, n] of b) if (!a.has(id)) out.push({ what: 'removed', title: n.title, type: n.type });
  return out.slice(0, 200);
}

// ---------- Organization events (never payroll) ----------
/** The events a pipeline can start on, with how Kea names them. */
export const ORG_EVENTS = {
  'member.joined': 'Someone joined the organization',
  'member.left': 'Someone left or was removed',
  'role.changed': 'Someone’s roles changed',
  'file.added': 'A document was added to a shared folder',
  'schedule.published': 'A schedule was published',
  'swap.offered': 'A shift was offered for swapping',
  'timeoff.requested': 'Someone asked for time off',
  'form.created': 'An availability form was made',
  'cert.added': 'A certification was added',
  'class.assigned': 'A class was assigned',
};
const PAYROLL_KIND = /pay|punch|timecard|rate|stub|wage|salary|tax|bank|ssn/i;
/** An event's details, kept to plain short values and with anything payroll-shaped dropped. */
export function cleanEventData(d) {
  const out = {};
  for (const [k, v] of Object.entries(d && typeof d === 'object' ? d : {}).slice(0, 30)) {
    if (payrollKey(k) || PAYROLL_KIND.test(k)) continue;
    if (v == null || typeof v === 'boolean' || typeof v === 'number') out[k] = v ?? null;
    else if (typeof v === 'string') out[k] = v.replace(/[\x00-\x08\x0b-\x1f]/g, '').slice(0, 300);
    else if (Array.isArray(v)) out[k] = v.slice(0, 30).filter((x) => typeof x === 'string' || typeof x === 'number').map((x) => (typeof x === 'string' ? x.slice(0, 120) : x));
  }
  try { checkNoPayroll(out, () => { throw new Error('payroll'); }, () => { throw new Error('payroll'); }); } catch { return null; }
  return out;
}

// ---------- Plain text ----------
/** Notices and to-dos are plain text: control characters and markup-looking tags go, lengths are capped. */
export const plainText = (v, max) => String(v ?? '').replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').replace(/<[^>]{0,200}>/g, '').trim().slice(0, max);

// ---------- Kea forms and webhook bodies (the same shapes as KeaC server/pipelines.mjs) ----------
export const FORM_KINDS = ['text', 'longtext', 'number', 'date', 'choice', 'yesno', 'email'];
export function cleanForm(c = {}) {
  const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const fields = [];
  for (const f of Array.isArray(c.fields) ? c.fields.slice(0, 30) : []) {
    const label = str(f?.label, 80);
    if (!label || fields.some((x) => x.label === label)) continue;
    const kind = FORM_KINDS.includes(f?.kind) ? f.kind : 'text';
    const options = kind === 'choice' ? (Array.isArray(f.options) ? f.options : []).map((o) => str(o, 80)).filter(Boolean).slice(0, 30) : undefined;
    fields.push({ label, kind: kind === 'choice' && !options.length ? 'text' : kind, required: !!f?.required, ...(kind === 'choice' && options.length ? { options } : {}) });
  }
  return { title: str(c.title, 120), intro: str(c.intro, 1000), thanks: str(c.thanks, 1000), fields };
}
export function checkAnswers(form, values) {
  const answers = Object.create(null), problems = [];
  for (const f of form.fields) {
    let v = values[f.label];
    if (Array.isArray(v)) v = v[0];
    v = v == null ? '' : String(v).slice(0, f.kind === 'longtext' ? 10_000 : 1000);
    if (f.kind === 'yesno') { answers[f.label] = v === 'yes' || v === 'on' || v === 'true'; continue; }
    v = v.trim();
    if (!v) { if (f.required) problems.push(`Fill in “${f.label}”.`); answers[f.label] = ''; continue; }
    if (f.kind === 'number' && !Number.isFinite(Number(v))) problems.push(`“${f.label}” should be a number.`);
    else if (f.kind === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(v)) problems.push(`“${f.label}” should be a date.`);
    else if (f.kind === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) problems.push(`“${f.label}” should be an email address.`);
    else if (f.kind === 'choice' && f.options && !f.options.includes(v)) problems.push(`Choose one of the answers for “${f.label}”.`);
    answers[f.label] = f.kind === 'number' && Number.isFinite(Number(v)) ? Number(v) : v;
  }
  return problems.length ? { problems } : { answers };
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const PAGE_CSS = `:root{color-scheme:light dark;--bg:#f7f7f8;--fg:#1f1f1f;--muted:#5f6368;--card:#fff;--line:#dadce0;--accent:#0b57d0;--accent-fg:#fff;--bad:#b3261e}
@media (prefers-color-scheme:dark){:root{--bg:#131314;--fg:#e3e3e3;--muted:#9aa0a6;--card:#1e1f20;--line:#3c4043;--accent:#a8c7fa;--accent-fg:#062e6f;--bad:#f2b8b5}}
*{box-sizing:border-box}body{margin:0;font-family:"Segoe UI",system-ui,sans-serif;background:var(--bg);color:var(--fg);display:flex;justify-content:center;padding:32px 16px}
main{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:28px;width:100%;max-width:560px}h1{font-size:22px;font-weight:600;margin:0 0 8px}
p{color:var(--muted);line-height:1.5;margin:0 0 16px;white-space:pre-wrap}.f{display:flex;flex-direction:column;gap:6px;margin:0 0 18px}label{font-weight:600;font-size:14px}.req{color:var(--bad)}
input,textarea,select{font:inherit;color:inherit;background:transparent;border:1px solid var(--line);border-radius:8px;padding:10px 12px;width:100%}textarea{min-height:110px}
.chk{flex-direction:row;align-items:center;gap:10px}.chk input{width:20px;height:20px}button{font:inherit;font-weight:600;background:var(--accent);color:var(--accent-fg);border:0;border-radius:20px;padding:10px 22px}
input:focus-visible,textarea:focus-visible,select:focus-visible,button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.err{border:1px solid var(--bad);color:var(--bad);border-radius:8px;padding:10px 12px;margin:0 0 16px}.hp{position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden}.foot{font-size:12px}`;
const page = (title, inner) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>${PAGE_CSS}</style><main>${inner}</main></html>`;
export function formPage(form, { values = {}, problems = [], closed = false, org = '' } = {}) {
  const title = form.title || 'Form';
  if (closed) return page(title, `<h1>${esc(title)}</h1><p>This form isn’t taking answers right now.</p>`);
  const fieldHtml = form.fields.map((f, i) => {
    const id = `f${i}`, name = esc(f.label), v = values[f.label] ?? '';
    const req = f.required ? ' required aria-required="true"' : '';
    const star = f.required ? ' <span class="req" aria-hidden="true">*</span>' : '';
    if (f.kind === 'yesno') return `<div class="f chk"><input type="checkbox" id="${id}" name="${name}" value="yes"${v === true || v === 'yes' ? ' checked' : ''}><label for="${id}">${esc(f.label)}</label></div>`;
    if (f.kind === 'longtext') return `<div class="f"><label for="${id}">${esc(f.label)}${star}</label><textarea id="${id}" name="${name}"${req} maxlength="10000">${esc(v)}</textarea></div>`;
    if (f.kind === 'choice') return `<div class="f"><label for="${id}">${esc(f.label)}${star}</label><select id="${id}" name="${name}"${req}><option value="">Choose…</option>${(f.options || []).map((o) => `<option${o === v ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select></div>`;
    const type = { number: 'number', date: 'date', email: 'email' }[f.kind] || 'text';
    return `<div class="f"><label for="${id}">${esc(f.label)}${star}</label><input type="${type}" id="${id}" name="${name}" value="${esc(v)}"${req}${type === 'number' ? ' step="any"' : ''} maxlength="1000"></div>`;
  }).join('');
  const err = problems.length ? `<div class="err" role="alert"><strong>Please check your answers.</strong><ul>${problems.map((p) => `<li>${esc(p)}</li>`).join('')}</ul></div>` : '';
  return page(title, `<h1>${esc(title)}</h1>${form.intro ? `<p>${esc(form.intro)}</p>` : ''}${err}<form method="post" novalidate>${fieldHtml}
<div class="hp" aria-hidden="true"><label for="hp">Leave this empty</label><input type="text" id="hp" name="kea_hp" tabindex="-1" autocomplete="off"></div>
<button type="submit">Send</button></form><p class="foot">Made with Kea. Your answers go to ${org ? esc(org) : 'the organization that made this form'}.</p>`);
}
const thanksPage = (form) => page(form.title || 'Thank you', `<h1>${esc(form.title || 'Thank you')}</h1><p role="status">${esc(form.thanks || 'Thank you. Your answers were sent.')}</p>`);
function parseBody(raw, type) {
  const t = String(type || '').split(';')[0].trim().toLowerCase();
  const text = raw.toString('utf8');
  if (!raw.length) return { body: null };
  if (t === 'application/json' || t.endsWith('+json')) { try { return { body: JSON.parse(text) }; } catch { return { error: 'The body isn’t valid JSON.' }; } }
  if (t === 'application/x-www-form-urlencoded') return { body: Object.fromEntries(new URLSearchParams(text)) };
  if (!t || t.startsWith('text/')) return { body: text };
  return null;
}
function keptHeaders(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    const n = k.toLowerCase();
    if (n === 'content-type' || n === 'user-agent' || (n.startsWith('x-') && !n.startsWith('x-forwarded-') && !['x-kea-secret', 'x-kea-signature', 'x-real-ip', 'x-test-ip', 'x-client-ip'].includes(n) && !n.startsWith('x-tailscale'))) out[n] = String(Array.isArray(v) ? v.join(', ') : v).slice(0, 500);
    if (Object.keys(out).length >= 30) break;
  }
  return out;
}
function readBody(req, max) {
  return new Promise((resolve, reject) => {
    const parts = [];
    let n = 0;
    req.on('data', (c) => { n += c.length; if (n > max) { reject(Object.assign(new Error('Too large.'), { status: 413 })); req.destroy(); return; } parts.push(c); });
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
}
/** A sliding count per key: hit(key, n, ms) -> 0, or the ms to wait. */
function makeWindows() {
  const m = new Map();
  return (key, n, ms, t) => {
    const list = (m.get(key) || []).filter((x) => x > t - ms);
    if (list.length >= n) { m.set(key, list); return list[0] + ms - t; }
    list.push(t);
    m.set(key, list);
    if (m.size > 20_000) for (const k of [...m.keys()].slice(0, 5000)) m.delete(k);
    return 0;
  };
}

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
/** An organization trigger's public id: "o" and 26 base32 characters (a person's are 26 without the "o"). */
export function newOrgHookId() {
  const b = randomBytes(16);
  let bits = 0, v = 0, out = 'o';
  for (const x of b) { v = (v << 8) | x; bits += 8; while (bits >= 5) { out += B32[(v >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits) out += B32[(v << (5 - bits)) & 31];
  return out;
}
export const ORG_HOOK_ID = /^o[a-z2-7]{26}$/;
const RUNNER_ID = /^[A-Za-z0-9_-]{6,64}$/;
const eqHex = (a, b) => !!a && !!b && a.length === b.length && timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));

/**
 * The organization pipelines, on the org engine's core and router (OR: the payroll-guarded org routes). key: the org
 * data key (Buffer, or null: payloads are then kept unsealed). Returns { handlePublic, onFileSaved, onFileDeleted,
 * emitEvent, todoFor, sweep, close, P }.
 */
export function mountPipelines(core, { R, key = null, opts = {} }) {
  const P = { ...PIPELINE_DEFAULTS, ...opts };
  const { h, now, audit, notify, HttpError, bad, forbidden, notFound, tx, asOrg, J, names, membersOf } = core;
  const hit = makeWindows();
  const sealKey = key ? Buffer.from(hkdfSync('sha256', key, 'kea-org', 'org-pipeline-payloads v1', 32)) : null;
  const seal = (text, aad) => {
    if (!sealKey) return Buffer.concat([Buffer.from([0]), Buffer.from(text, 'utf8')]);
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', sealKey, iv);
    c.setAAD(Buffer.from(aad));
    const ct = Buffer.concat([c.update(text, 'utf8'), c.final()]);
    return Buffer.concat([Buffer.from([1]), iv, c.getAuthTag(), ct]);
  };
  const open = (blob, aad) => {
    const b = Buffer.from(blob);
    if (b[0] === 0) return b.subarray(1).toString('utf8');
    if (!sealKey) throw new Error('No key to open this event.');
    const d = createDecipheriv('aes-256-gcm', sealKey, b.subarray(1, 13));
    d.setAAD(Buffer.from(aad));
    d.setAuthTag(b.subarray(13, 29));
    return Buffer.concat([d.update(b.subarray(29)), d.final()]).toString('utf8');
  };
  const newId = () => randomBytes(12).toString('base64url');

  // ---------- who may ----------
  const ANY = ['pipelines.view', 'pipelines.edit', 'pipelines.runner'];
  /** The org with my access, needing one of the abilities. */
  const orgFor = (oid, me, ...abilities) => {
    const x = asOrg(oid, me);
    if (abilities.length && !abilities.some((a) => x.can(a, null))) x.need(abilities[0], null);
    return x;
  };
  const canOut = (x) => Object.fromEntries(['view', 'run', 'edit', 'runner', 'notify'].map((k) => [k, x.can(`pipelines.${k}`, null)]));
  /** Active members holding an ability (organization-wide). */
  const holders = (oid, ability) => {
    const all = core.effAll(oid);
    return h.all("SELECT account_id FROM org_members WHERE org_id = ? AND status = 'active'", oid).map((r) => r.account_id).filter((aid) => { const e = all.get(aid); return e && (e.owner || e.map.get(ability) === true); });
  };
  /** Active members holding a role. */
  const roleHolders = (oid, rid) => h.all("SELECT a.account_id FROM org_role_assignments a JOIN org_members m ON m.org_id = a.org_id AND m.account_id = a.account_id WHERE a.org_id = ? AND a.role_id = ? AND m.status = 'active'", oid, rid).map((r) => r.account_id);
  const isActive = (oid, aid) => h.get("SELECT 1 AS x FROM org_members WHERE org_id = ? AND account_id = ? AND status = 'active'", oid, aid);
  /** The people a { kind: person | role, id } target means, checked. */
  function targetPeople(oid, to) {
    const kind = to?.kind === 'role' ? 'role' : to?.kind === 'person' ? 'person' : bad('Say who: { kind: "person" or "role", id }.');
    const tid = String(to?.id ?? '');
    if (!tid) bad('Say which person or role.');
    if (kind === 'person') { if (!isActive(oid, tid)) bad('That person isn’t an active member of this organization.'); return { kind, id: tid, people: [tid] }; }
    if (!h.get('SELECT 1 AS x FROM org_roles WHERE id = ? AND org_id = ?', tid, oid)) bad('That role isn’t in this organization.');
    return { kind, id: tid, people: roleHolders(oid, tid) };
  }
  const targetName = (oid, kind, tid) => (kind === 'role' ? h.get('SELECT name FROM org_roles WHERE id = ?', tid)?.name ?? 'a role' : names(oid).get(tid) ?? 'someone');

  // ---------- settings ----------
  const settingsOf = (o) => {
    const s = J(o.settings, {});
    const p = s.pipelines && typeof s.pipelines === 'object' ? s.pipelines : {};
    return { backupAfterMin: Number.isFinite(p.backupAfterMin) ? p.backupAfterMin : P.backupAfterMin };
  };

  // ---------- pipelines (files in shared folders) ----------
  const pipelineRow = (oid, pid) => h.get('SELECT * FROM org_pl_pipelines WHERE id = ? AND org_id = ?', String(pid), oid);
  const needsApproval = (p) => !!p && J(p.connections, []).length > 0 && p.sha256 != null && p.sha256 !== p.approved_sha;
  const pipelineOut = (p, nm = null) => {
    const n = nm ?? names(p.org_id);
    const needs = needsApproval(p);
    return {
      id: p.id, folderId: p.folder_id, path: p.path, name: p.name || p.path.split('/').pop().replace(/\.keaflow$/i, ''), sha256: p.sha256,
      connections: J(p.connections, []), changedBy: p.changed_by, changedByName: p.changed_by ? n.get(p.changed_by) ?? null : null, changedAt: p.changed_at,
      approvedSha: p.approved_sha, approvedBy: p.approved_by, approvedByName: p.approved_by ? n.get(p.approved_by) ?? null : null, approvedAt: p.approved_at,
      needsApproval: needs, changes: needs ? flowChanges(J(p.approved_nodes, []), J(p.nodes, [])) : [],
    };
  };
  /** The pipeline row for a file (made when missing). */
  function ensurePipeline(oid, folderId, path) {
    let p = h.get('SELECT * FROM org_pl_pipelines WHERE folder_id = ? AND path = ?', folderId, path);
    if (p && p.org_id !== oid) forbidden('That file belongs to another organization.');
    if (!p) {
      const id = randomUUID();
      h.run('INSERT INTO org_pl_pipelines (id,org_id,folder_id,path) VALUES (?,?,?,?)', id, oid, folderId, path);
      p = h.get('SELECT * FROM org_pl_pipelines WHERE id = ?', id);
    }
    return p;
  }
  /**
   * A .keaflow file was saved in a shared folder (./folders.mjs): what it uses, and whether this version still needs
   * approval. A save by someone with pipelines.runner approves it.
   */
  function onFileSaved({ orgId, folderId, path, file, size, sha256, by }) {
    if (!/\.keaflow$/i.test(path)) return;
    try {
      if (size > P.maxFlowBytes) return;
      const a = analyzeFlow(readFileSync(file, 'utf8'));
      if (!a) return;
      tx(() => {
        const p = ensurePipeline(orgId, folderId, path);
        const eff = core.effOf(orgId, by);
        const runner = eff.owner || eff.map.get('pipelines.runner') === true;
        const approve = runner || !a.connections.length;
        h.run(`UPDATE org_pl_pipelines SET name = ?, sha256 = ?, nodes = ?, connections = ?, changed_by = ?, changed_at = ?${approve ? ', approved_sha = ?, approved_nodes = ?, approved_by = ?, approved_at = ?' : ''} WHERE id = ?`,
          a.name, sha256, JSON.stringify(a.nodes), JSON.stringify(a.connections), by, now(), ...(approve ? [sha256, JSON.stringify(a.nodes), runner ? by : null, now()] : []), p.id);
        if (!approve && p.sha256 !== sha256) {
          const who = names(orgId).get(by) || 'Someone';
          const nm = a.name || path.split('/').pop().replace(/\.keaflow$/i, '');
          const changes = flowChanges(J(p.approved_nodes, []), a.nodes);
          const lines = changes.slice(0, 8).map((c) => `${c.what === 'added' ? 'Added' : c.what === 'removed' ? 'Removed' : 'Changed'}: ${c.title}`);
          for (const aid of holders(orgId, 'pipelines.runner')) if (aid !== by)
            notify(aid, 'pipelines', `${who} changed “${nm}”. Approve?`, `It uses saved connections (${a.connections.slice(0, 4).join(', ')}), so its runs wait until someone who runs the organization’s pipelines approves this version.${lines.length ? `\n${lines.join('\n')}` : ''}`, { data: { orgId, pipelineId: p.id, approve: true } });
          audit(by, 'org.pipeline_needs_approval', orgId, { pipeline: p.id }, null);
        }
      });
    } catch (e) { console.error(e); }
  }
  function onFileDeleted({ orgId, folderId, path }) {
    if (!/\.keaflow$/i.test(path)) return;
    h.run('DELETE FROM org_pl_pipelines WHERE org_id = ? AND folder_id = ? AND path = ?', orgId, folderId, path);
  }

  // ---------- runners ----------
  const runnerOut = (r, s, nm) => ({ id: r.id, name: r.name, role: r.role, accountId: r.account_id, accountName: nm.get(r.account_id) ?? null, lastSeen: r.last_seen, appVersion: r.app_version, online: !!r.last_seen && now() - r.last_seen < s.backupAfterMin * 60_000 });
  const runnersOf = (oid) => h.all("SELECT * FROM org_pl_runners WHERE org_id = ? ORDER BY CASE role WHEN 'main' THEN 0 ELSE 1 END", oid);
  /** Is it this runner's turn? The main always; the backup while the main is missing or quiet. */
  function turnOf(oid, runner) {
    if (runner.role === 'main') return { on: true };
    const main = h.get("SELECT * FROM org_pl_runners WHERE org_id = ? AND role = 'main'", oid);
    const s = settingsOf(core.loadOrg(oid));
    if (!main || !main.last_seen || now() - main.last_seen >= s.backupAfterMin * 60_000) return { on: true, takeover: !!main };
    return { on: false, mainSeen: main.last_seen };
  }

  // ---------- the queue ----------
  const waiters = new Map();
  const wake = (oid) => { for (const f of [...(waiters.get(oid) || [])]) f(); };
  const waitFor = (oid, ms, onClose) => new Promise((resolve) => {
    let set = waiters.get(oid);
    if (!set) waiters.set(oid, (set = new Set()));
    const done = () => { clearTimeout(tm); set.delete(done); if (!set.size) waiters.delete(oid); resolve(); };
    const tm = setTimeout(done, ms);
    set.add(done);
    onClose?.(done);
  });
  /** Queue an event for a trigger: { id } | { duplicate } (throws 429 when full). */
  function queue(t, payload, dedupe = null) {
    const text = JSON.stringify(payload);
    if (Buffer.byteLength(text) > P.bodyBytes + 64 * 1024) throw new HttpError(413, 'Too large.');
    const id = newId();
    const r = tx(() => {
      if (dedupe) { const was = h.get('SELECT id FROM org_pl_events WHERE trigger_id = ? AND dedupe_key = ?', t.id, dedupe); if (was) return { duplicate: was.id }; }
      const n = h.get("SELECT COUNT(*) AS n FROM org_pl_events WHERE trigger_id = ? AND status IN ('queued','claimed')", t.id).n;
      if (n >= P.maxQueued) throw new HttpError(429, 'Too many events are waiting for this pipeline. Try again later.', { retryAfter: 600 });
      h.run("INSERT INTO org_pl_events (id,org_id,trigger_id,dedupe_key,payload,status,received_at,expires_at) VALUES (?,?,?,?,?,'queued',?,?)", id, t.org_id, t.id, dedupe, seal(text, `kea-org-pipeline:${id}`), now(), now() + t.expire_ms);
      h.run('UPDATE org_pl_triggers SET last_event_at = ? WHERE id = ?', now(), t.id);
      return { id };
    });
    if (r.id) wake(t.org_id);
    return r;
  }
  let sweptAt = 0;
  function sweep(force = false) {
    if (!force && now() - sweptAt < 5000) return;
    sweptAt = now();
    const t = now();
    for (const e of h.all("SELECT * FROM org_pl_events WHERE status = 'claimed' AND lease_until < ?", t)) {
      const attempts = e.attempts + 1;
      if (attempts >= P.maxAttempts) h.run("UPDATE org_pl_events SET status = 'failed', payload = NULL, attempts = ?, error = ?, finished_at = ? WHERE id = ? AND status = 'claimed'", attempts, 'The PC running it stopped answering.', t, e.id);
      else { h.run("UPDATE org_pl_events SET status = 'queued', claimed_by = NULL, lease_until = NULL, attempts = ? WHERE id = ? AND status = 'claimed'", attempts, e.id); wake(e.org_id); }
    }
    h.run("UPDATE org_pl_events SET status = 'expired', payload = NULL, finished_at = ? WHERE status = 'queued' AND expires_at < ?", t, t);
    h.run("DELETE FROM org_pl_events WHERE status IN ('done','failed','expired') AND COALESCE(finished_at, received_at) < ?", t - P.keepRunsMs);
    sweepAsks(t);
  }

  // ---------- triggers ----------
  const triggerRow = (oid, tid) => h.get('SELECT * FROM org_pl_triggers WHERE id = ? AND org_id = ?', String(tid), oid) ?? notFound('No such trigger in this organization.');
  const triggerOut = (t, { url = null } = {}) => {
    const c = h.get("SELECT SUM(status = 'queued') AS q, SUM(status = 'claimed') AS r FROM org_pl_events WHERE trigger_id = ?", t.id);
    const p = t.pipeline_id ? h.get('SELECT * FROM org_pl_pipelines WHERE id = ?', t.pipeline_id) : null;
    return {
      id: t.id, kind: t.kind, title: t.title, status: t.status, catchUp: t.catch_up, expireHours: Math.round(t.expire_ms / 3600_000), config: J(t.config, {}),
      pipeline: p ? { id: p.id, folderId: p.folder_id, path: p.path, needsApproval: needsApproval(p) } : null,
      queued: c.q || 0, running: c.r || 0, lastEventAt: t.last_event_at, createdAt: t.created_at, updatedAt: t.updated_at, ...(url ? { url } : {}),
    };
  };
  const urlOf = (base, t, secret) => (base ? `${base.replace(/\/+$/, '')}/${t.kind === 'kea_form' ? 'f' : 'h'}/${t.id}${secret && t.kind === 'webhook' ? `/${secret}` : ''}` : null);
  function cleanConfig(kind, c) {
    if (c == null) return {};
    if (typeof c !== 'object' || Array.isArray(c)) bad('config must be an object.');
    if (kind === 'kea_form') return cleanForm(c);
    if (kind === 'org_event') {
      const events = (Array.isArray(c.events) ? c.events : []).map(String).filter((k) => k in ORG_EVENTS);
      if (!events.length) bad(`Pick at least one organization event: ${Object.keys(ORG_EVENTS).join(', ')}.`);
      return { events: [...new Set(events)] };
    }
    return {};
  }
  function folderFile(oid, body) {
    if (body.folderId == null && body.path == null) return null;
    const fid = String(body.folderId ?? '');
    const path = String(body.path ?? '').trim();
    if (!h.get('SELECT 1 AS x FROM org_folders WHERE id = ? AND org_id = ? AND deleted_at IS NULL', fid, oid)) bad('That shared folder isn’t in this organization.');
    if (!/\.keaflow$/i.test(path) || path.length > 500 || path.split('/').some((s) => s === '..' || !s)) bad('path must be a .keaflow file in the shared folder.');
    return ensurePipeline(oid, fid, path).id;
  }

  // ---------- assigned checkpoints ----------
  const askRow = (oid, aid) => h.get('SELECT * FROM org_pl_asks WHERE id = ? AND org_id = ?', String(aid), oid) ?? notFound('No such approval in this organization.');
  const assignedTo = (a, me) => (a.to_kind === 'person' ? a.to_id === me : !!h.get('SELECT 1 AS x FROM org_role_assignments WHERE org_id = ? AND account_id = ? AND role_id = ?', a.org_id, me, a.to_id));
  const askOut = (a, me = null) => ({
    id: a.id, orgId: a.org_id, pipeline: a.pipeline, step: a.step, message: a.message, rows: J(a.rows, []), each: !!a.each,
    to: { kind: a.to_kind, id: a.to_id, name: targetName(a.org_id, a.to_kind, a.to_id) }, deadlineAt: a.deadline_at, fallback: a.fallback,
    fallbackTo: a.fallback_kind ? { kind: a.fallback_kind, id: a.fallback_id, name: targetName(a.org_id, a.fallback_kind, a.fallback_id) } : null,
    status: a.status, decision: J(a.decision, null), decidedBy: a.decided_by, decidedByName: a.decided_by ? names(a.org_id).get(a.decided_by) ?? null : null, decidedAt: a.decided_at,
    why: a.why, createdAt: a.created_at, ...(me ? { mine: a.status === 'waiting' && assignedTo(a, me) } : {}),
  });
  const askWaiters = new Map();
  const wakeAsk = (id) => { for (const f of [...(askWaiters.get(id) || [])]) f(); };
  const tellAssigned = (a, title) => {
    const people = a.to_kind === 'person' ? [a.to_id] : roleHolders(a.org_id, a.to_id);
    const due = a.deadline_at ? ` Please decide by ${new Date(a.deadline_at).toISOString().slice(0, 16).replace('T', ' ')} UTC.` : '';
    for (const aid of people) notify(aid, 'pipelines', title, `${a.pipeline || 'A pipeline'}: ${a.message || 'Check and approve.'}${due}`.slice(0, 3900), { data: { orgId: a.org_id, askId: a.id } });
  };
  function sweepAsks(t) {
    for (const a of h.all("SELECT * FROM org_pl_asks WHERE status = 'waiting' AND deadline_at IS NOT NULL AND deadline_at < ?", t)) {
      const window = Math.max(60_000, a.deadline_at - a.created_at);
      if (a.fallback === 'reject') {
        h.run("UPDATE org_pl_asks SET status = 'decided', decision = ?, why = 'deadline', decided_at = ? WHERE id = ? AND status = 'waiting'", JSON.stringify({ all: 'reject' }), t, a.id);
        audit(null, 'org.pipeline_ask_missed', a.org_id, { ask: a.id, fallback: 'reject' }, null);
        wakeAsk(a.id);
      } else if (a.fallback === 'reassign' && a.fallback_kind) {
        h.run("UPDATE org_pl_asks SET to_kind = ?, to_id = ?, fallback = 'remind', fallback_kind = NULL, fallback_id = NULL, deadline_at = ?, why = 'reassigned' WHERE id = ?", a.fallback_kind, a.fallback_id, t + window, a.id);
        tellAssigned(h.get('SELECT * FROM org_pl_asks WHERE id = ?', a.id), 'A pipeline needs your approval (passed on to you)');
        wakeAsk(a.id);
      } else if (a.reminded < 3) {
        h.run('UPDATE org_pl_asks SET reminded = reminded + 1, deadline_at = ? WHERE id = ?', t + window, a.id);
        tellAssigned(a, 'Reminder: a pipeline is waiting for your approval');
      } else h.run('UPDATE org_pl_asks SET deadline_at = NULL WHERE id = ?', a.id);
    }
  }
  /** Rows of an approval card, checked: plain text only. */
  function cleanRows(rows) {
    if (!Array.isArray(rows)) bad('rows must be a list.');
    if (rows.length > 200) bad('At most 200 rows in one approval.');
    return rows.map((r, i) => ({
      key: plainText(r?.key ?? String(i + 1), 40) || String(i + 1), title: plainText(r?.title, 200),
      fields: (Array.isArray(r?.fields) ? r.fields.slice(0, 20) : []).map((f) => ({ key: plainText(f?.key, 60), label: plainText(f?.label, 80), value: plainText(f?.value, 20_000), ...(f?.long ? { long: true } : {}), ...(f?.editable ? { editable: true } : {}) })).filter((f) => f.key),
      ...(Array.isArray(r?.files) && r.files.length ? { files: r.files.slice(0, 20).map((x) => plainText(x, 200)) } : {}),
    }));
  }

  // ---------- to-do box ----------
  /** Items for /v1/todo (org/routes.mjs todoFor): approvals waiting for me, pipeline to-dos, versions to approve. */
  function todoFor(o, me, push, may) {
    const t0 = now();
    for (const a of h.all("SELECT * FROM org_pl_asks WHERE org_id = ? AND status = 'waiting' ORDER BY created_at LIMIT 200", o.id)) {
      if (!assignedTo(a, me.id)) continue;
      push('pipeline', `ask:${a.id}`, { title: /^approve\b/i.test(a.step) ? a.step : `Approve: ${a.step || a.pipeline || 'a pipeline step'}`, detail: a.message ? a.message.slice(0, 160) : `${a.pipeline || 'A pipeline'} is waiting for you`, dueAt: a.deadline_at, overdue: !!a.deadline_at && t0 > a.deadline_at, urgency: 2, action: { type: 'pipelineAsk', askId: a.id } });
    }
    for (const x of h.all('SELECT * FROM org_pl_todos WHERE org_id = ? AND account_id = ? AND done_at IS NULL ORDER BY created_at LIMIT 100', o.id, me.id))
      push('pipeline', `todo:${x.id}`, { title: x.title, detail: x.detail || 'From a pipeline', dueAt: x.due_at, overdue: !!x.due_at && t0 > x.due_at, urgency: 1, action: { type: 'pipelineTodo', todoId: x.id } });
    if (may('pipelines.runner', null)) {
      const waiting = h.all('SELECT * FROM org_pl_pipelines WHERE org_id = ?', o.id).filter(needsApproval);
      if (waiting.length) push('pipeline', 'approve-versions', { title: `${waiting.length} pipeline ${waiting.length === 1 ? 'change waits' : 'changes wait'} for your approval`, detail: waiting.map((p) => p.name || p.path).slice(0, 3).join(', '), dueAt: null, overdue: false, urgency: 2, action: { type: 'pipelineVersions' } });
    }
  }

  // ---------- organization events ----------
  /** Called beside the org engine's audit(): queue the event for the organization's org-event triggers. Never throws. */
  function emitEvent(oid, kind, data = {}) {
    try {
      if (!(kind in ORG_EVENTS) || PAYROLL_KIND.test(kind)) return;
      const d = cleanEventData(data);
      if (!d) return;
      const o = core.loadOrg(oid);
      if (!o || o.status !== 'active') return;
      for (const t of h.all("SELECT * FROM org_pl_triggers WHERE org_id = ? AND kind = 'org_event' AND status = 'active'", oid)) {
        if (!J(t.config, {}).events?.includes(kind)) continue;
        try { queue(t, { source: 'org-event', event: kind, what: ORG_EVENTS[kind], org: o.name, at: new Date(now()).toISOString(), ...d }); } catch {}
      }
    } catch (e) { console.error(e); }
  }

  // ---------- public: webhooks and Kea forms of organizations ----------
  const plain = (res, status, obj, extra = {}) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', ...extra }); res.end(JSON.stringify(obj)); return status; };
  const html = (res, status, body) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'", 'x-frame-options': 'DENY' }); res.end(body); return status; };
  const liveTrigger = (id) => (ORG_HOOK_ID.test(id) ? h.get("SELECT t.*, o.name AS org_name FROM org_pl_triggers t JOIN orgs o ON o.id = t.org_id WHERE t.id = ? AND o.status = 'active'", id) ?? null : null);
  /** Answers /h/o… and /f/o… (returns the status), or false for anything else (a person's trigger, another path). */
  async function handlePublic(req, res, url, from = {}) {
    const hook = /^\/h\/(o[a-z2-7]{26})(?:\/([^/]{1,128}))?\/?$/.exec(url.pathname);
    const form = /^\/f\/(o[a-z2-7]{26})\/?$/.exec(url.pathname);
    if (!hook && !form) return false;
    try {
      const ip = String(from.ip || 'unknown');
      const w = hit(`ip:${ip}`, from.shared ? P.perIpMinute * 20 : P.perIpMinute, 60_000, now());
      if (w) return plain(res, 429, { error: 'Too many requests. Slow down.' }, { 'retry-after': String(Math.ceil(w / 1000)) });
      const t = liveTrigger((hook || form)[1]);
      if (hook) {
        if (req.method !== 'POST' && req.method !== 'PUT') return plain(res, 405, { error: 'Send a POST.' }, { allow: 'POST' });
        if (!t || t.kind !== 'webhook') return plain(res, 404, { error: 'No webhook here.' });
        if (t.status !== 'active') return plain(res, 409, { error: 'This webhook is turned off in Kea.' });
        let secret = '';
        try { secret = hook[2] ? decodeURIComponent(hook[2]) : String(req.headers['x-kea-secret'] || ''); } catch { return plain(res, 404, { error: 'No webhook here.' }); }
        if (!eqHex(secret ? sha(`hook:${secret}`) : '', t.secret_hash)) return plain(res, 401, { error: 'This webhook address isn’t complete or its secret was changed. Copy the address from Kea again.' });
        const raw = await readBody(req, P.bodyBytes);
        const parsed = parseBody(raw, req.headers['content-type']);
        if (!parsed) return plain(res, 415, { error: 'Send JSON, a form (application/x-www-form-urlencoded) or text.' });
        if (parsed.error) return plain(res, 400, { error: parsed.error });
        // (Payroll details never come in here: an organization's pipelines don't take them.)
        try { checkNoPayroll({ b: parsed.body }, () => { throw new HttpError(422, PAYROLL_MESSAGE); }, () => { throw new HttpError(413, 'Too large.'); }); } catch (e) { return plain(res, e.status || 422, { error: e.message }); }
        const tw = hit(`trig:${t.id}`, P.perTriggerHour, 3600_000, now());
        if (tw) return plain(res, 429, { error: 'Too many calls to this webhook. Try again later.' }, { 'retry-after': String(Math.ceil(tw / 1000)) });
        const query = Object.fromEntries([...url.searchParams].slice(0, 50).map(([k, v]) => [k.slice(0, 100), v.slice(0, 1000)]));
        const dedupe = String(req.headers['idempotency-key'] || req.headers['x-kea-event-id'] || '').trim().slice(0, 200) || null;
        const r = queue(t, { source: 'webhook', method: req.method, query, headers: keptHeaders(req.headers), body: parsed.body, receivedAt: new Date(now()).toISOString() }, dedupe);
        if (r.duplicate) return plain(res, 200, { queued: r.duplicate, duplicate: true });
        audit(null, 'org.pipeline_event', t.org_id, { trigger: t.id, kind: 'webhook', size: raw.length }, null);
        return plain(res, 202, { queued: r.id });
      }
      if (!t || t.kind !== 'kea_form') return html(res, 404, page('Not found', '<h1>This form doesn’t exist</h1><p>Check the link, or ask the person who sent it.</p>'));
      const f = cleanForm(J(t.config, {}));
      if (req.method === 'GET' || req.method === 'HEAD') return html(res, 200, formPage(f, { closed: t.status !== 'active', org: t.org_name }));
      if (req.method !== 'POST') return plain(res, 405, { error: 'Not allowed.' }, { allow: 'GET, POST' });
      if (t.status !== 'active') return html(res, 409, formPage(f, { closed: true }));
      const raw = await readBody(req, 64 * 1024);
      if (String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/x-www-form-urlencoded') return plain(res, 415, { error: 'Send the form.' });
      const values = Object.create(null);
      for (const [k, v] of new URLSearchParams(raw.toString('utf8'))) if (!(k in values)) values[k] = v;
      if (values.kea_hp) return html(res, 200, thanksPage(f));
      const fw = hit(`form:${t.id}:${ip}`, from.shared ? P.formPerIpHour * 20 : P.formPerIpHour, 3600_000, now());
      if (fw) return html(res, 429, page(f.title || 'Form', `<h1>${esc(f.title || 'Form')}</h1><p role="alert">Too many answers from your network in the last hour. Try again later.</p>`));
      const checked = checkAnswers(f, values);
      if (checked.problems) return html(res, 400, formPage(f, { values, problems: checked.problems, org: t.org_name }));
      let payroll = false;
      checkNoPayroll({ a: { ...checked.answers } }, () => { payroll = true; }, () => { payroll = true; });
      if (payroll) return html(res, 422, formPage(f, { values, problems: ['Payroll details (SSNs, bank accounts) can’t be sent with this form.'], org: t.org_name }));
      queue(t, { source: 'kea-form', answers: checked.answers, submittedAt: new Date(now()).toISOString() });
      audit(null, 'org.pipeline_event', t.org_id, { trigger: t.id, kind: 'kea_form', size: raw.length }, null);
      return html(res, 200, thanksPage(f));
    } catch (e) {
      const status = e instanceof HttpError || e.status ? e.status : 500;
      if (status === 500) console.error(e);
      if (!res.headersSent) return plain(res, status, { error: status === 500 ? 'Something went wrong on the server.' : e.message }, e.extra?.retryAfter ? { 'retry-after': String(e.extra.retryAfter) } : {});
      return status;
    }
  }

  // ================= routes =================
  const base = '/v1/orgs/:id/pipelines';
  const publicBase = (ctx) => (typeof opts.publicUrl === 'function' ? opts.publicUrl() : opts.publicUrl) || ctx.origin || null;

  // Everything the Settings section and Studio show, by what I may see.
  R('GET', base, ({ me, params }) => {
    const x = orgFor(params.id, me);
    const can = canOut(x);
    const nm = names(x.o.id);
    const s = settingsOf(x.o);
    const seeAll = can.view || can.edit || can.runner;
    sweep();
    return {
      can, settings: s, events: ORG_EVENTS,
      runners: seeAll ? runnersOf(x.o.id).map((r) => runnerOut(r, s, nm)) : [],
      pipelines: seeAll ? h.all('SELECT * FROM org_pl_pipelines WHERE org_id = ? AND sha256 IS NOT NULL ORDER BY path', x.o.id).map((p) => pipelineOut(p, nm)) : [],
      triggers: seeAll ? h.all('SELECT * FROM org_pl_triggers WHERE org_id = ? ORDER BY created_at', x.o.id).map((t) => triggerOut(t)) : [],
      waiting: seeAll ? h.get("SELECT COUNT(*) AS n FROM org_pl_events WHERE org_id = ? AND status = 'queued'", x.o.id).n : 0,
    };
  });

  // ----- runner PCs -----
  R('GET', `${base}/runners`, ({ me, params }) => {
    const x = orgFor(params.id, me, ...ANY);
    const s = settingsOf(x.o);
    const nm = names(x.o.id);
    return { runners: runnersOf(x.o.id).map((r) => runnerOut(r, s, nm)), settings: s };
  });
  // This PC runs the organization's pipelines as its main or backup (role null: not any more). Another PC with that
  // role gives it up.
  R('POST', `${base}/runners/:rid`, ({ me, params, body, client }) => {
    const x = orgFor(params.id, me, 'pipelines.runner');
    if (!RUNNER_ID.test(params.rid)) bad('A PC id is 6 to 64 letters, digits, - or _.');
    const role = body.role === null ? null : ['main', 'backup'].includes(body.role) ? body.role : bad('role must be main, backup or null.');
    const name = plainText(body.name, 60) || 'A PC';
    const ver = (/Kea\/([\w.+-]{1,30})/.exec(client || '') || [])[1] || null;
    tx(() => {
      if (!role) { h.run('DELETE FROM org_pl_runners WHERE org_id = ? AND id = ?', x.o.id, params.rid); return; }
      h.run('DELETE FROM org_pl_runners WHERE org_id = ? AND role = ? AND id != ?', x.o.id, role, params.rid);
      h.run(`INSERT INTO org_pl_runners (org_id,id,account_id,name,role,app_version,last_seen,created_at) VALUES (?,?,?,?,?,?,?,?)
        ON CONFLICT(org_id,id) DO UPDATE SET account_id = excluded.account_id, name = excluded.name, role = excluded.role, app_version = COALESCE(excluded.app_version, app_version), last_seen = excluded.last_seen`,
      x.o.id, params.rid, x.who.id, name, role, ver, now(), now());
    });
    // (Events this PC held go back to the queue when it stops.)
    if (!role) { h.run("UPDATE org_pl_events SET status = 'queued', claimed_by = NULL, lease_until = NULL WHERE org_id = ? AND claimed_by = ? AND status = 'claimed'", x.o.id, params.rid); wake(x.o.id); }
    audit(x.who.id, 'org.pipeline_runner', x.o.id, { runner: params.rid, role }, null);
    const s = settingsOf(x.o);
    const nm = names(x.o.id);
    return { runners: runnersOf(x.o.id).map((r) => runnerOut(r, s, nm)), settings: s };
  });
  R('POST', `${base}/settings`, ({ me, params, body }) => {
    const x = orgFor(params.id, me, 'pipelines.runner');
    const n = Number(body.backupAfterMin);
    if (!Number.isInteger(n) || n < 2 || n > 1440) bad('backupAfterMin must be a whole number of minutes from 2 to 1440.');
    const s = J(x.o.settings, {});
    h.run('UPDATE orgs SET settings = ? WHERE id = ?', JSON.stringify({ ...s, pipelines: { ...(s.pipelines || {}), backupAfterMin: n } }), x.o.id);
    audit(x.who.id, 'org.pipeline_settings', x.o.id, { backupAfterMin: n }, null);
    return { settings: { backupAfterMin: n } };
  });

  // ----- pipelines and approving versions -----
  R('GET', `${base}/list`, ({ me, params }) => {
    const x = orgFor(params.id, me, ...ANY);
    const nm = names(x.o.id);
    return { pipelines: h.all('SELECT * FROM org_pl_pipelines WHERE org_id = ? AND sha256 IS NOT NULL ORDER BY path', x.o.id).map((p) => pipelineOut(p, nm)) };
  });
  R('POST', `${base}/list/:pid/approve`, ({ me, params, body }) => {
    const x = orgFor(params.id, me, 'pipelines.runner');
    const p = pipelineRow(x.o.id, params.pid) ?? notFound('No such pipeline in this organization.');
    if (String(body.sha256 || '') !== p.sha256) throw new HttpError(409, 'This pipeline changed again since you looked. Check the newest changes first.', { sha256: p.sha256 });
    h.run('UPDATE org_pl_pipelines SET approved_sha = sha256, approved_nodes = nodes, approved_by = ?, approved_at = ? WHERE id = ?', x.who.id, now(), p.id);
    audit(x.who.id, 'org.pipeline_approve', x.o.id, { pipeline: p.id, sha256: p.sha256 }, null);
    if (p.changed_by && p.changed_by !== x.who.id) notify(p.changed_by, 'pipelines', `“${p.name || p.path}” was approved`, `${x.who.name || 'Someone'} approved your change. Its runs go ahead now.`, { data: { orgId: x.o.id, pipelineId: p.id } });
    wake(x.o.id);
    return { pipeline: pipelineOut(pipelineRow(x.o.id, p.id)) };
  });
  // The runner PC asks before running a file: is this exact version allowed to use the saved connections?
  R('GET', `${base}/check`, ({ me, params, query }) => {
    const x = orgFor(params.id, me, 'pipelines.runner');
    const p = h.get('SELECT * FROM org_pl_pipelines WHERE org_id = ? AND folder_id = ? AND path = ?', x.o.id, String(query.folderId || ''), String(query.path || ''));
    if (!p) return { known: false, approvedSha: null };
    return { known: true, approvedSha: p.approved_sha, sha256: p.sha256, needsApproval: needsApproval(p), connections: J(p.connections, []) };
  });

  // ----- triggers -----
  R('GET', `${base}/triggers`, ({ me, params }) => {
    const x = orgFor(params.id, me, ...ANY);
    return { triggers: h.all('SELECT * FROM org_pl_triggers WHERE org_id = ? ORDER BY created_at', x.o.id).map((t) => triggerOut(t)) };
  });
  R('POST', `${base}/triggers`, (ctx) => {
    const { me, params, body } = ctx;
    const x = orgFor(params.id, me, 'pipelines.edit');
    const kind = ['webhook', 'kea_form', 'org_event'].includes(body.kind) ? body.kind : bad('kind must be webhook, kea_form or org_event.');
    if (h.get('SELECT COUNT(*) AS n FROM org_pl_triggers WHERE org_id = ?', x.o.id).n >= P.maxTriggers) bad(`This organization has ${P.maxTriggers} pipeline triggers already. Delete some it doesn’t use first.`);
    const id = newOrgHookId();
    const secret = kind === 'webhook' ? randomBytes(32).toString('base64url') : null;
    const config = cleanConfig(kind, body.config ?? (kind === 'org_event' ? bad('Pick the organization events.') : {}));
    const pid = folderFile(x.o.id, body);
    h.run('INSERT INTO org_pl_triggers (id,org_id,kind,pipeline_id,title,config,secret_hash,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      id, x.o.id, kind, pid, plainText(body.title, 120), JSON.stringify(config), secret ? sha(`hook:${secret}`) : null, body.status === 'active' ? 'active' : 'paused', x.who.id, now(), now());
    audit(x.who.id, 'org.pipeline_trigger_add', x.o.id, { trigger: id, kind }, null);
    const t = h.get('SELECT * FROM org_pl_triggers WHERE id = ?', id);
    return { status: 201, body: { trigger: triggerOut(t), url: kind === 'org_event' ? null : urlOf(publicBase(ctx), t, secret), ...(secret ? { secret } : {}) } };
  });
  R('GET', `${base}/triggers/:tid`, (ctx) => {
    const x = orgFor(ctx.params.id, ctx.me, ...ANY);
    const t = triggerRow(x.o.id, ctx.params.tid);
    return { trigger: triggerOut(t, { url: x.can('pipelines.edit', null) && t.kind !== 'org_event' ? urlOf(publicBase(ctx), t, null) : null }) };
  });
  // Change a trigger. Turning one on or off is also allowed to the runner holders (their PC turns its pipeline on).
  R('POST', `${base}/triggers/:tid`, ({ me, params, body }) => {
    const x = orgFor(params.id, me, 'pipelines.edit', 'pipelines.runner');
    const t = triggerRow(x.o.id, params.tid);
    const onlyStatus = Object.keys(body).every((k) => k === 'status');
    if (!onlyStatus) x.need('pipelines.edit', null);
    const sets = [], args = [];
    if (body.status !== undefined) { if (!['active', 'paused'].includes(body.status)) bad('status must be active or paused.'); sets.push('status = ?'); args.push(body.status); }
    if (body.title !== undefined) { sets.push('title = ?'); args.push(plainText(body.title, 120)); }
    if (body.config !== undefined) { sets.push('config = ?'); args.push(JSON.stringify(cleanConfig(t.kind, body.config))); }
    if (body.catchUp !== undefined) { if (!['each', 'once', 'skip'].includes(body.catchUp)) bad('catchUp must be each, once or skip.'); sets.push('catch_up = ?'); args.push(body.catchUp); }
    if (body.expireHours !== undefined) { const n = Number(body.expireHours); if (!Number.isFinite(n) || n < 1 || n > 720) bad('expireHours must be from 1 to 720.'); sets.push('expire_ms = ?'); args.push(Math.round(n * 3600_000)); }
    if (body.folderId !== undefined || body.path !== undefined) { sets.push('pipeline_id = ?'); args.push(folderFile(x.o.id, body)); }
    if (sets.length) h.run(`UPDATE org_pl_triggers SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`, ...args, now(), t.id);
    if (body.status === 'active' && t.status !== 'active') wake(x.o.id);
    return { trigger: triggerOut(h.get('SELECT * FROM org_pl_triggers WHERE id = ?', t.id)) };
  });
  R('POST', `${base}/triggers/:tid/rotate`, (ctx) => {
    const x = orgFor(ctx.params.id, ctx.me, 'pipelines.edit');
    const t = triggerRow(x.o.id, ctx.params.tid);
    if (t.kind !== 'webhook') bad('Only webhooks have a secret.');
    const secret = randomBytes(32).toString('base64url');
    h.run('UPDATE org_pl_triggers SET secret_hash = ?, updated_at = ? WHERE id = ?', sha(`hook:${secret}`), now(), t.id);
    audit(x.who.id, 'org.pipeline_trigger_rotate', x.o.id, { trigger: t.id }, null);
    const n = h.get('SELECT * FROM org_pl_triggers WHERE id = ?', t.id);
    return { trigger: triggerOut(n), url: urlOf(publicBase(ctx), n, secret), secret };
  });
  R('POST', `${base}/triggers/:tid/remove`, ({ me, params }) => {
    const x = orgFor(params.id, me, 'pipelines.edit');
    const t = triggerRow(x.o.id, params.tid);
    h.run('DELETE FROM org_pl_triggers WHERE id = ?', t.id);
    audit(x.who.id, 'org.pipeline_trigger_remove', x.o.id, { trigger: t.id, kind: t.kind }, null);
    return { ok: true };
  });

  // ----- the runner PC: wait for events, claim them with a lease -----
  const myRunner = (x, rid) => {
    const r = h.get('SELECT * FROM org_pl_runners WHERE org_id = ? AND id = ?', x.o.id, String(rid || ''));
    if (!r) throw new HttpError(409, 'This PC doesn’t run this organization’s pipelines. Make it the main or backup PC in Settings → Pipelines.', { notRunner: true });
    if (r.account_id !== x.who.id) throw new HttpError(409, 'Someone else set this PC up for the organization. Set it up again with your account.', { notRunner: true });
    return r;
  };
  R('GET', `${base}/next`, async ({ me, params, query, gone = () => false, onClose }) => {
    const x = orgFor(params.id, me, 'pipelines.runner');
    const r = myRunner(x, query.runner);
    const only = String(query.triggers || '').split(',').map((s) => s.trim()).filter((s) => ORG_HOOK_ID.test(s)).slice(0, 200);
    const max = Math.min(20, Math.max(1, Number(query.max) || 5));
    const wait = Math.min(P.waitMs, Math.max(0, Number(query.wait) || 0));
    sweep();
    const take = () => {
      h.run('UPDATE org_pl_runners SET last_seen = ? WHERE org_id = ? AND id = ?', now(), x.o.id, r.id);
      const turn = turnOf(x.o.id, h.get('SELECT * FROM org_pl_runners WHERE org_id = ? AND id = ?', x.o.id, r.id) ?? r);
      if (!turn.on) return { events: [], turn };
      const list = h.all(`SELECT e.id, t.pipeline_id FROM org_pl_events e JOIN org_pl_triggers t ON t.id = e.trigger_id
        WHERE e.org_id = ? AND e.status = 'queued' AND t.status = 'active' AND (e.lease_until IS NULL OR e.lease_until < ?)
        ${only.length ? `AND e.trigger_id IN (${only.map(() => '?').join(',')})` : ''} ORDER BY e.received_at LIMIT ?`, x.o.id, now(), ...only, max * 4);
      const out = [];
      for (const { id, pipeline_id } of list) {
        if (out.length >= max) break;
        const p = pipeline_id ? h.get('SELECT * FROM org_pl_pipelines WHERE id = ?', pipeline_id) : null;
        if (needsApproval(p)) continue; // (Waits for a runner holder to approve the version that uses saved connections.)
        if (!h.run("UPDATE org_pl_events SET status = 'claimed', claimed_by = ?, lease_until = ? WHERE id = ? AND status = 'queued'", r.id, now() + P.leaseMs, id).changes) continue;
        const e = h.get('SELECT e.*, t.kind, t.title, t.catch_up FROM org_pl_events e JOIN org_pl_triggers t ON t.id = e.trigger_id WHERE e.id = ?', id);
        let payload = null;
        try { payload = e.payload ? JSON.parse(open(e.payload, `kea-org-pipeline:${e.id}`)) : null; } catch { payload = null; }
        out.push({ id: e.id, trigger: e.trigger_id, kind: e.kind, title: e.title, catchUp: e.catch_up, dedupeKey: e.dedupe_key, receivedAt: e.received_at, attempts: e.attempts, leaseUntil: e.lease_until, payload,
          pipeline: p ? { id: p.id, folderId: p.folder_id, path: p.path, approvedSha: p.approved_sha, connections: J(p.connections, []) } : null });
      }
      return { events: out, turn };
    };
    let got = take();
    if (!got.events.length && wait) {
      await waitFor(x.o.id, wait, onClose);
      if (gone()) return { events: [], leaseMs: P.leaseMs, role: r.role };
      got = take();
    }
    return { events: got.events, leaseMs: P.leaseMs, role: r.role, active: got.turn.on, takeover: !!got.turn.takeover };
  });
  const myClaim = (x, eid, rid) => {
    const e = h.get('SELECT * FROM org_pl_events WHERE id = ? AND org_id = ?', String(eid), x.o.id) ?? notFound('No event with that id.');
    if (e.status !== 'claimed' || (rid && e.claimed_by !== String(rid))) throw new HttpError(409, 'This event isn’t held by this PC any more (it took too long, or the other PC took it).', { lost: true, status: e.status });
    return e;
  };
  R('POST', `${base}/events/:eid/heartbeat`, ({ me, params, body }) => {
    const x = orgFor(params.id, me, 'pipelines.runner');
    const e = myClaim(x, params.eid, body.runner);
    h.run('UPDATE org_pl_events SET lease_until = ? WHERE id = ?', now() + P.leaseMs, e.id);
    h.run('UPDATE org_pl_runners SET last_seen = ? WHERE org_id = ? AND id = ?', now(), x.o.id, e.claimed_by);
    return { leaseUntil: now() + P.leaseMs };
  });
  R('POST', `${base}/events/:eid/ack`, ({ me, params, body }) => {
    const x = orgFor(params.id, me, 'pipelines.runner');
    const e = myClaim(x, params.eid, body.runner);
    const status = ['ok', 'duplicate', 'skipped'].includes(body.status) ? body.status : 'ok';
    h.run("UPDATE org_pl_events SET status = 'done', payload = NULL, lease_until = NULL, summary = ?, error = ?, finished_at = ? WHERE id = ?", plainText(body.summary, 300) || null, status === 'ok' ? null : status, now(), e.id);
    return { ok: true };
  });
  // release: back to the queue, not counted (retryAfterMs: not before then, e.g. waiting for approval); otherwise a
  // failure, tried again up to 3 times in all.
  R('POST', `${base}/events/:eid/fail`, ({ me, params, body }) => {
    const x = orgFor(params.id, me, 'pipelines.runner');
    const e = myClaim(x, params.eid, body.runner);
    const error = plainText(body.error, 300) || 'The run failed.';
    const attempts = body.release === true ? e.attempts : e.attempts + 1;
    const giveUp = body.release !== true && (body.retry === false || attempts >= P.maxAttempts);
    const notBefore = body.release === true && Number.isFinite(body.retryAfterMs) ? now() + Math.min(3600_000, Math.max(0, body.retryAfterMs)) : null;
    if (giveUp) h.run("UPDATE org_pl_events SET status = 'failed', payload = NULL, attempts = ?, error = ?, lease_until = NULL, finished_at = ? WHERE id = ?", attempts, error, now(), e.id);
    else h.run("UPDATE org_pl_events SET status = 'queued', claimed_by = NULL, lease_until = ?, attempts = ?, error = ? WHERE id = ?", notBefore, attempts, error, e.id);
    if (!giveUp && !notBefore) wake(x.o.id);
    return { ok: true, gaveUp: giveUp, attempts };
  });
  R('GET', `${base}/runs`, ({ me, params, query }) => {
    const x = orgFor(params.id, me, ...ANY);
    const limit = Math.min(200, Math.max(1, Number(query.limit) || 50));
    const rows = h.all('SELECT e.*, t.title FROM org_pl_events e JOIN org_pl_triggers t ON t.id = e.trigger_id WHERE e.org_id = ? ORDER BY e.received_at DESC, e.rowid DESC LIMIT ?', x.o.id, limit);
    return {
      runs: rows.map((e) => ({ id: e.id, trigger: e.trigger_id, title: e.title, status: e.status, runner: e.claimed_by, attempts: e.attempts, error: e.error, summary: e.summary, receivedAt: e.received_at, finishedAt: e.finished_at })),
      waiting: h.get("SELECT COUNT(*) AS n FROM org_pl_events WHERE org_id = ? AND status = 'queued'", x.o.id).n,
    };
  });

  // ----- notify a person or a role (pipelines.notify) -----
  R('POST', `${base}/notify`, ({ me, params, body }) => {
    const x = orgFor(params.id, me, 'pipelines.notify');
    const title = plainText(body.title, 120) || bad('Give the notice a title.');
    const message = plainText(body.message, 2000);
    const target = targetPeople(x.o.id, body.to);
    const people = target.people.slice(0, P.maxRecipients);
    if (target.people.length > P.maxRecipients) bad(`That role has more than ${P.maxRecipients} people. Notify a smaller role.`);
    const w = hit(`notify:${x.o.id}`, P.notifyPerOrgHour, 3600_000, now());
    if (w) throw new HttpError(429, `Pipelines in this organization sent ${P.notifyPerOrgHour} notices in the last hour. Wait a little.`, { retryAfter: Math.ceil(w / 1000) });
    const from = plainText(body.pipeline, 120);
    const todo = body.todo && typeof body.todo === 'object' ? body.todo : null;
    const due = todo?.dueAt == null ? null : Number.isFinite(Number(todo.dueAt)) && Number(todo.dueAt) > 0 ? Number(todo.dueAt) : bad('todo.dueAt must be a time in ms.');
    const sent = [], skipped = [];
    tx(() => {
      for (const aid of people) {
        if (hit(`notify:${x.o.id}:${aid}`, P.notifyPerPersonHour, 3600_000, now())) { skipped.push(aid); continue; }
        notify(aid, 'pipelines', title, `${message}${from ? `\n\nFrom the pipeline “${from}” in ${x.o.name}.` : `\n\nFrom a pipeline in ${x.o.name}.`}`.trim(), { data: { orgId: x.o.id, pipeline: from || null } });
        if (todo) h.run('INSERT INTO org_pl_todos (id,org_id,account_id,title,detail,due_at,created_by,created_at) VALUES (?,?,?,?,?,?,?,?)', randomUUID(), x.o.id, aid, title, message.slice(0, 300), due, x.who.id, now());
        sent.push(aid);
      }
    });
    audit(x.who.id, 'org.pipeline_notify', x.o.id, { to: target.kind, sent: sent.length, skipped: skipped.length, todo: !!todo }, null);
    return { sent: sent.length, skipped: skipped.length, to: { kind: target.kind, id: target.id, name: targetName(x.o.id, target.kind, target.id) } };
  });
  R('POST', `${base}/todos/:tid/done`, ({ me, params }) => {
    const x = orgFor(params.id, me);
    const n = h.run('UPDATE org_pl_todos SET done_at = ? WHERE id = ? AND org_id = ? AND account_id = ? AND done_at IS NULL', now(), String(params.tid), x.o.id, x.who.id).changes;
    if (!n) notFound('No such to-do of yours.');
    return { ok: true };
  });

  // ----- assigned checkpoints -----
  // The runner PC (pipelines.runner) asks a person or role, with a deadline and what happens when it's missed.
  R('POST', `${base}/asks`, ({ me, params, body }) => {
    const x = orgFor(params.id, me, 'pipelines.runner');
    const target = targetPeople(x.o.id, body.to);
    const fallback = body.fallback == null ? 'remind' : ['remind', 'reassign', 'reject'].includes(body.fallback) ? body.fallback : bad('fallback must be remind, reassign or reject.');
    const fb = fallback === 'reassign' ? targetPeople(x.o.id, body.fallbackTo) : null;
    const hours = body.deadlineHours == null ? null : Number(body.deadlineHours);
    if (hours != null && (!Number.isFinite(hours) || hours < 0.05 || hours > 24 * 60)) bad('deadlineHours must be from 0.05 to 1440.');
    const rows = cleanRows(body.rows ?? []);
    if (Buffer.byteLength(JSON.stringify(rows)) > 256 * 1024) throw new HttpError(413, 'This approval is too big. Approve fewer items at a time.');
    const id = randomUUID();
    h.run('INSERT INTO org_pl_asks (id,org_id,pipeline,step,message,rows,each,to_kind,to_id,deadline_at,fallback,fallback_kind,fallback_id,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      id, x.o.id, plainText(body.pipeline, 120), plainText(body.step, 120), plainText(body.message, 2000), JSON.stringify(rows), body.each === false ? 0 : 1,
      target.kind, target.id, hours == null ? null : now() + Math.round(hours * 3600_000), fallback, fb?.kind ?? null, fb?.id ?? null, x.who.id, now());
    const a = h.get('SELECT * FROM org_pl_asks WHERE id = ?', id);
    tellAssigned(a, 'A pipeline needs your approval');
    audit(x.who.id, 'org.pipeline_ask', x.o.id, { ask: id, to: target.kind }, null);
    return { status: 201, body: { ask: askOut(a) } };
  });
  // Approvals waiting for me (or, with all=1 and pipelines.view, everyone's waiting ones).
  R('GET', `${base}/asks`, ({ me, params, query }) => {
    const x = orgFor(params.id, me);
    sweep();
    const rows = h.all("SELECT * FROM org_pl_asks WHERE org_id = ? AND status = 'waiting' ORDER BY created_at LIMIT 500", x.o.id);
    const all = query.all === '1' && (x.can('pipelines.view', null) || x.can('pipelines.runner', null));
    return { asks: rows.filter((a) => all || assignedTo(a, x.who.id)).map((a) => askOut(a, x.who.id)) };
  });
  // One approval: its creator waits here (wait=ms, a long-poll) for the decision; the people it's assigned to read it.
  R('GET', `${base}/asks/:aid`, async ({ me, params, query, gone = () => false, onClose }) => {
    const x = orgFor(params.id, me);
    let a = askRow(x.o.id, params.aid);
    if (a.created_by !== x.who.id && !assignedTo(a, x.who.id) && !x.can('pipelines.view', null)) notFound('No such approval in this organization.');
    sweep();
    a = askRow(x.o.id, params.aid);
    const wait = Math.min(P.waitMs, Math.max(0, Number(query.wait) || 0));
    if (a.status === 'waiting' && wait) {
      await new Promise((resolve) => {
        let set = askWaiters.get(a.id);
        if (!set) askWaiters.set(a.id, (set = new Set()));
        const done = () => { clearTimeout(tm); set.delete(done); if (!set.size) askWaiters.delete(a.id); resolve(); };
        const tm = setTimeout(done, wait);
        set.add(done);
        onClose?.(done);
      });
      if (gone()) return { ask: null };
      sweep(true);
      a = askRow(x.o.id, params.aid);
    }
    return { ask: askOut(a, x.who.id) };
  });
  R('POST', `${base}/asks/:aid/decide`, ({ me, params, body }) => {
    const x = orgFor(params.id, me);
    const a = askRow(x.o.id, params.aid);
    if (!assignedTo(a, x.who.id)) forbidden(a.to_kind === 'role' ? 'This approval is for people with another role.' : 'This approval is for someone else.');
    if (a.status !== 'waiting') throw new HttpError(409, a.why === 'deadline' ? 'Its deadline passed, so it was rejected.' : 'Someone already decided this.', { status: a.status });
    const rows = J(a.rows, []);
    const decisions = {}, edits = {};
    const d = body.decisions && typeof body.decisions === 'object' ? body.decisions : {};
    for (const r of rows) {
      decisions[r.key] = d[r.key] === 'approve' ? 'approve' : 'reject';
      const e = body.edits?.[r.key];
      if (e && typeof e === 'object') for (const f of r.fields) if (f.editable && typeof e[f.key] === 'string') (edits[r.key] ||= {})[f.key] = plainText(e[f.key], 20_000);
    }
    if (!rows.length) decisions._ = body.approve === false || d._ === 'reject' ? 'reject' : 'approve';
    const n = h.run("UPDATE org_pl_asks SET status = 'decided', decision = ?, decided_by = ?, decided_at = ?, why = 'decided' WHERE id = ? AND status = 'waiting'", JSON.stringify({ decisions, edits }), x.who.id, now(), a.id).changes;
    if (!n) throw new HttpError(409, 'Someone already decided this.');
    audit(x.who.id, 'org.pipeline_ask_decide', x.o.id, { ask: a.id, approved: Object.values(decisions).filter((v) => v === 'approve').length }, null);
    wakeAsk(a.id);
    return { ask: askOut(h.get('SELECT * FROM org_pl_asks WHERE id = ?', a.id), x.who.id) };
  });
  // The run stopped on the runner PC: the approval goes away.
  R('POST', `${base}/asks/:aid/cancel`, ({ me, params }) => {
    const x = orgFor(params.id, me, 'pipelines.runner');
    const a = askRow(x.o.id, params.aid);
    h.run("UPDATE org_pl_asks SET status = 'cancelled', why = 'cancelled', decided_at = ? WHERE id = ? AND status = 'waiting'", now(), a.id);
    wakeAsk(a.id);
    return { ok: true };
  });

  const timer = setInterval(() => { try { sweep(true); } catch (e) { console.error(e); } }, 60_000);
  timer.unref?.();
  return {
    handlePublic, onFileSaved, onFileDeleted, emitEvent, todoFor, sweep, P, isOrgHook: (id) => ORG_HOOK_ID.test(String(id)),
    /** An organization being deleted: its pipeline rows (inside the host's transaction). */
    forgetOrg(oid) { for (const t of ['org_pl_events', 'org_pl_triggers', 'org_pl_runners', 'org_pl_pipelines', 'org_pl_asks', 'org_pl_todos']) h.run(`DELETE FROM ${t} WHERE org_id = ?`, oid); },
    close() { clearInterval(timer); for (const s of [...waiters.values(), ...askWaiters.values()]) for (const f of [...s]) f(); },
    _test: { queue, turnOf },
  };
}
