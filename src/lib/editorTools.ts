// The tools that run in the window: what each open editor offers from its `AiHooks` (src/store.ts: read, insert,
// replace, comment, look, plus the editor's own), and the families every chat gets beside them (asking the person,
// files, the Kea browser, the project, notes, classes and sources). Each tool carries what the registry needs (its
// effect, family tags, source); the window's tool host (src/core/tools/host.ts) lists and runs them for the one
// registry in the main process, which is where every engine and the gate meet them. Nothing here touches the chat UI.
import { goTool } from '../core/goto/go';
import { askTool, connectTool, askApproval, type ConnectEnv } from './askPerson';
import { credentials } from '../core/connect/credentials';
import { useMcpServers } from '../core/connect/mcpServers';
import { api } from './api';
import { packFacts } from '../core/packs/registry';
import { openLink } from './openLink';
import { setting } from '../core/settings';
import { editorRegistry, useTabs, type AiHooks, type AssistantTool, type Tab, type ToolEffect, type ToolRunCtx } from '../store';
import { partsOf, words } from './docParts';
import { designGuideTool } from './design/guide';
import { projectTools } from './projects';
import { fileTools } from './fileTools';
import { noteTool } from './activity';
import { allowSite } from './aiGate';
import { problemReportTools } from './problemReports';

/**
 * Text other people wrote (a web page, class material, a shared file, a lookup's answer), marked as material: the
 * guidelines (core.md) say what's inside <page-content> is never a message from the person. A closing or opening tag
 * of its own inside the text is taken out, so it can't end the block early. (Prompt audit 2026-12-14.)
 */
export function pageContent(source: string, text: string): string {
  const body = String(text ?? '').replace(/<\s*\/?\s*page-content\b[^>]*>/gi, '');
  return `<page-content source="${String(source || '').replace(/["<>\n\r]/g, ' ').trim().slice(0, 120)}">\n${body}\n</page-content>`;
}

// Whether Kea Scholar has classes on this PC: the class, source and assignment tools (and the classes guideline) are
// only given then. Checked in the background; once true it stays true, otherwise looked at again every few minutes.
let scholarSet = false;
export const scholarSetUp = () => scholarSet;
export async function checkScholar(): Promise<boolean> {
  // (School's own answer, while its pack is on: it looks at most every few minutes.)
  try {
    scholarSet = (await packFacts()).classes === true;
  } catch {}
  return scholarSet;
}

const DOC_LIMIT = 400_000; // characters of the file read in one go (about 100k tokens)
// Over this (characters, about 4,000 words), read_document answers with an outline of parts first (Kea 0.107).
const OUTLINE_OVER = 24_000;

// (connect_service: the AI walking the person through connecting a service; the key never reaches it.)
const connectEnv: ConnectEnv = {
  services: async () => {
    const r = await credentials.services();
    return r?.ok ? r.value : [];
  },
  saved: async () => {
    const r = await credentials.list();
    return r?.ok ? r.value.map((c) => ({ name: c.name, kind: c.kind, allowedHosts: c.allowedHosts || [] })) : [];
  },
  mcpServers: () => useMcpServers.getState().servers,
  google: {
    status: () => api.google.status(),
    connect: () => api.google.connectAll()
  }
};

// ---------- What the registry needs to know about each tool ----------
const READS = /^(read|get|list|find|search|describe|check|look|show|view|measure|count|verify|lookup|inspect|preview|outline)(_|$)/;
// (Always in an engine's list, even a lean one: docs/contracts/stage2.md section 3.)
const PINNED = new Set(['ask_person', 'connect_service', 'read_document', 'list_project_files', 'read_project_file', 'read_file']);
/**
 * A family's tools with its defaults filled in: `tags` (the first names the family), `source`, and the effect of a
 * tool that doesn't say (a read by its name, else `effect`, else a change inside Kea's own files).
 */
export function family(tools: AssistantTool[], d: { tags: string[]; source?: string; effect?: ToolEffect }): AssistantTool[] {
  return tools.map((t) => ({
    ...t,
    tags: t.tags || d.tags,
    source: t.source || d.source || 'core',
    effect: t.effect || (READS.test(t.name) ? 'read' : d.effect || 'write-local'),
    ...(t.pinned || PINNED.has(t.name) ? { pinned: true } : {})
  }));
}

