// "Take me to …" (Stage 18): the main process's half. It keeps a list of everything Kea can open, answers what the
// person said from that list with no AI (resolve.cjs), and only when more than one thing fits asks the AI one small
// question: what was said and the few candidates, never the chat or the vault.
//
//   createGoto({ sources, ai, setting, now })   no Electron: the tests open it with their own parts
//     .resolve({ text, extra?, ai?, choose? })   → { how, sure, pick, list, ms, go, work, natural, aiMs? }
//         how    'local' (no AI) | 'ai' (the AI picked among `list`) | 'none' (nothing fits)
//         extra  candidates only the window knows: its open tabs and the Settings pages
//         ai     false: never ask the AI (the bar while typing)
//         choose one of `list`'s ids: the choice is made, by the person or by the chat's own AI
//         skip   ids that are never the answer: the chat that is asking (its title is the request itself)
//     .warm()                                     builds the list ahead, so the first answer doesn't wait for it
//   register(ipcMain, { getWindow, log, recent })  the real sources, the one small AI call, window.api.goto
//   The AI's own tool, go_to, is tool.cjs: every engine has it, a voice call too.
//
// The sources: the core's places and each loaded pack's, workspaces, chats, recent files, files in the workspaces and
// in Desktop, Documents and Downloads (by name only), the dates feed (School's work and exams, Work's shifts, the
// person's events), notes in every project, links kept in notes (Personal's saved links are lines of a note), site
// and app memory with the sites a sign-in is saved for, and the sites a pack offers by name (School's class site). Each is kept for a short while and rebuilt in the
// background, so an answer never waits on a slow folder.
'use strict';
const path = require('path');
const R = require('./resolve.cjs');

/** How long the one AI call may take. Past it the answer is the list, for the person to pick from. */
const AI_WAIT_MS = 2500;
/** How long a first answer waits for a source that has never been built. */
const FIRST_WAIT_MS = 1200;
const TTL = { places: 5_000, workspaces: 10_000, chats: 5_000, recent: 5_000, dates: 20_000, notes: 30_000, sites: 30_000, offered: 5_000, files: 120_000 };
const LABEL = { place: 'place in Kea', setting: 'settings page', workspace: 'workspace', file: 'file', tab: 'open file', chat: 'chat', date: 'dated item', note: 'note', site: 'website', link: 'saved link' };

/** What leaves this module for the window: no working fields. */
const shown = (c) => ({ id: c.id, type: c.type, title: c.title, ...(c.hint ? { hint: c.hint } : {}), label: LABEL[c.type] || c.type, target: c.target });

