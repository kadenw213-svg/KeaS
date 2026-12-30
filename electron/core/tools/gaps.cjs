// Gap reports (docs/contracts/stage7.md, section 4): when a task ends with "couldn't", Kea records what was missing,
// so the missing tool, connection or access gets built.
//
// A gap is noted two ways:
//   - the AI says so itself with report_gap, when it could neither do the task nor build the tool for it;
//   - a run that ends with the AI saying it can't do what was asked (and that saved no tool on the way) is noted by
//     Kea, with no AI involved.
// Every gap is kept on this PC (the person's own list, shown in Kea). Whether it also goes to Kea's developer:
//   - the owner's account: always, as written (the reports are the owner's own);
//   - everyone else: only when they switched it on (Settings → AI, "Tell Kea’s developer what Kea couldn’t do"),
//     and then with anything that could point at a person taken out (scrub.cjs), here and again on the server;
//   - a Kea account server that doesn't take gap reports yet: kept here only.
// No Electron in createGaps: the file, the clock and the sending are handed in, so the tests use it as it is.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { scrub } = require('./scrub.cjs');

const NEEDS = ['tool', 'connection', 'access', 'other'];
const MAX_KEPT = 300;
// The AI saying it can't do what was asked (the automatic problem reports used the same words before Stage 7).
const CANT = /\b(?:I|Kea)(?:\s+(?:can(?:no|['’])t|could(?:\s+no|n['’])t|am not able to|am unable to|was(?:\s+no|n['’])t able to|was unable to|have no way to|don['’]t have (?:a|any) (?:tool|way))|['’]m (?:not able|unable) to)\s+(?:do|add|make|create|edit|change|open|access|read|run|insert|export|import|send|connect|draw|record|play|convert|move|delete|upload|download|post|schedule|set|turn|use|build|generate|attach|print|search|browse|get|find (?:a|any) way|fetch|reach|sign|log|finish|complete|check|look|that|this|it)\b|\bthere['’]s no (?:tool|way|feature|option) (?:in Kea |here )?(?:to|for)\b|\b(?:isn['’]t|is not|aren['’]t|are not) (?:supported|possible) (?:in|by|with) Kea\b|\bKea doesn['’]t (?:support|have|let)\b/i;

const one = (s, max) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, max);

/** The sentence in an answer that says the AI couldn't, or '' when it doesn't say so. */
function cantSentence(text) {
  const t = String(text || '');
  const m = CANT.exec(t);
  if (!m) return '';
  // (The sentence around the match: back to the last full stop or line break, on to the next.)
  const before = t.slice(0, m.index);
  const start = Math.max(before.lastIndexOf('. '), before.lastIndexOf('\n'), before.lastIndexOf('! '), before.lastIndexOf('? ')) + 1;
  const rest = t.slice(m.index);
  const end = rest.search(/[.!?](\s|$)|\n/);
  return one(t.slice(start, end < 0 ? t.length : m.index + end + 1), 400);
}

/**
 * o.file     where the list is kept
 * o.mode()   'owner' | 'optin' | 'off': whether a gap also goes to Kea's developer, and how
 * o.send(body) → Promise<{ sent: boolean, why? }>   (the Kea account: POST /v1/ai-reports, category "gap")
 * o.onChange(gap), o.now
 */
function createGaps(o) {
  const now = o.now || (() => Date.now());
  let list = null;
  const sending = new Set();
  function load() {
    if (list) return list;
    try {
      const j = JSON.parse(fs.readFileSync(o.file, 'utf8'));
      list = Array.isArray(j) ? j : [];
    } catch {
      list = [];
    }
    return list;
  }
  function save() {
    try {
      fs.mkdirSync(path.dirname(o.file), { recursive: true });
      const tmp = `${o.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(list));
      fs.renameSync(tmp, o.file);
    } catch {}
  }

  /** What goes to Kea's developer for a gap, by how this person shares them; null: nothing does. */
  function outgoing(g, mode) {
    if (mode !== 'owner' && mode !== 'optin') return null;
    const clean = mode === 'owner' ? (s, max) => one(s, max) : (s, max) => scrub(s).slice(0, max);
    return {
      category: 'gap',
      request: clean(g.wanted, 300) || '(not said)',
      problem: clean(g.missing, 800) || '(not said)',
      need: g.need,
      place: g.kind === 'job' ? 'job' : 'chat',
      ...(g.model && /^[a-z0-9][a-z0-9.-]*$/.test(g.model) ? { model: g.model.slice(0, 60) } : {}),
      ...(g.tools.length ? { tools: g.tools.slice(0, 8).map((name) => ({ name, error: '' })) } : {})
    };
  }

  /**
   * Note a gap. → the gap as kept, or null when the same one was noted in the last day.
   *   a: { chat, kind: 'chat' | 'job', wanted, missing, need, tools: [names], engine, model, auto }
   */
  function note(a) {
    const g = {
      id: `g${crypto.randomBytes(4).toString('hex')}`,
      at: now(),
      chat: String(a.chat || ''),
      kind: a.kind === 'job' ? 'job' : 'chat',
      wanted: one(a.wanted, 600),
      missing: one(a.missing, 1200),
      need: NEEDS.includes(a.need) ? a.need : 'other',
      tools: [...new Set((Array.isArray(a.tools) ? a.tools : []).map((t) => String(t)).filter((t) => /^[a-z][a-z0-9_]{0,59}$/.test(t)))].slice(0, 8),
      engine: one(a.engine, 40),
      model: one(a.model, 60),
      auto: a.auto === true,
      sent: false
    };
    if (!g.missing) throw new Error('Say what was missing.');
    const all = load();
    if (all.some((x) => x.wanted === g.wanted && x.missing === g.missing && g.at - x.at < 86_400_000)) return null;
    all.push(g);
    if (all.length > MAX_KEPT) all.splice(0, all.length - MAX_KEPT);
    save();
    const p = deliver(g);
    sending.add(p);
    p.finally(() => sending.delete(p));
    return g;
  }

  async function deliver(g) {
    let r = { sent: false, why: 'Kept on this PC only.' };
    try {
      const body = outgoing(g, o.mode ? o.mode() : 'off');
      if (body && o.send) r = (await o.send(body)) || r;
    } catch (e) {
      r = { sent: false, why: String((e && e.message) || e).slice(0, 200) };
    }
    g.sent = r.sent === true;
    if (!g.sent && r.why) g.why = String(r.why).slice(0, 200);
    save();
    try {
      o.onChange?.(g);
    } catch {}
  }

  /** The gaps kept here, newest first. */
  const all = ({ since = 0, limit = 100 } = {}) => load().filter((g) => g.at >= since).slice(-Math.max(1, Math.min(MAX_KEPT, limit))).reverse();
  function remove(id) {
    const l = load();
    const i = l.findIndex((g) => g.id === String(id));
    if (i < 0) return false;
    l.splice(i, 1);
    save();
    return true;
  }
  /** Every report on its way has gone or failed (tests). */
  const settled = () => Promise.all([...sending]);

  return { note, list: all, remove, outgoing, settled };
}

/** The AI's own way to note a gap. */
function records(gaps, o = {}) {
  return [
    {
      id: 'report_gap',
      title: 'Note what Kea couldn’t do',
      effect: 'read',
      tags: ['gap', 'missing', 'cant', 'report', 'tool', 'connection'],
      description: 'Note that Kea couldn’t do what the person asked, and what was missing, so it gets built. Use it once, at the end, only when you could not do the task after trying the other ways (another tool, a search for how it is done, the page itself in Kea’s browser) AND could not build what it needs (save_tool for a missing tool, connect_service for a missing connection): say what they wanted in general terms and exactly what was missing (the tool, the connection, the access, or what stopped you). Not for a request you finished another way, a question, or something the person decided against. Then tell them plainly what you couldn’t do.',
      input_schema: {
        type: 'object',
        properties: {
          wanted: { type: 'string', description: 'What the person wanted done, in a sentence' },
          missing: { type: 'string', description: 'What was missing or stopped it, as exactly as you can' },
          need: { type: 'string', enum: NEEDS, description: 'tool: Kea has no tool for it and one couldn’t be written. connection: a service that couldn’t be connected. access: Kea isn’t allowed (a limit, a cap, a refusal). other' }
        },
        required: ['wanted', 'missing']
      },
      run(input, ctx) {
        const chat = String(ctx?.chat || ctx?.scope?.chat || ctx?.scope?.tab || '');
        const g = gaps.note({ chat, kind: /^job:/.test(chat) ? 'job' : 'chat', wanted: input.wanted, missing: input.missing, need: input.need, ...(o.about ? o.about(chat) : {}) });
        o.reported?.(chat);
        return g ? 'Noted. Now tell the person what you couldn’t do and what it would take.' : 'Already noted.';
      }
    }
  ];
}

// ---------- In Kea (the main process) ----------
let here = null;
let deps = { getWindow: () => null, log: () => {} };
const get = () => here;

/** How this person's gaps are shared: the owner's always, others only when they switched it on. */
function modeHere() {
  try {
    if (require('../account/hub.cjs').cached()?.owner === true) return 'owner';
  } catch {}
  try {
    return require('../settings.cjs').get('assistant.gapReports', false) === true ? 'optin' : 'off';
  } catch {
    return 'off';
  }
}
async function sendHere(body) {
  const hub = require('../account/hub.cjs');
  if (!hub.signedIn()) return { sent: false, why: 'Not signed in to a Kea account.' };
  // (A Kea account server from before gap reports refuses the kind: nothing is sent to it.)
  if (!(await hub.accountFeatures().catch(() => [])).includes('gapReports')) return { sent: false, why: 'The Kea account server doesn’t take these yet.' };
  await hub.req('POST', '/v1/ai-reports', body);
  return { sent: true };
}

function register(ipcMain, o = {}) {
  deps = { ...deps, ...o };
  const { app } = require('electron');
  const { handleApp } = require('../ipc/ipcGuard.cjs');
  const tools = require('./index.cjs');
  const adapter = require('../engine/adapter.cjs');
  here = createGaps({
    file: path.join(app.getPath('userData'), 'core', 'gaps.json'),
    mode: modeHere,
    send: sendHere,
    onChange: (gap) => {
      const w = deps.getWindow();
      if (w && !w.isDestroyed()) w.webContents.send('gaps:event', { type: 'gap', gap });
    }
  });

  // What each run is, while it is on: when it began, and whether its AI noted a gap itself.
  const runs = new Map(); // run id -> { at, chat, engine, model, wanted }
  const reported = new Set(); // chats whose AI called report_gap in the run that is on
  const skipped = (spec) => !spec || spec.tools === 'none' || !spec.chat || /^(pipeline|grade|connect):/.test(String(spec.chat));
  const aboutChat = (chat) => {
    const r = [...runs.values()].reverse().find((x) => x.chat === chat);
    return r ? { engine: r.engine, model: r.model } : {};
  };
  tools.registry.add('gaps', records(here, { about: aboutChat, reported: (chat) => reported.add(chat) }), { tags: ['gap'], when: (scope) => !!scope?.tab && !scope.none && !scope.only && !scope.outside && !scope.file && !scope.refs && !/^(pipeline|grade|connect):/.test(String(scope.tab)) });
  adapter.hook({
    before(spec, id) {
      if (skipped(spec)) return;
      const chat = String(spec.chat);
      const last = [...(Array.isArray(spec.content) ? spec.content : [])].reverse().find((b) => b && b.type === 'text' && b.text);
      runs.set(id, { at: Date.now(), chat, engine: spec.engine || 'claude-code', model: spec.model || '', wanted: tools.said(chat) || String(last?.text || '').trim().split(/\n\s*\n/).pop() || '' });
      if (runs.size > 200) runs.delete(runs.keys().next().value);
    },
    after(id, _spec, outcome) {
      const r = runs.get(id);
      if (!r) return;
      runs.delete(id);
      const told = reported.delete(r.chat);
      try {
        if (told || !outcome || outcome.error || outcome.stopped) return;
        const missing = cantSentence(outcome.text);
        if (!missing) return;
        const st = tools.gate.stats(r.chat, r.at);
        // (It wrote the tool it was missing: not a gap.)
        if (st.log.some((e) => e.ok && (e.tool === 'save_tool' || e.tool === 'edit_tool'))) return;
        const failed = [...new Set(st.log.filter((e) => !e.ok).map((e) => e.tool))];
        here.note({ chat: r.chat, kind: /^job:/.test(r.chat) ? 'job' : 'chat', wanted: r.wanted, missing, need: failed.length ? 'access' : 'tool', tools: failed, engine: r.engine, model: r.model, auto: true });
      } catch (e) {
        deps.log('gaps', 'a gap couldn’t be noted:', String((e && e.message) || e));
      }
    }
  });

  const wrap = (f) => async (_e, ...a) => {
    try {
      return { ok: true, value: await f(...a) };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  };
  handleApp(ipcMain, 'gaps:list', wrap((a) => ({ gaps: here.list(a && typeof a === 'object' ? a : {}), sharing: modeHere() })));
  handleApp(ipcMain, 'gaps:remove', wrap((id) => here.remove(String(id || ''))));
}

module.exports = { createGaps, records, register, get, cantSentence, CANT, NEEDS, _test: { send: sendHere, mode: modeHere } };