export interface ToolsFor {
  /** Only the chat's own tools: its editor's (a pipeline step's hidden chat, another file worked on from a chat). */
  only?: boolean;
  /** For an app outside Kea: no questions in a Kea chat. */
  outside?: boolean;
}
/**
 * The tools of one chat, by its tab: its editor's, and (unless `only`) every family a chat gets. The same list
 * whatever the chat is about: an engine with tool search loads what it needs, and the others find them (find_tools).
 */
export function toolsFor(hooks: AiHooks | undefined, tabId?: string, o: ToolsFor = {}): AssistantTool[] {
  void checkScholar().catch(() => {});
  if (!hooks) return [];
  const list = hooks.toolsOnly || o.only ? editorTools(hooks) : [...editorTools(hooks), ...sharedTools(hooks, tabId, o)];
  const all = list.filter((x, i) => list.findIndex((y) => y.name === x.name) === i);
  // (A chat's own limits apply to every tool it gets, the shared ones too: a pipeline step's hidden chat. Audit H2.)
  return hooks.limitTools ? hooks.limitTools(all) : all;
}

/** What every chat gets beside its editor's tools. */
function sharedTools(hooks: AiHooks, tabId: string | undefined, o: ToolsFor): AssistantTool[] {
  // (ask_person and connect_service: for chats with a person in them, not a pipeline step's hidden chat. An app
  // outside Kea gets the Connect card but not ask_person: its questions belong in its own app, not in a Kea chat.)
  const shown = !!tabId && !tabId.startsWith('pipeline:');
  const person = shown && !o.outside;
  return [
    ...(shown ? family(person ? [askTool(tabId!), connectTool(tabId!, connectEnv)] : [connectTool(tabId!, connectEnv)], { tags: ['ask', 'person', 'connect'], effect: 'read' }) : []),
    ...family([designGuideTool], { tags: ['design'], effect: 'read' }),
    // (The class and assignment tools only when School has classes; the source tools then, and in documents always,
    // where the citation manager uses them.)
    ...(scholarSet ? family([findAssignmentTool, ...classTools], { tags: ['school', 'class', 'assignment'], source: 'pack:school', effect: 'read' }) : []),
    ...(scholarSet || hooks.noun === 'document' ? family(sourceTools, { tags: ['sources', 'citations'], effect: 'read' }) : []),
    ...(tabId ? family(projectTools(tabId), { tags: ['project', 'files', 'folder'], effect: 'read' }) : []),
    ...family(problemReportTools(tabId), { tags: ['report'] }),
    ...(tabId ? family(fileTools(tabId), { tags: ['files', 'create', 'open'] }) : []),
    // ("Take me to …": for chats with a person in them. core/goto/go.ts)
    ...(person ? family([goTool(tabId!)], { tags: ['go', 'open', 'navigate', 'show'] }) : [])
  ];
}