function createGoto(o = {}) {
  const now = o.now || Date.now;
  const setting = o.setting || ((_k, d) => d);
  const sources = o.sources || {};
  const kept = new Map(); // name → { list, at, building }

  function build(name) {
    const k = kept.get(name) || { list: null, at: 0, building: null };
    kept.set(name, k);
    if (k.building) return k.building;
    k.building = Promise.resolve()
      .then(() => sources[name]())
      .then((list) => {
        k.list = (Array.isArray(list) ? list : []).filter((c) => c && c.id && c.title && c.target);
        k.at = now();
      })
      .catch((e) => {
        o.log?.('goto', `${name} could not be listed:`, String(e?.message || e));
        if (!k.list) k.list = [];
        k.at = now();
      })
      .finally(() => {
        k.building = null;
      });
    return k.building;
  }
  const stale = (name) => {
    const k = kept.get(name);
    return !k || !k.list || now() - k.at > (TTL[name] ?? 15_000);
  };
  const wait = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(r, ms).unref?.())]);

  /** Every candidate there is right now. A source never built is waited for (briefly); a stale one is rebuilt behind. */
  async function candidates({ fresh = false } = {}) {
    const names = Object.keys(sources);
    const first = [];
    const behind = [];
    for (const n of names) {
      if (!kept.get(n)?.list) {
        // (Waited for once. A folder that is still being read after that is simply not in the answer yet.)
        const p = build(n);
        if (!kept.get(n).waited) first.push(p);
        kept.get(n).waited = true;
      } else if (stale(n)) behind.push(build(n));
    }
    if (first.length) await wait(Promise.all(first), FIRST_WAIT_MS);
    if (fresh && behind.length) await wait(Promise.all(behind), FIRST_WAIT_MS);
    return { all: names.flatMap((n) => kept.get(n)?.list || []), behind: behind.length > 0 && !fresh };
  }

  function local(asked, all, extra) {
    const ranked = R.rank(asked, [...extra, ...all], now());
    return R.decide(ranked);
  }

  async function resolve(a = {}) {
    const t0 = now();
    const asked = R.parse(a.text, t0);
    const extra = (Array.isArray(a.extra) ? a.extra : []).filter((c) => c && c.id && c.title && c.target).slice(0, 400);
    const base = { go: asked.go, work: asked.work, natural: asked.natural };
    const done = (r) => ({ ...base, ...r, pick: r.pick ? shown(r.pick) : null, list: (r.list || []).map(shown), ms: now() - t0 });
    if (!asked.words.length && !asked.kinds.length && !asked.time && !asked.due && !asked.next) return done({ how: 'none', sure: false, pick: null, list: [] });

    const skip = new Set((Array.isArray(a.skip) ? a.skip : []).map(String));
    const kept = (list) => (skip.size ? list.filter((c) => !skip.has(c.id)) : list);
    let got = await candidates();
    let d = local(asked, kept(got.all), extra);
    // (Not found or not sure, and some of the list was a little old: once more on a fresh one.)
    if (!d.sure && got.behind) {
      got = await candidates({ fresh: true });
      d = local(asked, kept(got.all), extra);
    }
    if (!d.pick) return done({ how: 'none', sure: false, pick: null, list: [] });
    // (The choice is already made: by the person in the bar's list, or by the chat's AI from the list it was given.)
    if (a.choose) {
      const c = d.list.find((x) => x.id === a.choose) || [...extra, ...got.all].find((x) => x.id === a.choose);
      if (c) return done({ how: 'local', sure: true, pick: c, list: d.list });
    }
    if (d.sure || d.list.length < 2) return done({ how: 'local', sure: d.sure, pick: d.pick, list: d.list });
    if (a.ai === false || !o.ai || setting('goto.ai', true) === false) return done({ how: 'local', sure: false, pick: d.pick, list: d.list });

    // More than one fits: one small question, with a limit on how long it may take.
    const t1 = now();
    const q = R.pickPrompt(asked.text, d.list.map(shown));
    const stop = new AbortController();
    let answer = null;
    try {
      answer = await Promise.race([o.ai({ ...q, signal: stop.signal }), new Promise((r) => setTimeout(() => r({ timedOut: true }), AI_WAIT_MS).unref?.())]);
    } catch (e) {
      answer = { error: String(e?.message || e) };
    }
    if (answer?.timedOut) stop.abort();
    const aiMs = now() - t1;
    const i = answer && typeof answer.text === 'string' ? R.pickAnswer(answer.text, d.list.length) : -1;
    if (i >= 0) return done({ how: 'ai', sure: true, pick: d.list[i], list: d.list, aiMs });
    // (No answer in time, no AI to ask, or "none of these": the list is the answer, for the person to pick from.)
    return done({ how: 'local', sure: false, pick: d.pick, list: d.list, aiMs, ...(answer?.timedOut ? { aiTimedOut: true } : {}) });
  }

  return {
    resolve,
    warm: () => Promise.all(Object.keys(sources).map((n) => build(n))).then(() => undefined),
    /** A source changed (a chat was renamed, a note written): its list is rebuilt at the next question. */
    changed(name) {
      for (const n of name ? [name] : [...kept.keys()]) if (kept.get(n)) kept.get(n).at = 0;
    },
    _kept: kept
  };
}

// ---------- The real sources ----------
const clip = (s, n) => (String(s || '').length > n ? `${String(s).slice(0, n - 1)}…` : String(s || ''));
const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

/** Files a person would ask for by name: what Kea's editors open. */
const FILE_EXT = /\.(?:docx?|docm|odt|rtf|md|txt|kea[a-z]*|xlsx?|xlsm|csv|ods|pptx?|odp|pdf|png|jpe?g|gif|webp|mp4|mov|mkv|webm|mp3|wav|m4a|html?|json|py|js|ts|tex)$/i;
const SKIP_DIR = /^(?:\.|_|\$|~)|^(?:node_modules|AppData|Application Data|Library|venv|__pycache__|dist|build|release|target|obj|bin)$/i;

