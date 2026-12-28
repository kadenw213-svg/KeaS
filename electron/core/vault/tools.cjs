// The vault's tools: how the AI reads and keeps what a project knows (docs/contracts/stage6.md, section 6).
// One registry family, "vault". Two are always loaded (vault_search, vault_save); the rest are found when needed.
// Results are short: what changed and where, never the note read back.
//
// No Electron in here: records(api) is handed the vault's parts, so the tests run the tools as they are.
//   api: { vault, attached, filing, projectFor(scope, input) → project id, refreshSoon?(project),
//          readListed?(item, chat) → { title, text } | { why } | null: a listed link read now (vault/linkCards.cjs) }
'use strict';
const path = require('path');

const clip = (s, n) => (String(s).length > n ? `${String(s).slice(0, n - 1).trimEnd()}…` : String(s));
const PROJECT = { project: { type: 'string', description: 'Another project by name (default: this chat’s project)' } };
const READ_MAX = 24_000;
const googleRef = require('../connect/googleRef.cjs');

/**
 * The Google file an attached item (or a path or link given in its place) really is, or null: a Drive-for-desktop
 * shortcut on this PC (Schedule.gsheet) or a Google link. Such a thing has no words of its own on this PC: it is read
 * from Google, as it is now, through the Google tools.
 */
function googleOf(item) {
  const file = item?.path || item?.ref?.path || '';
  if (googleRef.isShortcut(file)) return { file, kind: googleRef.kindOfExt(file) };
  const url = item?.ref?.url || '';
  const u = url ? googleRef.fromUrl(url) : null;
  if (u) return { file: url, kind: u.kind };
  if (item?.kind === 'cloud' && item.ref?.provider === 'google' && item.ref.id) return { file: String(item.ref.id), kind: 'file' };
  return null;
}
/** Read a Google file through the Google tools (the gate, the file window and the outside-text mark are theirs). */
async function readGoogle(g, title, ctx) {
  const tool = g.kind === 'script' ? 'google_apps_script_read' : 'drive_read';
  const out = ctx?.call ? await ctx.call(tool, g.kind === 'script' ? { script: g.file } : { file: g.file }) : null;
  if (out && out.ok) return out.text;
  // (Google isn't connected: its tools aren't offered at all.)
  if (!out || /no tool called/i.test(String(out.text || ''))) return { ok: false, text: `${title} is a Google ${googleRef.KINDS[g.kind]?.word || 'file'}, read from Google itself, and Google isn’t connected in Kea yet. Connect it now (connect_service with service "Google"), then read this again.` };
  return { ok: false, text: String(out.text || `Kea couldn’t read ${title} from Google.`) };
}

/** The family's scopes: an ordinary chat, and a project's own scope. Never a chat limited to its own tools or an outside app. */
const when = (scope) => !scope?.none && !scope?.only && !scope?.outside && !scope?.file && !(!scope?.tab && scope?.refs && !scope?.project);