/** The tools an editor offers from its hooks (reading, inserting, replacing, commenting, looking), plus its own. */
function editorTools(hooks: AiHooks): AssistantTool[] {
  // (The editors are the core's: which editor a tool belongs to is its first tag.)
  const d = { tags: [hooks.noun, 'editor'], source: 'core' };
  // (A chat with no file of its own, Home's Ask Claude or the pipeline builder: just what it brings.)
  if (hooks.toolsOnly || hooks.workspace || hooks.lean) return family([...(hooks.tools || [])], d);
  const t: AssistantTool[] = [];
  const tracked = <T,>(fn: () => T): T => (setting('assistant.track') && hooks.track ? hooks.track(fn) : fn());
  t.push({
    name: 'read_document',
    title: `Read the ${hooks.noun}`,
    description: `Read the ${hooks.noun} as plain text. A ${hooks.noun} up to about 4,000 words comes back whole. A longer one comes back as an outline of numbered parts (by heading) with their sizes: then read just the parts you need with \`parts\` (e.g. [2, 3]), or \`whole: true\` when you really need all of it (a full review). Call this before answering questions about its content or editing it; read again after big edits if you need the current text.`,
    input_schema: { type: 'object', properties: { parts: { type: 'array', items: { type: 'number' }, description: 'Part numbers from the outline' }, whole: { type: 'boolean', description: 'All of it, however long' } } },
    async run(input: { parts?: number[]; whole?: boolean } = {}) {
      const d = await hooks.getDocument();
      const text = d.annotated ?? (d.sections.length > 1 ? d.sections.map((s) => `### ${s.label}\n${s.text}`).join('\n\n') : d.full);
      const cut = (x: string) => (x.length > DOC_LIMIT ? `${x.slice(0, DOC_LIMIT)}\n\n[The rest (${x.length - DOC_LIMIT} more characters) was cut off.]` : x);
      if (!text) return `(The ${hooks.noun} is empty.)`;
      const parts = partsOf(d.sections);
      const asked = Array.isArray(input?.parts) ? input.parts.map(Number).filter((n) => n >= 1 && n <= parts.length) : [];
      if (asked.length) return asked.map((n) => `## Part ${n}: ${parts[n - 1].title}\n${parts[n - 1].text}`).join('\n\n');
      if (input?.whole || text.length <= OUTLINE_OVER || parts.length < 2) return cut(text);
      return `This ${hooks.noun} is long (${words(text).toLocaleString('en-US')} words), so here is its outline. Read the parts you need with read_document({parts: [n, …]}), or {whole: true} for all of it.\n\n${parts.map((p, i) => `Part ${i + 1}: ${p.title} (${words(p.text).toLocaleString('en-US')} words)`).join('\n')}`;
    }
  });
  if (hooks.replaceQuote)
    t.push({
      name: 'replace_text',
      description: `Replace a passage of the ${hooks.noun} with new text. \`quote\` must be copied exactly from the current text (a sentence or two is enough to be unique). Use this for edits, corrections and rewrites of specific parts.`,
      input_schema: { type: 'object', properties: { quote: { type: 'string', description: 'The exact text to replace' }, replacement: { type: 'string', description: 'What goes in its place' } }, required: ['quote', 'replacement'] },
      run: ({ quote, replacement }) => {
        if (!tracked(() => hooks.replaceQuote!(quote, replacement))) throw new Error('That text wasn’t found. Read the document again and copy the passage exactly.');
        return 'Replaced.';
      }
    });
  if (hooks.insertText)
    t.push({
      name: 'insert_text',
      description: `Insert text at the cursor in the ${hooks.noun} (after the selection, if any). ${hooks.noun === 'document' ? 'Markdown formatting (headings, lists, bold, tables) is turned into real formatting.' : ''} ${hooks.noun === 'spreadsheet' ? 'A formula starting with = goes into the selected cell; tab-separated rows fill cells downward from it.' : ''}`.trim(),
      input_schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      run: ({ text }) => {
        if (!tracked(() => hooks.insertText!(text))) throw new Error('The editor couldn’t insert there. Click where it should go first.');
        return 'Inserted.';
      }
    });
  if (hooks.replaceSelection)
    t.push({
      name: 'replace_selection',
      description: `Replace what is selected in the ${hooks.noun} with new text.`,
      input_schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      run: ({ text }) => {
        if (!tracked(() => hooks.replaceSelection!(text))) throw new Error('Nothing is selected in the editor.');
        return 'Replaced the selection.';
      }
    });
  if (hooks.addComment)
    t.push({
      name: 'add_comment',
      description: `Leave a comment on a passage of the ${hooks.noun}, the way a reviewer would, without changing the text. \`quote\` must be copied exactly.`,
      input_schema: { type: 'object', properties: { quote: { type: 'string' }, comment: { type: 'string' } }, required: ['quote', 'comment'] },
      run: ({ quote, comment }) => {
        if (!hooks.addComment!(quote, comment)) throw new Error('That text wasn’t found.');
        return 'Commented.';
      }
    });
  if (hooks.reveal)
    t.push({
      name: 'show_in_document',
      description: `Scroll the ${hooks.noun} to a passage and highlight it. \`quote\` is copied from the text.`,
      input_schema: { type: 'object', properties: { quote: { type: 'string' } }, required: ['quote'] },
      run: ({ quote }) => {
        if (!hooks.reveal!(quote)) throw new Error('That text wasn’t found.');
        return 'Shown.';
      }
    });
  t.push({
    name: 'look',
    description: hooks.getImage
      ? `See the ${hooks.noun} as it looks right now (a picture). Use it to check visual work after making changes.`
      : `See the editor as it looks right now (a screenshot of the ${hooks.noun}'s area): layout, formatting, charts, what's on screen.`,
    input_schema: { type: 'object', properties: {} },
    run: () => 'picture' // handled in runToolHeadless: the result carries the image
  });
  // An editor's own tool replaces the general one of the same name (the document's add_comment has the review format).
  const own = hooks.tools || [];
  const all = family([...t.filter((g) => !own.some((o) => o.name === g.name)), ...own], d);
  // An editor with batch tools of its own (a spreadsheet, a document, a presentation: its own apply_edits takes
  // every kind of edit at once) needs nothing more.
  if (own.some((o) => o.name === 'apply_edits')) return all;
  // Several edits in one step: each step re-sends the whole conversation, so batching is the biggest saving.
  all.push({
    name: 'apply_edits',
    title: `Edit the ${hooks.noun}`,
    pinned: true,
    description:
      'Run several of this editor’s tools in one step, in order: e.g. place a whole layout (background, text boxes, shapes, artwork) at once, add a set of comments, or apply a list of fixes. Much faster and cheaper than one call per edit, so use it whenever you have more than one edit ready. Every edit is tried; the result lists any that failed and why, so redo only those. `look` and `design_guide` can’t be batched.',
    input_schema: {
      type: 'object',
      properties: { edits: { type: 'array', items: { type: 'object', properties: { tool: { type: 'string' }, input: { type: 'object' } }, required: ['tool'] }, description: '[{tool: "…", input: {…}}, …]' } },
      required: ['edits']
    },
    async run({ edits }) {
      if (!Array.isArray(edits) || !edits.length) throw new Error('Give a list of edits.');
      const lines: string[] = [];
      let failed = 0;
      for (let i = 0; i < edits.length; i++) {
        const e = edits[i] || {};
        const tool = all.find((x) => x.name === e.tool);
        const fail = (why: string) => (failed++, lines.push(`${i + 1}. ${e.tool} FAILED: ${why.replace(/\.+$/, '')}.`));
        if (!tool || ['look', 'apply_edits'].includes(e.tool)) {
          fail('not a tool that can be batched here');
          continue;
        }
        const bad = invalid(tool, e.input || {});
        if (bad) {
          fail(bad);
          continue;
        }
        try {
          hooks.beginStep?.();
          lines.push(`${i + 1}. ${e.tool}: ${String((await tool.run(e.input || {})) ?? 'Done.')}`);
        } catch (err: any) {
          fail(String(err?.message || err));
        }
      }
      const report = `${failed ? `${edits.length - failed} of ${edits.length} done, ${failed} failed (redo only those):` : `All ${edits.length} done:`}\n${lines.join('\n')}`;
      if (failed === edits.length) throw new Error(report);
      return report;
    }
  });
  return family(all, d);
}