/**
 * File names under the roots, breadth first: at most `max` files, `depth` folders down, and `ms` of looking. Names
 * only: nothing is opened.
 */
async function walkFiles(roots, { max = 6000, depth = 5, ms = 2500, fs = require('fs'), now = Date.now } = {}) {
  const t0 = now();
  const out = [];
  const seen = new Set();
  let level = roots.filter(Boolean).map((r) => path.resolve(r));
  for (let d = 0; d <= depth && level.length && out.length < max; d++) {
    const next = [];
    for (const dir of level) {
      if (out.length >= max || now() - t0 > ms) return out;
      const key = dir.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      let entries = [];
      try {
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        if (e.isDirectory()) {
          if (!SKIP_DIR.test(e.name)) next.push(path.join(dir, e.name));
        } else if (e.isFile() && FILE_EXT.test(e.name) && !/^(?:\.|~\$)/.test(e.name)) {
          out.push({ path: path.join(dir, e.name), name: e.name, dir });
          if (out.length >= max) break;
        }
      }
    }
    level = next;
  }
  return out;
}

const fileCandidate = (f, at) => ({ id: `file:${f.path.toLowerCase()}`, type: 'file', title: f.name, also: path.basename(f.dir || path.dirname(f.path)), hint: clip(f.dir || path.dirname(f.path), 60), ...(at ? { at } : {}), target: { go: 'file', path: f.path } });

/** Links written in a note: "[name](https://…)". */
function linksIn(body) {
  const out = [];
  for (const m of String(body || '').matchAll(/\[([^\]\n]{1,120})\]\((https?:\/\/[^\s)]{4,600})\)/g)) out.push({ title: m[1].trim(), url: m[2] });
  return out;
}