function records(api) {
  const { vault, attached, filing } = api;
  const P = (ctx, input) => vault.project(api.projectFor(ctx?.scope || {}, input || {}, ctx?.chat || ''));
  const chatOf = (ctx) => String(ctx?.chat || ctx?.scope?.chat || ctx?.scope?.tab || '');
  const hitLine = (h, here) => `- ${h.kind === 'note' ? `note ${h.id}` : h.kind === 'attached' ? `attached:${h.id}` : h.kind === 'site' || h.kind === 'app' ? `${h.kind} ${h.id}` : h.kind}${h.project !== here ? ` (project ${h.project || 'Home'})` : ''} “${h.title}”${h.linkedFrom ? ` (linked from ${h.linkedFrom})` : ''}: ${h.snippet}`;

  const standing = (p) => standingOf(vault, p);
  /** The brief, what is attached and the notes there are: what a chat starts from. */
  function overview(p, max = 4000) {
    const brief = vault.brief.read(p).text.trim();
    const items = attached.list(p);
    const notes = vault.notes.list(p);
    const topic = notes.filter((n) => n.kind === 'note' || n.kind === 'file');
    const others = notes.length - topic.length;
    const parts = [`Project: ${p.name}`, brief ? `Brief:\n${brief}` : 'Brief: none yet. (Write one with vault_write, note "brief": what this project is, in a few lines.)', ...standing(p)];
    if (items.length) parts.push(`Attached (${items.length}):\n${items.slice(0, 40).map((i) => `- ${i.title} [${i.kind}${i.gone ? ', missing' : ''}] attached:${i.id}`).join('\n')}`);
    if (topic.length) parts.push(`Notes (${topic.length}):\n${topic.slice(0, 60).map((n) => `- ${n.id}: ${n.title}${n.stale ? ' (may be out of date)' : ''}`).join('\n')}`);
    if (others) parts.push(`Also ${others} older session, pipeline and card note${others === 1 ? '' : 's'} (vault_search finds them).`);
    return clip(parts.join('\n\n'), max);
  }

  const list = [
    {
      id: 'vault_search',
      title: 'Search the notes',
      pinned: true,
      effect: 'read',
      description:
        'Search what Kea has kept for this project: its notes, its brief, what is attached, and (with whole: true) every project, the notes about sites and apps, and what Kea knows about the person. Returns the best matches with a few lines each; read one whole with vault_read. An empty query lists the brief, the attached items and the notes. Look here before asking the person for something they may have said before.',
      input_schema: { type: 'object', properties: { query: { type: 'string', description: 'A few words; empty for the overview' }, whole: { type: 'boolean', description: 'Search every project and the site, app and about-me notes too' }, ...PROJECT } },
      run(input, ctx) {
        const p = P(ctx, input);
        const q = String(input.query || '').trim();
        if (!q) return overview(p);
        const hits = vault.search(p, q, { whole: input.whole === true, extra: (x) => attached.docs(x) });
        if (!hits.length) return `Nothing in ${input.whole ? 'the vault' : `${p.name}’s notes`} matches “${clip(q, 80)}”.${input.whole ? '' : ' (whole: true searches every project.)'}`;
        return hits.map((h) => hitLine(h, p.id)).join('\n');
      }
    },
    {
      id: 'vault_save',
      title: 'Save to the notes',
      pinned: true,
      effect: 'write-local',
      undo: 'vault_undo',
      description:
        'Keep something worth knowing later in this project’s notes: a decision and why, a finding with its source, a preference, how something is done. One or a few sentences that stand by themselves. Kea files it in the note it belongs in (name one with `note`, or give a `title` for a new one) and shows the person “Saved to …” with Undo, so don’t announce it. note: "about-me" keeps a fact about the person (title: its subject, such as “School”); note: "brief" adds to the project’s always-loaded brief. Never passwords, codes, keys or card numbers.',
      input_schema: {
        type: 'object',
        properties: { text: { type: 'string', description: 'What to keep, in words that make sense later without this chat' }, note: { type: 'string', description: 'The note to add it to (its name), "about-me" or "brief"; left out, Kea picks or makes one' }, title: { type: 'string', description: 'The title for a new note (or the subject, for about-me)' }, source: { type: 'string', description: 'Where it comes from: a title, a link or a file name' }, ...PROJECT },
        required: ['text']
      },
      run(input, ctx) {
        const p = P(ctx, input);
        const src = String(input.source || '').trim();
        const f = filing.file({ project: p.id, chat: chatOf(ctx), text: input.text, note: input.note, title: input.title, source: src ? (/^https?:\/\//i.test(src) ? { title: src.replace(/^https?:\/\/(www\.)?/, '').slice(0, 80), url: src } : { title: src }) : undefined });
        if (f.same) return `Already in ${f.path}; nothing added.`;
        // (`undo`: what vault_undo needs to take this back, for the run log; the AI gets the words only.)
        return { text: `${f.line}${f.created ? ' (a new note)' : ''}. Undo id: ${f.id}`, undo: { id: f.id } };
      }
    },
    {
      id: 'vault_brief',
      title: 'Read the brief',
      effect: 'read',
      description: 'This project’s brief (short, what the project is), with the list of what is attached and the notes there are.',
      input_schema: { type: 'object', properties: { ...PROJECT } },
      run: (input, ctx) => overview(P(ctx, input), 8000)
    },
    {
      id: 'vault_read',
      title: 'Read a note',
      effect: 'read',
      description:
        'Read one note whole, with its sources and the notes it links to. `note`: a note’s name from vault_search, "brief", "about-me", or "attached:<id>" for something attached: the text Kea keeps of a page, an email or a cloud file, and a Google Doc, Sheet, Slides file or Form (attached as a link, or as its .gsheet/.gdoc/.gslides/.gform shortcut on this PC) read from Google as it is right now. Another file on this PC is read with the file tools, from the path given.',
      input_schema: { type: 'object', properties: { note: { type: 'string' }, ...PROJECT }, required: ['note'] },
      async run(input, ctx) {
        const p = P(ctx, input);
        const name = String(input.note || '').trim();
        // (A Google link or shortcut given in a note's place: the file itself is what was meant.)
        const direct = googleOf(/^https?:\/\//i.test(name) ? { ref: { url: name } } : { path: name });
        if (direct) return readGoogle(direct, name, ctx);
        if (/^brief$/i.test(name)) return vault.brief.read(p).text.trim() || 'There is no brief yet.';
        if (/^progress$/i.test(name)) return vault.progress.read(p).text || 'There is no progress note yet.';
        if (/^check$/i.test(name)) return vault.check.read(p).text || 'This project has no check yet.';
        if (/^(about-me|me)$/i.test(name)) {
          const me = vault.me.read();
          return me.lines.length ? me.lines.map((l) => `- [${l.subject}] ${l.text}`).join('\n') : 'Kea has nothing noted about the person yet.';
        }
        if (/^attached:/i.test(name)) {
          const r = attached.read(p, name.slice(9).trim());
          // (A Google file is read from Google, as it is now: a shortcut has no words on this PC, and what a page
          // fetch kept of a Google link is its sign-in page.)
          const g = googleOf(r.item);
          let googleMiss = null;
          if (g) {
            const live = await readGoogle(g, r.item.title, ctx);
            if (typeof live === 'string') return live;
            // (Google can't be read now: the words Kea kept of a cloud file, or a listed link's own reader, before
            // the line that says what to connect.)
            googleMiss = live;
            if (!(r.item.kind === 'cloud' && r.text) && !(!r.item.path && r.item.ref.url && api.readListed)) return live;
          }
          if (r.text) return `${r.item.title} (${r.item.where || r.item.kind})\n\n${clip(r.text, READ_MAX)}`;
          // (A listed link Kea keeps no text for, a Google Doc say: read now, through the person's connection. linkCards.cjs)
          const live = !r.item.path && api.readListed ? await api.readListed(r.item, ctx && ctx.chat).catch(() => null) : null;
          if (live && live.text) return `${live.title || r.item.title} (${r.item.where || r.item.kind})\n\n${clip(live.text, READ_MAX)}`;
          if (live && live.why) return `Kea couldn’t read ${r.item.title}: ${live.why}${r.item.ref.url ? ` (${r.item.ref.url})` : ''}`;
          if (googleMiss) return googleMiss;
          return r.item.path ? `${r.item.title} is a ${r.item.kind} on this PC: ${r.item.path}. Read it with the file tools.` : `Kea has no text kept for ${r.item.title} (${r.item.kind}${r.item.ref.url ? `, ${r.item.ref.url}` : ''}). Open it from its source.`;
        }
        const n = vault.notes.read(p, name);
        const tail = [];
        if (n.sourceList.length) tail.push(`Sources: ${n.sourceList.map((s) => `${s.title}${s.url ? ` <${s.url}>` : ''}${s.date ? ` (${s.date})` : ''}`).join('; ')}`);
        if (n.links.length) tail.push(`Links to: ${n.links.map((l) => (l.missing ? `${l.title} (no such note yet)` : l.id)).join(', ')}`);
        if (n.backlinks.length) tail.push(`Linked from: ${n.backlinks.map((l) => l.id).join(', ')}`);
        if (n.stale) tail.push(`May be out of date: ${n.stale}`);
        return `# ${n.title} (${n.path}, updated ${n.updated})\n\n${clip(n.body.trim(), READ_MAX)}${tail.length ? `\n\n${tail.join('\n')}` : ''}`;
      }
    },
    {
      id: 'vault_write',
      title: 'Write a note',
      effect: 'write-local',
      description: 'Make a note, or replace one whole (to add a line, vault_save is the tool). Markdown; link another note as [[its name]]. `sources`: where its facts come from. note: "brief" replaces the project’s brief: keep it to a few lines, it is loaded into every chat. note: "progress" replaces the progress note (where things stand: what is done, what is next, open questions; short). note: "check" sets how this project’s work is checked before it is called done: a test or build command (npm test), or "file: <path>" for a file that must be there and open; one a line.',
      input_schema: {
        type: 'object',
        properties: {
          note: { type: 'string', description: 'The note to replace (its name), "brief", "progress" or "check"; left out: a new note' },
          title: { type: 'string' },
          body: { type: 'string' },
          sources: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, url: { type: 'string' }, date: { type: 'string' } } } },
          stale: { type: 'string', description: 'When and why to recheck it: "2027-01-20 posting times predate the change"; empty clears it' },
          ...PROJECT
        },
        required: ['body']
      },
      run(input, ctx) {
        const p = P(ctx, input);
        const F = require('./facts.cjs');
        const why = F.privateReason(input.body);
        if (why) return { ok: false, text: `Kea never keeps ${why} in its notes.` };
        if (/^brief$/i.test(String(input.note || '').trim())) {
          vault.brief.write(p, input.body);
          return `Brief of ${p.name} written.`;
        }
        if (/^progress$/i.test(String(input.note || '').trim())) {
          vault.progress.write(p, input.body);
          return `Progress note of ${p.name} written.`;
        }
        if (/^check$/i.test(String(input.note || '').trim())) {
          const c = vault.check.write(p, input.body);
          return c.text ? `${p.name} is checked with: ${c.text.split('\n').join('; ')}` : `${p.name} has no check now.`;
        }
        const had = input.note ? !!vault.notes.find(p, input.note) : false;
        const m = vault.notes.write(p, { note: input.note || undefined, title: input.title, body: input.body, sources: input.sources, stale: input.stale });
        return `${had ? 'Replaced' : 'Made'} ${m.path} (“${m.title}”).`;
      }
    },
    {
      id: 'vault_attach',
      title: 'Attach to the project',
      effect: 'write-local',
      undo: 'vault_detach',
      description: 'Attach something to this project so every chat in it has it: a file or folder on this PC (`path`), a web page (`url`), a note (`note`), or anything else by `kind` and `ref` (a cloud file: kind "cloud", ref {provider, id}; an email: kind "email", ref {provider, id}). `text`: its words, for something that isn’t a file here. Attaching the same thing again changes nothing.',
      input_schema: { type: 'object', properties: { path: { type: 'string' }, url: { type: 'string' }, note: { type: 'string' }, kind: { type: 'string' }, ref: { type: 'object' }, title: { type: 'string' }, text: { type: 'string' }, ...PROJECT } },
      async run(input, ctx) {
        const p = P(ctx, input);
        let kind = String(input.kind || '').trim();
        let ref = input.ref;
        if (input.path) {
          const full = path.isAbsolute(input.path) ? input.path : path.resolve(p.dir, input.path);
          let isDir = false;
          try {
            isDir = require('fs').statSync(full).isDirectory();
          } catch {}
          kind = kind || (/[\\/]pipeline\.keapipe$/i.test(full) || (isDir && require('./pipelineFolders.cjs').isPipeline(full)) ? 'pipeline' : isDir ? 'folder' : 'file');
          ref = { path: full };
        } else if (input.url) {
          kind = 'url';
          ref = { url: input.url };
        } else if (input.note) {
          kind = 'note';
          ref = { project: p.id, note: vault.notes.read(p, input.note).id };
        }
        const item = attached.attach(p, { kind, ref, title: input.title, text: input.text });
        // (A page attached without its words: they are read now, so the next question can use them.)
        if (item.kind === 'url' && !item.text) await attached.refresh(p, { id: item.id, force: true }).catch(() => {});
        return { text: `Attached “${item.title}” to ${p.name} (attached:${item.id}).`, undo: { id: item.id, project: p.id } };
      }
    },
    {
      id: 'vault_detach',
      title: 'Remove from the project',
      effect: 'write-local',
      description: 'Take an attached item off this project (by its id from vault_attached, or its title). The file, page or email itself is untouched.',
      input_schema: { type: 'object', properties: { id: { type: 'string' }, ...PROJECT }, required: ['id'] },
      run(input, ctx) {
        const p = P(ctx, input);
        const want = String(input.id || '').replace(/^attached:/i, '').trim();
        const item = attached.list(p).find((i) => i.id === want) || attached.list(p).find((i) => i.title.toLowerCase() === want.toLowerCase());
        if (!item) return { ok: false, text: `Nothing attached matches “${clip(want, 60)}”.` };
        attached.detach(p, item.id);
        return `Removed “${item.title}” from ${p.name}.`;
      }
    },
    {
      id: 'vault_attached',
      title: 'List what is attached',
      effect: 'read',
      description: 'What is attached to this project, with where each lives, whether it changed lately, and how to read it.',
      input_schema: { type: 'object', properties: { ...PROJECT } },
      async run(input, ctx) {
        const p = P(ctx, input);
        await attached.refresh(p).catch(() => {});
        const items = attached.list(p);
        if (!items.length) return `Nothing is attached to ${p.name}.`;
        return items.map((i) => `- attached:${i.id} “${i.title}” [${i.kind}] ${i.where || ''}${i.gone ? ' (missing at its source)' : ''}, changed ${String(i.changedAt || i.addedAt).slice(0, 10)}: ${googleOf(i) ? `a Google ${googleRef.KINDS[googleOf(i).kind]?.word || 'file'}: vault_read note "attached:${i.id}" reads it from Google` : i.path ? `read ${i.path}` : i.text || i.kind === 'note' || (i.ref.url && api.readListed) ? `vault_read note "attached:${i.id}"` : i.ref.url || 'no text kept'}`).join('\n');
      }
    },
    {
      id: 'site_memory_get',
      title: 'Read site memory',
      effect: 'read',
      tags: ['browser', 'site', 'app', 'memory'],
      description: 'What Kea learned about a website (`site`: its host or any address on it) or an app on this PC (`app`: its name): its pages, where things are, what worked, what to watch for, how Kea connected. Read it before working on a site or in an app Kea has used before. Neither named: the list of sites and apps with notes.',
      input_schema: { type: 'object', properties: { site: { type: 'string' }, app: { type: 'string' } } },
      run(input) {
        const kind = input.app ? 'app' : 'site';
        if (!input.app && !input.site) {
          const all = [...vault.memory.list('site'), ...vault.memory.list('app')];
          return all.length ? all.map((m) => `- ${m.kind} ${m.key}${m.title !== m.key ? ` (${m.title})` : ''}: ${m.urls} page${m.urls === 1 ? '' : 's'}, updated ${m.updated}`).join('\n') : 'No site or app notes yet.';
        }
        const m = vault.memory.read(kind, input.app || input.site);
        if (!m.body.trim() && !m.urls.length && !m.connect) return `Nothing noted about ${m.key} yet. Note what you learn with site_memory_update.`;
        return [`${m.title} (${m.file}, updated ${m.updated})`, m.connect ? `How Kea connects: ${m.connect}` : '', m.path ? `Program: ${m.path}` : '', m.urls.length ? `Pages:\n${m.urls.map((u) => `- ${u.title}: ${u.url}`).join('\n')}` : '', clip(m.body.trim(), 12_000)].filter(Boolean).join('\n\n');
      }
    },
    {
      id: 'site_memory_update',
      title: 'Update site memory',
      effect: 'write-local',
      tags: ['browser', 'site', 'app', 'memory'],
      description:
        'Note what you just learned about a website (`site`) or an app on this PC (`app`), so next time Kea goes straight there: `note` one line under `section` (“Where things are”, “What worked”, “Watch for”), `url` with `title` for a page worth returning to (“Enrollment”), `connect` for how Kea connected to an app (its MCP server, its API), `path` for the app’s program. `body` replaces the whole note. Never a password or a code: logins are kept by Kea’s password vault.',
      input_schema: { type: 'object', properties: { site: { type: 'string' }, app: { type: 'string' }, note: { type: 'string' }, section: { type: 'string' }, url: { type: 'string' }, title: { type: 'string' }, connect: { type: 'string' }, path: { type: 'string' }, body: { type: 'string' }, ...PROJECT } },
      run(input, ctx) {
        const kind = input.app ? 'app' : 'site';
        const key = input.app || input.site;
        if (!key) return { ok: false, text: 'Name the site or the app.' };
        const p = P(ctx, input);
        if (input.body !== undefined || input.connect !== undefined || input.path !== undefined) vault.memory.write(kind, key, { ...(input.body !== undefined ? { body: input.body } : {}), ...(input.connect !== undefined ? { connect: input.connect } : {}), ...(input.path !== undefined ? { path: input.path } : {}), ...(kind === 'app' && input.title && !input.url ? { title: input.title } : {}), project: p.id });
        const m = input.note || input.url ? vault.memory.add(kind, key, { note: input.note, section: input.section, url: input.url, title: input.title, project: p.id }) : vault.memory.read(kind, key);
        return `Noted in ${m.file}.`;
      }
    },
    {
      id: 'vault_undo',
      title: 'Undo a save',
      effect: 'write-local',
      description: 'Take back something saved to the notes with vault_save: by its undo id, or (none given) this chat’s last one.',
      input_schema: { type: 'object', properties: { id: { type: 'string' } } },
      run(input, ctx) {
        const id = String(input.id || '').trim() || filing.list(chatOf(ctx)).find((f) => !f.undone)?.id;
        if (!id) return { ok: false, text: 'Nothing saved in this chat to undo.' };
        const f = filing.undo(id);
        return `Taken back out of ${f.path}.`;
      }
    }
  ];
  return list;
}

/**
 * Where the project stands and how its work is checked, as the lines that go with the brief. Nothing when the project
 * has neither.
 */
function standingOf(vault, p) {
  const out = [];
  const note = vault.progress.read(p);
  if (note.text) out.push(`Where things stand (the progress note${note.updated ? `, ${note.updated}` : ''}; when the work moves on, replace it with vault_write, note "progress"):\n${note.text}`);
  const check = vault.check.read(p).text;
  if (check) out.push(`Before saying work here is done, run its check and show the result: ${check.split('\n').join('; ')}`);
  return out;
}

/** What goes in a chat's instructions for its project (the brief always; the rest by name, read through the tools). */
function promptText(api, project, max = 4000) {
  const { vault, attached } = api;
  const p = vault.project(project);
  const brief = vault.brief.read(p).text.trim();
  const items = attached.list(p);
  const notes = vault.notes.list(p).filter((n) => n.kind === 'note' || n.kind === 'file');
  const more = standingOf(vault, p);
  if (!brief && !items.length && !notes.length && !more.length) return '';
  const parts = [`<project name="${p.name.replace(/"/g, '')}">`];
  if (brief) parts.push(brief);
  parts.push(...more);
  if (items.length) parts.push(`Attached: ${items.slice(0, 30).map((i) => `${i.title} (attached:${i.id})`).join('; ')}`);
  if (notes.length) parts.push(`Notes (read with vault_read, search with vault_search): ${notes.slice(0, 50).map((n) => n.id).join(', ')}`);
  return `${clip(parts.join('\n'), max - 12)}\n</project>`;
}

module.exports = { records, when, promptText, standingOf, defaults: { tags: ['vault', 'notes', 'memory'], when } };