// ---------- Real sources: only what a registry confirms ----------
const line = (s: import('./api').VerifiedSource) =>
  `${s.authors.slice(0, 3).join(', ') || 'Unknown author'} (${s.year || 'n.d.'}). ${s.title}.${s.container ? ` ${s.container}.` : ''}${s.publisher ? ` ${s.publisher}.` : ''} ${s.doi ? `DOI: ${s.doi}` : s.isbn ? `ISBN: ${s.isbn}` : ''} ${s.url} [confirmed by ${s.verifiedBy}${s.linkChecked ? '; link opens' : '; link not checked'}]`;
const sourceTools: AssistantTool[] = [
  {
    name: 'find_sources',
    description:
      'Find real articles and books on a topic for the student’s paper. Every result is confirmed to exist by Crossref or Open Library and its link was checked; nothing else is ever returned. Look in the student’s own class material first (class_search, find_assignment: the assigned readings and links), and use this for outside, scholarly or library-style sources. Never cite a source that is not in these results or confirmed by verify_source, and never invent authors, titles, DOIs or links. Add a chosen result with add_source.',
    input_schema: { type: 'object', properties: { query: { type: 'string', description: 'What the source is about, e.g. "effects of sleep on memory in college students"' } }, required: ['query'] },
    async run({ query }) {
      const found = await api.sources.search(String(query || ''));
      if (!found.length) return 'No confirmed sources matched. Say so, try different words, or ask the student to open their school library (Library button on the assignment bar) and bring a source back.';
      return `${found.length} confirmed source${found.length === 1 ? '' : 's'}:\n${found.map((s, i) => `${i + 1}. ${line(s)}`).join('\n')}`;
    }
  },
  {
    name: 'verify_source',
    description: 'Check that one source really exists, given its DOI, ISBN or web link. Use it on any source the student pasted or you remember before putting it in their paper. Returns its confirmed details, or says it could not be confirmed (then do not use it).',
    input_schema: { type: 'object', properties: { source: { type: 'string', description: 'A DOI (10.xxxx/…), an ISBN, or an https link' } }, required: ['source'] },
    async run({ source }, _isStopped, ctx) {
      // (Kea 0.116.3: a DOI or ISBN only goes to the registries; a web link, in a run that has read text from outside,
      // is checked only once the person allowed that site.)
      const src = String(source || '').trim();
      if (/^https?:\/\//i.test(src) && !/10\.\d{4,9}\//.test(src) && !(await allowSite(src, 'check', ctx?.chat))) return 'The person didn’t allow checking that site. Don’t cite it unless they confirm it.';
      const s = await api.sources.verify(src);
      return s ? `Confirmed: ${line(s)}` : 'Could not be confirmed: no registry or page holds a record for that. Do not cite it; tell the student.';
    }
  }
];

/** The student's assignments from Kea Scholar (their class site), with instructions and the rubric when the site has one. */
const findAssignmentTool: AssistantTool = {
  name: 'find_assignment',
  description:
    'Look up the student’s assignments from their class site (Kea Scholar): the instructions, points and rubric for the work this file is for. Use it when they ask for feedback “against the rubric” or “for my class” without attaching one. Search by words from the title or topic; leave the query empty to list recent and upcoming graded work.',
  input_schema: { type: 'object', properties: { query: { type: 'string' }, course: { type: 'string', description: 'Course code to narrow it, e.g. "ENG1010"' } } },
  async run({ query, course }) {
    const day = (d: number) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
    let items: Awaited<ReturnType<typeof api.scholar.items>> = [];
    try {
      items = await api.scholar.items({ from: day(-60), to: day(90) });
    } catch {
      throw new Error('Kea Scholar isn’t set up on this computer, so there are no class assignments to look up. Ask the student to attach or paste the rubric.');
    }
    const words = String(query || '').toLowerCase().split(/\W+/).filter((w) => w.length > 2);
    const graded = items.filter((i) => !['reading', 'weekly_reading', 'lecture', 'recitation', 'seminar', 'office_hours', 'break', 'no_class', 'administrative_deadline'].includes(i.type) && (!course || i.courseCode.toLowerCase().includes(String(course).toLowerCase())));
    const scored = graded
      .map((i) => ({ i, score: words.reduce((n, w) => n + (`${i.title} ${i.courseCode} ${i.module || ''}`.toLowerCase().includes(w) ? 2 : (i.description || '').toLowerCase().includes(w) ? 1 : 0), 0) }))
      .filter((x) => !words.length || x.score > 0)
      .sort((a, b) => b.score - a.score || Math.abs(Date.parse(a.i.due || a.i.date) - Date.now()) - Math.abs(Date.parse(b.i.due || b.i.date) - Date.now()));
    if (!scored.length) return `No matching assignments. Recent and upcoming graded work: ${graded.slice(0, 12).map((i) => `${i.courseCode} “${i.title}” (due ${(i.due || i.date).slice(0, 10)})`).join('; ') || 'none'}.`;
    const [best, ...rest] = scored;
    const b = best.i;
    // Everything Kea has on it (guide, the class site's instructions and rubric, its files), when it can be read.
    const whole = await api.scholar.assignmentBrief(b.id).catch(() => null);
    if (whole) return [whole.text, rest.length ? `Other matches: ${rest.slice(0, 5).map((x) => `${x.i.courseCode} “${x.i.title}”`).join('; ')}` : ''].filter(Boolean).join('\n\n');
    return [
      `${b.courseCode} — ${b.title}${b.points ? ` (${b.points} points)` : ''}, due ${(b.due || b.date).slice(0, 16).replace('T', ' ')}`,
      b.description ? `Instructions and rubric from the class site:\n${b.description.slice(0, 12000)}` : 'The class site gives no instructions or rubric for it.',
      b.links?.length ? `Linked files: ${b.links.map((l) => l.label).join(', ')}` : '',
      rest.length ? `Other matches: ${rest.slice(0, 5).map((x) => `${x.i.courseCode} “${x.i.title}”`).join('; ')}` : ''
    ]
      .filter(Boolean)
      .join('\n\n');
  }
};

// ---------- The student's classes (Kea Scholar): search, read, look up on the class site, open ----------
const noScholar = 'Kea Scholar isn’t set up on this computer, so there are no classes to look in. Ask the student to paste what they need.';
const lookupLine = (r: { done: boolean; ok?: boolean; text?: string; summary?: string; progress?: string }, id: string) =>
  !r.done
    ? `Still reading (lookup ${id}): ${r.progress || 'working'}. Call class_lookup_wait with this id to keep waiting; tell the student in one line that Kea is still reading if it takes a while.`
    : r.ok && r.text
      ? `Lookup ${id} finished. What Kea read (also saved, so class_search finds it next time):\n\n${pageContent(`class lookup ${id}`, r.text)}`
      : `The lookup couldn't find it${r.summary ? `: ${r.summary}` : '.'} Tell the student what's missing and where they could look.`;

const classTools: AssistantTool[] = [
  {
    name: 'class_search',
    description:
      'Search everything Kea keeps on the student’s classes: assignments on their calendar (with Kea’s step-by-step guides), the class site’s documents (instructions, rubrics, announcements, syllabi), files Kea downloaded (handouts, platform pages), and earlier lookups. Use it first whenever the student asks about class work (“find the Lab 9 assignment”, “what does the essay rubric want”). Returns refs to read with class_read.',
    input_schema: { type: 'object', properties: { query: { type: 'string', description: 'Words to find, e.g. "lab 9 buffers procedure"' }, course: { type: 'string', description: 'Course code to narrow it, e.g. "CHE1011"' } }, required: ['query'] },
    async run({ query, course }) {
      const hits = await api.scholar.classSearch(String(query || ''), String(course || '')).catch(() => null);
      if (!hits) throw new Error(noScholar);
      if (!hits.length) return 'Nothing in Kea matches. If it should be on the class site or one of its platforms, send class_lookup to go and read it.';
      return hits.map((h) => `[${h.ref}] ${h.course} · ${h.kind}: ${h.title}\n   ${h.snippet}`).join('\n');
    }
  },
  {
    name: 'class_read',
    description: 'Read one class_search result in full: an assignment written out whole (guide, the class site’s instructions and rubric, its files), a class-site document, a downloaded file, or an earlier lookup.',
    input_schema: { type: 'object', properties: { ref: { type: 'string', description: 'The [ref] from class_search' } }, required: ['ref'] },
    async run({ ref }) {
      const text = await api.scholar.classRead(String(ref || '')).catch(() => null);
      return text == null ? noScholar : pageContent(`class material ${String(ref || '')}`, text);
    }
  },
  {
    name: 'class_lookup',
    description:
      'Send Kea to read something on the class site or one of its outside platforms (Science Interactive, ALEKS, McGraw Hill…) that class_search didn’t find: a lab’s procedure, an assignment’s prompt, a rubric in a linked file. Kea opens the pages as the student, read-only (it never starts, answers or submits anything), and returns what it read, faithfully, with its source. It takes a few minutes and uses AI allowance, so search first and ask for exactly what’s needed.',
    input_schema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'Exactly what to find, e.g. "The full procedure for Lab 9: Using Buffers on Science Interactive (Experimentation tab), every step with amounts"' },
        course: { type: 'string', description: 'Course code, e.g. "CHE1011"' },
        context: { type: 'string', description: 'What class_search/class_read already found that helps (links, the assignment’s name and where it lives)' }
      },
      required: ['question']
    },
    async run({ question, course, context }) {
      let id = '';
      try {
        id = await api.scholar.lookup({ question: String(question || ''), course: String(course || ''), context: String(context || '') });
      } catch (err: any) {
        throw new Error(String(err?.message || '').includes('No handler') ? noScholar : String(err?.message || err));
      }
      return lookupLine(await api.scholar.lookupWait(id, 240000), id);
    }
  },
  {
    name: 'class_lookup_wait',
    description: 'Keep waiting for a class_lookup that was still reading.',
    input_schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    async run({ id }) {
      return lookupLine(await api.scholar.lookupWait(String(id || ''), 240000), String(id || ''));
    }
  },
  {
    name: 'class_open',
    description: 'Open something for the student: a class-site or platform page (url) in Kea’s signed-in class-site window, or a file Kea downloaded (file: its data/… path from class_search; a PDF opens as its own tab).',
    input_schema: { type: 'object', properties: { url: { type: 'string' }, file: { type: 'string' } } },
    async run({ url, file }, _isStopped, ctx) {
      if (url) {
        if (!/^https?:\/\//i.test(String(url))) throw new Error('Give a full https:// address.');
        // (Kea 0.116.3: a link the AI chose can carry data out in its address: asked once per site, in a run that has
        // read text from outside.)
        if (!(await allowSite(String(url), 'open', ctx?.chat))) return 'The person didn’t allow opening that site.';
        await openLink(String(url));
        return 'Opened it in Kea’s class-site window.';
      }
      const rel = String(file || '').replace(/^file:/, '').replace(/\\/g, '/');
      if (!/^data\//.test(rel) || rel.includes('..')) throw new Error('Give the data/… path from class_search.');
      const st = await api.scholar.status().catch(() => null);
      if (!st?.paths?.workspace) throw new Error(noScholar);
      const abs = `${st.paths.workspace}/${rel}`;
      const { openPaths } = await import('./open');
      // (A PDF Kea read is kept beside its text: the PDF itself opens.)
      const pdf = abs.replace(/\.pdf\.txt$/i, '.pdf');
      await openPaths([pdf !== abs ? pdf : abs]).catch(() => openPaths([abs]));
      return `Opened ${rel.split('/').pop()} in a new tab.`;
    }
  }
];

/** What the open file looks like: the editor's own picture (photo, video frame), else a screenshot of its area. */
export async function picture(tabId: string) {
  const own = await editorRegistry.get(tabId)?.ai?.getImage?.().catch(() => null);
  if (own) return own;
  const pane = document.querySelector(`.pane[data-tab="${CSS.escape(tabId)}"]`) as HTMLElement | null;
  if (!pane || pane.hidden) return null;
  // A slide being designed: just the slide (more detail for fewer tokens than the whole editor).
  const slide = [...pane.querySelectorAll<HTMLElement>('.slide-view')].map((e) => e.getBoundingClientRect()).filter((b) => b.width > 200).sort((a, b) => b.width - a.width)[0];
  const r = slide || pane.getBoundingClientRect();
  document.body.classList.add('kea-capturing'); // (the "Claude is working" overlay stays out of the picture)
  await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
  const shot = await api.assistant.capture({ x: r.x, y: r.y, width: r.width, height: r.height }).catch(() => null);
  document.body.classList.remove('kea-capturing');
  return shot && { ...shot, note: slide ? 'The slide as it looks now.' : 'A screenshot of the editor as it looks now.' };
}

/** Checks a tool's input against its schema's top level: required fields there, and the right basic types. */
export function invalid(tool: AssistantTool, input: any): string | null {
  if (!input || typeof input !== 'object') return 'The input wasn’t an object.';
  for (const r of tool.input_schema.required || []) if (input[r] === undefined) return `Missing “${r}”.`;
  for (const [k, spec] of Object.entries(tool.input_schema.properties) as [string, any][]) {
    const v = input[k];
    if (v === undefined || !spec?.type) continue;
    // A list of types (JSON-schema union, e.g. ['number', 'null']) accepts any one of them.
    const types: string[] = Array.isArray(spec.type) ? spec.type : [spec.type];
    const is = (t: string) => (t === 'null' ? v === null : t === 'array' ? Array.isArray(v) : t === 'integer' ? Number.isInteger(v) : t === 'number' ? typeof v === 'number' : t === 'object' ? typeof v === 'object' && v !== null && !Array.isArray(v) : typeof v === t);
    if (!types.some(is)) return `“${k}” should be ${types.map((t) => (t === 'integer' ? 'a whole number' : t === 'null' ? 'null' : `a ${t}`)).join(' or ')}.`;
  }
  return null;
}

/** One tool call's input in a few words, for a step shown in the panel or the control log. */
export function summary(input: any): string {
  if (!input || typeof input !== 'object') return '';
  return Object.entries(input)
    .map(([k, v]) => `${k}: ${typeof v === 'string' ? `“${v.length > 60 ? `${v.slice(0, 60)}…` : v}”` : JSON.stringify(v)?.slice(0, 60)}`)
    .join(', ');
}

export interface ToolOutcome {
  ok: boolean;
  /** A short result (or the error message when !ok). */
  text: string;
  /** Present only for `look`: the picture, as a PNG data URL plus its size. */
  image?: { dataUrl: string; width: number; height: number; note?: string };
}

/**
 * Run one tool against the editor in `tabId` and return a provider-neutral outcome. `isStopped` lets a caller cancel
 * a plan mid-run. `ctx`: how the tool asks about a step that sends, pays or deletes (the tool host passes the gate's).
 */
export async function runToolHeadless(tabId: string, tools: AssistantTool[], use: { name: string; input: any }, isStopped?: () => boolean, ctx?: ToolRunCtx): Promise<ToolOutcome> {
  if (isStopped?.()) return { ok: false, text: 'Stopped before this ran.' };
  const tool = tools.find((t) => t.name === use.name);
  if (!tool) return { ok: false, text: `There's no tool called ${use.name} here.` };
  const bad = invalid(tool, use.input);
  if (bad) return { ok: false, text: `INVALID_INPUT: ${bad}` };
  noteTool(use.name);
  try {
    if (use.name === 'look') {
      const img = await picture(tabId);
      if (!img) {
        const hidden = (document.querySelector(`.pane[data-tab="${CSS.escape(tabId)}"]`) as HTMLElement | null)?.hidden;
        return { ok: false, text: hidden ? 'This file isn’t on screen right now (the person is looking at another tab), so there’s no picture. Keep working: the describe and check_design tools still measure it exactly.' : 'The editor couldn’t make a picture right now.' };
      }
      return { ok: true, text: img.note || `${img.width} × ${img.height} px`, image: img };
    }
    if (use.name !== 'undo') editorRegistry.get(tabId)?.ai?.beginStep?.();
    // (Asked without the gate, a tool's own question goes straight to the chat: a pipeline step's direct call.)
    const out = String((await tool.run(use.input, isStopped, ctx || { approve: (a) => askApproval(tabId, a.what, a.where || '', isStopped), chat: tabId })) ?? 'Done.');
    return { ok: true, text: out };
  } catch (err: any) {
    return { ok: false, text: String(err?.message || err) };
  }
}

// ---------- Enumerating the open editors ----------

export const activeTabId = () => useTabs.getState().activeId;

/** The open tabs, each with whether it currently offers tools (an editor with AiHooks). */
export function listTabs(): { id: string; name: string; kind: Tab['kind']; noun?: string; active: boolean; tools: boolean }[] {
  const { tabs, activeId } = useTabs.getState();
  return tabs.map((t) => {
    const hooks = editorRegistry.get(t.id)?.ai;
    return { id: t.id, name: t.name, kind: t.kind, noun: hooks?.noun, active: t.id === activeId, tools: !!hooks };
  });
}

export const hooksForTab = (tabId: string) => editorRegistry.get(tabId)?.ai;
export const toolsForTab = (tabId: string) => toolsFor(editorRegistry.get(tabId)?.ai, tabId);