/** The sources over the running app. `d`: the parts, so a test can stand in for any of them. */
function realSources(d) {
  const day = (n) => R.dayOf(Date.now() + n * 864e5);
  return {
    places() {
      const core = [
        { place: 'home', title: 'New chat', also: 'home start' },
        { place: 'files', title: 'Files', also: 'folders browse' },
        { place: 'calendar', title: 'Calendar', also: 'agenda dates month week' },
        { place: 'alerts', title: 'Alerts', also: 'notifications inbox' },
        { place: 'notes', title: 'Notes', also: 'workspace notes' },
        { place: 'about-me', title: 'What Kea knows about you', also: 'about me profile memory' }
      ];
      const packs = d.packs().filter((p) => p.loaded && p.manifest);
      const list = core.map((p) => ({ id: `place:${p.place}`, type: 'place', title: p.title, also: p.also, target: { go: 'place', place: p.place } }));
      list.push({ id: 'place:settings', type: 'place', title: 'Settings', also: 'preferences options', target: { go: 'settings' } });
      for (const p of packs) {
        for (const s of p.manifest.screens || []) if (s.id === 'studio') list.push({ id: 'place:studio', type: 'place', title: 'Pipelines', also: 'automations workflows', target: { go: 'place', place: 'studio' } });
        for (const pl of p.manifest.places || []) list.push({ id: `place:${pl.id}`, type: 'place', title: `${p.name}: ${pl.label}`, also: p.id, target: { go: 'place', place: pl.id } });
      }
      return list;
    },
    workspaces: () => d.spaces().map((s) => ({ id: `workspace:${s.name.toLowerCase()}`, type: 'workspace', title: s.name, also: 'workspace', hint: 'Workspace', target: { go: 'workspace', name: s.name, ...(s.builtin ? { pack: s.builtin } : {}) } })),
    // (Not a chat that was only someone asking to go somewhere: Kea names a chat after its first message, so "open my
    // bank" would find the chat called that, every time after the first, in place of the bank.)
    chats: () => d.chats().filter((c) => !(R.GO.test(String(c.title || '')) && (Number(c.turns) || 0) <= 2)).map((c) => ({ id: `chat:${c.id}`, type: 'chat', title: c.title, hint: clip(c.project ? path.basename(String(c.project)) : 'Home', 40), at: c.updatedAt, target: { go: 'chat', chat: c.id } })),
    recent: () => d.recent().map((r) => fileCandidate({ path: r.path, name: r.name || path.basename(r.path), dir: path.dirname(r.path) }, r.openedAt)),
    async files() {
      const recent = new Set(d.recent().map((r) => String(r.path).toLowerCase()));
      return (await walkFiles(d.roots())).filter((f) => !recent.has(f.path.toLowerCase())).map((f) => fileCandidate(f));
    },
    async dates() {
      const items = await d.dates({ from: day(-30), to: day(120) });
      return items.map((it) => ({
        id: `date:${it.pack}:${it.id}:${it.date}`,
        type: 'date',
        title: it.title,
        also: it.group || '',
        kind: it.kind,
        date: it.date,
        ...(it.dateEnd ? { dateEnd: it.dateEnd } : {}),
        ...(it.done ? { done: true } : {}),
        hint: [it.group, it.date].filter(Boolean).join(' · '),
        same: `${it.pack}|${it.kind}|${it.title}|${it.group || ''}`,
        target: { go: 'date', pack: it.pack, item: it.id, day: it.date, ...(it.open ? { open: it.open } : {}) }
      }));
    },
    notes() {
      const v = d.vault();
      const out = [];
      for (const p of v.projects()) {
        const list = v.notes.list(p).slice(0, 400);
        for (const n of list) {
          if (n.kind === 'session') continue;
          out.push({ id: `note:${p.id}:${n.id}`, type: 'note', title: n.title, hint: `${p.name} · note`, at: Date.parse(n.updated) || 0, target: { go: 'note', project: p.id, note: n.id } });
        }
        // (Links kept in notes: Personal's "Links" note is one of them.)
        for (const n of list.slice(0, 120)) {
          let body = '';
          try {
            body = v.notes.read(p, n.id)?.body || '';
          } catch {}
          for (const l of linksIn(body).slice(0, 80)) out.push({ id: `link:${l.url}`, type: 'link', title: l.title, also: hostOf(l.url), hint: hostOf(l.url), target: { go: 'url', url: l.url } });
        }
      }
      return out;
    },
    sites() {
      const v = d.vault();
      const out = [];
      const have = new Set();
      for (const kind of ['site', 'app']) {
        for (const m of v.memory.list(kind)) {
          const mem = v.memory.read(kind, m.key);
          const first = mem.urls[0]?.url || (kind === 'site' ? `https://${m.key}` : '');
          const host = hostOf(first) || m.key;
          have.add(host.toLowerCase());
          // (What Kea wrote down about the site answers too: "where I enroll" finds the site whose notes say so.)
          if (first) out.push({ id: `site:${kind}:${m.key}`, type: 'site', title: mem.title, also: `${host} ${clip(mem.body, 600)}`, hint: host, target: { go: 'url', url: first } });
          for (const u of mem.urls) out.push({ id: `site:${kind}:${m.key}:${u.url}`, type: 'site', title: u.title || mem.title, also: `${mem.title} ${host}`, hint: `${mem.title} · ${hostOf(u.url)}`, target: { go: 'url', url: u.url } });
        }
      }
      // (A site Kea has a sign-in saved for, by its address. Never the user name or the password.)
      for (const l of d.logins()) {
        const host = String(l.site || '').toLowerCase();
        if (!host || have.has(host)) continue;
        have.add(host);
        out.push({ id: `site:login:${host}`, type: 'site', title: host, also: host.split('.').join(' '), hint: 'Saved sign-in', target: { go: 'url', url: `https://${host}` } });
      }
      return out;
    },
    /**
     * Places a pack offers by what people call them (`goto.places`): School's class site is "my school site", and it
     * opens signed in. Each: { title, names?, also?, hint?, url }; `names` are other things people call it ("College
     * site"), each as good as the title.
     */
    async offered() {
      const out = [];
      for (const list of await Promise.all(d.offered ? d.offered() : [])) {
        for (const p of Array.isArray(list) ? list : []) {
          if (!p || !p.title || !/^https?:\/\//i.test(String(p.url || ''))) continue;
          const names = [p.title, ...(Array.isArray(p.names) ? p.names : [])].map(String).filter(Boolean).slice(0, 12);
          names.forEach((title, i) => out.push({ id: `site:offered:${p.url}${i ? `:${i}` : ''}`, type: 'site', title, also: `${p.also || ''} ${hostOf(p.url)}`, hint: p.hint || hostOf(p.url), target: { go: 'url', url: String(p.url) } }));
        }
      }
      return out;
    }
  };
}

// ---------- Electron side ----------
let here = null;

/**
 * The one small AI call: on the chosen engine, the easy model when the person set one for easy work, no tools, low
 * effort. Recorded like every AI call, under its own feature name ("take-me-to"), so the usage review can see it.
 */
async function askAi({ system, prompt, signal }) {
  const crypto = require('crypto');
  const governor = require('../governor/index.cjs').get();
  const choice = require('../engine/engineChoice.cjs').chosen();
  const placed = governor.place({ engine: choice.engine, model: choice.model, easy: true, ready: [] });
  const conv = `goto-${crypto.randomUUID().slice(0, 12)}`;
  const run = require('../engine/adapter.cjs').start({
    engine: placed.engine,
    chat: `goto:${conv}`,
    content: [{ type: 'text', text: prompt }],
    system,
    ...(placed.model ? { model: placed.model } : {}),
    effort: 'low',
    tools: 'none',
    title: 'Finding where to go',
    tags: { feature: 'take-me-to', call: { feature: 'take-me-to', reason: 'pick among places', conv, kind: 'other' } }
  });
  const stop = () => {
    try {
      run.stop();
    } catch {}
  };
  if (signal) {
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  }
  const out = (await run.done) || {};
  if (out.error || out.stopped) return { error: out.error || 'stopped' };
  return { text: out.text || '' };
}

function register(ipcMain, o = {}) {
  const { app } = require('electron');
  const { handleApp } = require('../ipc/ipcGuard.cjs');
  const settings = require('../settings.cjs');
  const spaces = require('../vault/spaces.cjs');
  const safe = (fn, d) => {
    try {
      return fn();
    } catch {
      return d;
    }
  };
  here = createGoto({
    log: o.log,
    setting: (k, d) => settings.get(k, d),
    ai: askAi,
    sources: realSources({
      packs: () => safe(() => require('../packs/loader.cjs').list(), []),
      spaces: () => safe(() => spaces.list(spaces.homeHere()), []),
      chats: () => safe(() => require('../chats/index.cjs').op('list', { limit: 500 }), []),
      recent: () => safe(() => (o.recent ? o.recent() : []), []),
      // (The workspaces, and where the bar's "inside files" search looks: Desktop, Documents and Downloads, or a
      // development copy's own folders.)
      roots: () => [safe(() => spaces.homeHere(), ''), ...safe(() => require('../tools/builtin/search.cjs').defaultRoots(), [])],
      dates: (q) => require('../dates/index.cjs').items(q),
      vault: () => require('../vault/index.cjs').get().vault,
      logins: () => safe(() => require('../logins/vault.cjs').main().list(), []),
      offered: () => safe(() => require('../packs/loader.cjs').askAll('goto.places'), [])
    })
  });
  handleApp(ipcMain, 'goto:resolve', async (_e, a) => {
    try {
      return { ok: true, value: await here.resolve(a && typeof a === 'object' ? a : {}) };
    } catch (e) {
      return { ok: false, error: String(e?.message || e) };
    }
  });
  // What changes the list: asked again at the next question, not on a timer.
  safe(() => require('../dates/index.cjs').onChanged(() => here.changed('dates')));
  safe(() => require('../packs/loader.cjs').onChange(() => (here.changed('places'), here.changed('workspaces'), here.changed('offered'))));
  // Built once shortly after Kea is up (never in a hidden worker copy), so the first "take me to" is as quick as the rest.
  if (!process.env.KEA_WORKER_JOB) setTimeout(() => void here.warm().catch(() => {}), app.isPackaged ? 6000 : 1500).unref?.();
}

module.exports = { createGoto, realSources, walkFiles, linksIn, register, askAi, AI_WAIT_MS, get: () => here };
