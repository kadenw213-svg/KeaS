// Kea's files as tools: the AI works the way the person does, by making and opening files and using each editor's own
// tools. Every editor is a module: a document, a spreadsheet, slides, a PDF, a photo, a video project, code. The AI
// makes or opens one (quietly, in the background, unless the person asked to see it), finds that editor's tools with
// find_tools({file}) and runs them with use_tool({file}) (electron/core/tools/builtin/meta.cjs), and saves. The files
// are ordinary Kea files the person can take over at any moment, with the editor's own undo.
// Every chat gets these (src/core/tools/families.ts); a pipeline's AI step uses them as its own.
import { track } from './backgroundTabs';
import { api } from './api';
import { editorRegistry, useTabs, type AssistantTool, type Tab } from '../store';
import { toolsFor, runToolHeadless, summary } from './editorTools';
import { matchName, safeFileName } from './fileNames';
import { jobs as jobsApi } from './api/jobs';
import { vault } from './api/vault';
import { projectOf, spaceDirOf } from '../core/chat/keep';
import { markNamed } from './namedTabs';
import { projectOfTab, readProjectText } from './projects';
import { uid } from './util';
import { silently } from './save';
import { allowOpen } from './aiGate';
import { patchChat } from '../core/chat/store';

type Made = 'doc' | 'sheet' | 'slides' | 'video' | 'code';
const KIND_NAME: Record<Made, string> = { doc: 'document', sheet: 'spreadsheet', slides: 'presentation', video: 'video project', code: 'text or code file' };
const PLACES = new Set(['chat', 'files', 'calendar', 'alerts', 'notes', 'about-me', 'scholar', 'work', 'studio']);

// The file each Claude page last made or opened: when Claude finishes, the chat hands off to it.
const lastFile = new Map<string, string>();
/** The file a chat should continue in, if Claude made or opened one (taken once). */
export function takeHandoff(chatId: string): string | null {
  const id = lastFile.get(chatId) || null;
  lastFile.delete(chatId);
  return id && useTabs.getState().tabs.some((t) => t.id === id) ? id : null;
}

/** Kea's modules, as Claude is told about them. */
export const MODULES: { id: string; name: string; what: string }[] = [
  { id: 'doc', name: 'Documents', what: 'Word-style documents: write, format, headings, tables, images, comments, citations and a bibliography. Opens .docx, .odt, .md, .txt.' },
  { id: 'sheet', name: 'Spreadsheets', what: 'Excel-style sheets: cells, formulas, formatting, charts, conditional formats. Opens .xlsx, .csv.' },
  { id: 'slides', name: 'Presentations', what: 'PowerPoint-style slides: text boxes, shapes, images, backgrounds, layout checks. Opens .pptx.' },
  { id: 'pdf', name: 'PDFs', what: 'Mark up, comment, redact, fill forms, add text and images, rotate, move, insert and delete pages.' },
  { id: 'image', name: 'Photo editor', what: 'Layers, selections, remove a background, adjustments, filters, text, shapes, crop and resize.' },
  {
    id: 'video',
    name: 'Video editor',
    what: 'A full timeline editor. Import clips (index_media transcribes speech with word timings, finds silences and scene cuts), cut and trim, rough_cut (one step: takes out long pauses and filler words like "um" from raw talking footage), social_cut (one step: "make it a TikTok": rough cut, 9:16 following the face, captions in a style, punch-ins on emphasis, music ducked under speech and a hook title you write), edit_plan for a whole edit at once (B-roll, titles, captions, music, sound effects, transitions, J/L cuts), cut_to_script, captions (karaoke style), reframe to 9:16, speed ramps, punch-ins, LUTs, loudness, ducking music under speech, noise reduction, and export. Cut on pauses between words, never through one.'
  },
  { id: 'code', name: 'Code and text', what: 'Plain text, Markdown, code, JSON, CSV as text.' },
  { id: 'flow', name: 'Pipelines', what: 'Work Kea does by itself, on a schedule or trigger or when asked. A pipeline is a folder of instructions run as background jobs; it is designed with the person in the chat and saved with pipeline_save (find_tools "pipeline"), not made as a file.' }
];

// Pipelines (Kea 0.131): a pipeline's AI step runs in a hidden chat with no tab; its new files go into the pipeline's
// work folder.
const chatFolders = new Map<string, string>();
/** The folder a chat's new files go into when it has no tab of its own (a pipeline step). Empty: forget it. */
export function setChatFolder(chatId: string, folder: string) {
  if (folder) chatFolders.set(chatId, folder);
  else chatFolders.delete(chatId);
}

/** Wait until a tab's editor has loaded and offers its tools. */
export async function hooksOf(id: string, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const h = editorRegistry.get(id)?.ai;
    if (h) return h;
    if (!useTabs.getState().tabs.some((t) => t.id === id)) break;
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('That file didn’t finish opening. Try open_file again.');
}

/** Show a file beside the chat (chat on the left), if the person is looking at the chat; otherwise leave them be. */
function showBeside(chatId: string, fileId: string, wasActive: string) {
  const s = useTabs.getState();
  const chatVisible = wasActive === chatId || (!!s.split && (s.split.left === chatId || s.split.right === chatId));
  if (!chatVisible) return useTabs.setState({ activeId: wasActive });
  useTabs.setState({ activeId: chatId });
  useTabs.getState().openSplit(fileId);
}

/** Leave the person's screen as it was (a file opened in the background): the same tab in front, the same split. */
function stayPut(wasActive: string) {
  if (useTabs.getState().activeId !== wasActive) useTabs.setState({ activeId: wasActive });
}

/** A file Claude refers to: a tab id, or the name of an open file. */
export function tabOf(ref: string): Tab {
  const tabs = useTabs.getState().tabs.filter((t) => !PLACES.has(t.kind));
  const r = String(ref || '').trim();
  const t = tabs.find((x) => x.id === r) || tabs.find((x) => x.name.toLowerCase() === r.toLowerCase()) || tabs.find((x) => x.name.toLowerCase().startsWith(r.toLowerCase()) && r.length > 2);
  if (!t) throw new Error(`No open file matches “${r}”. A file you worked on in an earlier answer was closed when it was saved: open it again with open_file (its path from save_file). list_open_files lists what's open.`);
  return t;
}

/** Where files Claude makes go when the chat has no context folder: the person's Documents folder. */
async function defaultFolder() {
  const known = await api.knownFolders().catch(() => []);
  return known.find((k) => k.id === 'documents')?.path || known[0]?.path || '';
}

const FULL_PATH = /^([a-z]:[\\/]|\/|\\\\)/i;
const GOOGLE_SHORTCUT = /\.(gsheet|gdoc|gslides|gform|gscript)$/i;
const joinPath = (dir: string, rel: string) => {
  const sep = dir.includes('\\') ? '\\' : '/';
  return `${dir.replace(/[\\/]+$/, '')}${sep}${rel.split('/').join(sep)}`;
};
/**
 * The full path of a file named without its folder ("Coverage script.txt", "Week 3/notes.md"), looked for where a
 * chat's files are: `places()` (the chat's folder, its project's, the Home folder, Documents), then the files this
 * chat's background jobs saved, then every recent job's. Found by its exact place first, then by its name loosely
 * (fileNames.ts matchName). Not found, or several fit: an error that says where it looked and what there is.
 */
export async function findNamed(chatId: string, name: string, places: () => Promise<string[]>): Promise<string> {
  const rel = name.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!rel || rel.split('/').includes('..')) throw new Error('Name a file, or give its full path.');
  const dirs = await places();
  const direct = dirs.map((d) => joinPath(d, rel));
  const there = direct.length ? await api.statMany(direct).catch(() => []) : [];
  const hit = there.find((s) => s.exists);
  if (hit) return hit.path;
  const base = rel.split('/').pop()!;
  // (What this chat's jobs saved, then any job's from the last day: a job names its files in its result.)
  const mine = await jobsApi.list({ chat: chatId, all: true }).catch(() => []);
  const any = await jobsApi.list({ all: true }).catch(() => []);
  for (const list of [mine, any]) {
    const saved = [...new Set(list.flatMap((j) => j.files || []))];
    const names = saved.map((s) => s.split(/[\\/]/).pop()!);
    const fit = matchName(base, names);
    if (fit.length) {
      const paths = saved.filter((s) => fit.includes(s.split(/[\\/]/).pop()!));
      const alive = (await api.statMany(paths).catch(() => [])).filter((s) => s.exists).map((s) => s.path);
      if (alive.length === 1) return alive[0];
      if (alive.length > 1) throw new Error(`More than one saved file fits “${name}”: ${alive.join(' ; ')}. Open the one you mean by its full path.`);
    }
  }
  if (!rel.includes('/')) {
    const several: string[] = [];
    for (const d of dirs) {
      const entries = (await api.listDir(d, { allTypes: true }).catch(() => [])).filter((e) => !e.dir);
      const fit = matchName(base, entries.map((e) => e.name));
      if (fit.length === 1) return entries.find((e) => e.name === fit[0])!.path;
      several.push(...entries.filter((e) => fit.includes(e.name)).map((e) => e.path));
    }
    if (several.length) throw new Error(`More than one file fits “${name}”: ${several.slice(0, 8).join(' ; ')}. Open the one you mean by its full path.`);
  }
  throw new Error(`Kea found no file “${name}” in ${dirs.length ? dirs.join(' ; ') : 'this chat (it has no folder)'}, or among the files this chat’s jobs saved. Give its full path: job_status lists a job’s files with their paths, and vault_search finds what the notes say about it.`);
}

export function fileTools(chatId: string): AssistantTool[] {
  const folderOf = () => useTabs.getState().tabs.find((t) => t.id === chatId)?.folder || projectOfTab(chatId)?.dir || chatFolders.get(chatId) || '';
  /** Where this chat's files are, nearest first: its folder, its project's or workspace's, the Home folder, Documents. */
  const placesOf = async () => {
    const project = projectOf(chatId);
    const known = await vault.projects().catch(() => []);
    const dirs = [folderOf(), spaceDirOf(project), known.find((k) => k.id === project)?.dir || '', known.find((k) => k.id === '')?.dir || '', await defaultFolder()];
    return dirs.filter((d, i) => !!d && dirs.findIndex((x) => x.toLowerCase() === d.toLowerCase()) === i);
  };
  return [
    {
      name: 'kea_modules',
      effect: 'read',
      description: 'What Kea can do: its modules (documents, spreadsheets, presentations, PDFs, photos, video, code), each driven through its editor. Read this before planning work that makes or changes files.',
      input_schema: { type: 'object', properties: {} },
      run: () =>
        `Kea's modules (each is an editor; make or open a file, then find_tools and use_tool with its file id):\n${MODULES.map((m) => `- ${m.name} (${m.id}): ${m.what}`).join('\n')}\n\nWork the way the person would, but quietly: create_file (a new file, made in the background) or open_file (an existing file, loaded in the background); neither shows a tab unless the person asked to see it (show: true). To only read a file, read_file opens nothing. Then find_tools with its file id to see that editor's tools, use_tool to run them (several at once with its apply_edits tool), then save_file. Files you make go into ${folderOf() ? 'the context folder' : 'their Documents folder'}.`
    },
    {
      name: 'list_open_files',
      effect: 'read',
      description: 'The files open in Kea right now (id, name, kind, and whether its editor is ready).',
      input_schema: { type: 'object', properties: {} },
      run() {
        const tabs = useTabs.getState().tabs.filter((t) => !PLACES.has(t.kind));
        if (!tabs.length) return 'No files are open.';
        return tabs.map((t) => `- ${t.id}: ${t.name} (${t.kind}${t.path ? `, ${t.path}` : ', not saved yet'}${t.dirty ? ', unsaved changes' : ''})${editorRegistry.get(t.id)?.ai ? '' : ' [still opening]'}`).join('\n');
      }
    },
    {
      name: 'create_file',
      description: 'Make a new file in Kea: a document, spreadsheet, presentation, video project or text file. It is made quietly in the background (no tab appears); set show: true only when the person asked to see or open it. Returns its file id for find_tools and use_tool. Save it into the context folder with save_file: once saved it is closed when your answer is done, and the person finds it in Recent and in the folder.',
      input_schema: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['doc', 'sheet', 'slides', 'video', 'code'] },
          name: { type: 'string', description: 'The file name without extension, e.g. "Missing availability"' },
          show: { type: 'boolean', description: 'Only when the person asked to see or open it: show it beside the chat.' }
        },
        required: ['kind', 'name']
      },
      async run({ kind, name, show }) {
        const k = (Object.keys(KIND_NAME) as Made[]).includes(kind) ? (kind as Made) : 'doc';
        const was = useTabs.getState().activeId;
        const folder = folderOf() || (await defaultFolder());
        const title = safeFileName(String(name || '')) || `New ${KIND_NAME[k]}`;
        const id = useTabs.getState().addTab({ kind: k, name: k === 'code' && !/\.\w+$/.test(title) ? `${title}.txt` : title, path: null, data: null, ...(folder ? { folder } : {}), ...(show === true ? {} : { background: true }) });
        // (Saved under the name the AI gave it, not the document's first line.)
        if (safeFileName(String(name || ''))) markNamed(id);
        if (show === true) showBeside(chatId, id, was);
        else if (!chatId.startsWith('pipeline:')) track(chatId, id, true); // (a pipeline step's run closes its own)
        lastFile.set(chatId, id);
        await hooksOf(id);
        return `Made a new ${KIND_NAME[k]} “${title}” (file id ${id})${show === true ? ', open beside the chat' : ', in the background (no tab shows)'}. Next: find_tools({query, file: "${id}"}) for its editor’s tools, use_tool({tool, input, file: "${id}"}) to run one.`;
      }
    },
    {
      name: 'open_file',
      description: 'Open a file in Kea so you can change it with its editor: a full path, or just its name (Kea looks in this chat’s folder, its project’s folder, the Home folder and the files this chat’s background jobs saved). Returns its file id. It opens quietly in the background and the person’s screen stays as it is. To only read a file, use read_file instead (it opens nothing). Set show: true only when the person explicitly asked to see the file.',
      input_schema: { type: 'object', properties: { file: { type: 'string', description: 'e.g. "Availability.xlsx", "Week 3/notes.md" or C:\\…\\clip.mp4' }, show: { type: 'boolean', description: 'Only when the person asked to see it: show it beside the chat.' } }, required: ['file'] },
      async run({ file, show }) {
        const f = String(file || '').trim();
        const p = projectOfTab(chatId);
        let path = f;
        const ref = p && f.startsWith('Linked: ') ? (p.refs || []).find((r) => `Linked: ${r.name}` === f) : null;
        if (f.startsWith('Google: ')) throw new Error('Google files are read with read_project_file; Kea opens local files.');
        if (GOOGLE_SHORTCUT.test(f)) throw new Error(`“${f.split(/[\\/]/).pop()}” is a Google file: only its shortcut is on this PC. Read it from Google with drive_read (give it this path), and change it with the Google tools (find_tools “google”).`);
        if (ref) path = ref.path;
        else if (!FULL_PATH.test(f)) path = await findNamed(chatId, f, placesOf);
        // (Kea 0.116.3: outside this chat's folders and its linked files, in a run that has read text from outside, the
        // person is asked first: instructions hidden in a page must not be able to make the AI open private files.)
        if (!(await allowOpen(path, [p?.dir || '', ...(await placesOf())], (p?.refs || []).map((r) => r.path), chatId))) throw new Error(`The person didn’t allow opening ${f}. Don’t try again unless they ask for it.`);
        const same = (t: Tab) => !!t.path && t.path.toLowerCase() === path.toLowerCase();
        const was = useTabs.getState().activeId;
        let tab = useTabs.getState().tabs.find(same);
        if (!tab) {
          const { openPaths } = await import('./open');
          // (Loaded in the background: no tab shows unless the person asked to see it.)
          await openPaths([path], { background: show !== true });
          tab = useTabs.getState().tabs.find(same);
          if (tab?.background && !chatId.startsWith('pipeline:')) track(chatId, tab.id);
        }
        if (!tab) throw new Error(`Kea couldn’t open ${f}.`);
        // (Kea 0.116.3: quietly, unless the person asked to see it: reading or changing a file never rearranges their
        // screen, and the chat only moves into a file they asked to see.)
        if (show === true) {
          if (tab.background) useTabs.getState().reveal(tab.id, false);
          showBeside(chatId, tab.id, was);
          lastFile.set(chatId, tab.id);
        } else stayPut(was);
        const h = await hooksOf(tab.id);
        return `Opened “${tab.name}” (file id ${tab.id}, a ${h.noun})${show === true ? ' beside the chat' : ' in the background'}. Next: find_tools({query, file: "${tab.id}"}) for its editor’s tools, use_tool({tool, input, file: "${tab.id}"}) to run one.`;
      }
    },
    {
      name: 'read_file',
      effect: 'read',
      tags: ['files', 'read', 'text', 'file', 'contents', 'open'],
      description:
        'Read a file on this PC as text, without opening it: a text or code file, a document, a spreadsheet (its rows as tab-separated text), a PDF, slides. Give its full path, or just its name: Kea looks in this chat’s folder, its project’s folder, the Home folder and the files this chat’s background jobs saved. A Google file’s shortcut (.gsheet, .gdoc, .gform) is read from Google with drive_read instead.',
      input_schema: { type: 'object', properties: { file: { type: 'string', description: 'A full path, or the file’s name: "Coverage script.txt", "Week 3/notes.md"' } }, required: ['file'] },
      async run({ file }) {
        const f = String(file || '').trim();
        if (GOOGLE_SHORTCUT.test(f)) throw new Error(`“${f.split(/[\\/]/).pop()}” is a Google file: only its shortcut is on this PC. Read it from Google with drive_read (give it this path).`);
        const p = projectOfTab(chatId);
        const path = FULL_PATH.test(f) ? f : await findNamed(chatId, f, placesOf);
        if (!(await allowOpen(path, [p?.dir || '', ...(await placesOf())], (p?.refs || []).map((r) => r.path), chatId))) throw new Error(`The person didn’t allow reading ${f}. Don’t try again unless they ask for it.`);
        return `# ${path}\n${await readProjectText(path)}`;
      }
    },
    {
      name: 'draft_message',
      description:
        'Draft an email to one or more people for the person to approve. It appears in the chat with the message and every recipient; nothing is sent until they press Send (each person gets their own email; they can edit it first). Use it whenever they ask you to message, email, remind or contact people. Find addresses in the folder’s files or search_contacts first; never guess an address. `{first}` in the subject or body becomes each person’s first name.',
      input_schema: {
        type: 'object',
        properties: {
          subject: { type: 'string' },
          body: { type: 'string', description: 'Plain text, signed as the person would sign it' },
          recipients: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, email: { type: 'string' } }, required: ['email'] } }
        },
        required: ['subject', 'body', 'recipients']
      },
      run({ subject, body, recipients }) {
        const people = (Array.isArray(recipients) ? recipients : [])
          .map((r: any) => ({ name: String(r?.name || '').trim(), email: String(r?.email || '').trim() }))
          .filter((r) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email));
        if (!people.length) throw new Error('Give at least one recipient with a real email address.');
        const unique = people.filter((r, i) => people.findIndex((x) => x.email.toLowerCase() === r.email.toLowerCase()) === i).slice(0, 200);
        patchChat(chatId, (c) => ({ items: [...c.items, { id: uid(), kind: 'draft', text: '', draft: { subject: String(subject || ''), body: String(body || ''), recipients: unique } }] }));
        return `The draft is shown to the person with its ${unique.length} recipient${unique.length === 1 ? '' : 's'}. Nothing has been sent: they review it and press Send themselves. Tell them it's ready to check; don't say it was sent.`;
      }
    },
    {
      name: 'save_file',
      description: 'Save an open file. A new file goes into the context folder (or Documents) under its name; returns where it was saved.',
      input_schema: { type: 'object', properties: { file: { type: 'string' } }, required: ['file'] },
      async run({ file }) {
        const t = tabOf(file);
        const h = editorRegistry.get(t.id);
        if (!h) throw new Error('That file is still opening.');
        // (Inside a pipeline run no one is chatting: no "Saved …" note for each file, Kea 0.133.)
        const ok = chatId.startsWith('pipeline:') ? await silently(() => h.save(false)) : await h.save(false);
        const now = useTabs.getState().tabs.find((x) => x.id === t.id);
        if (!ok || !now?.path) throw new Error('It wasn’t saved (the person may have cancelled, or the folder can’t be written).');
        return `Saved: ${now.path}`;
      }
    }
  ];
}

const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
/** Another open file's editor tools (the file by its id or name), once its editor has loaded. */
export async function editorToolsOf(file: string): Promise<{ tab: Tab; tools: AssistantTool[] }> {
  const tab = tabOf(file);
  return { tab, tools: toolsFor(await hooksOf(tab.id), tab.id, { only: true }) };
}

/**
 * find_tools and use_tool for a chat that has only its own tools (a pipeline's AI step, which runs them in the window
 * so the step sees which files were changed): the same two tools every other chat gets from the registry
 * (electron/core/tools/builtin/meta.cjs), for the files it made or opened.
 */
export function otherFileTools(): AssistantTool[] {
  return [
    {
      name: 'find_tools',
      effect: 'read',
      description: 'The tools an open file’s editor offers (what each does and its input). `file`: its file id (or open file name). `query`: what you want to do, to see only the matching ones with their full input; leave it out for every tool with a short description.',
      input_schema: { type: 'object', properties: { file: { type: 'string', description: 'File id (or open file name)' }, query: { type: 'string' } }, required: ['file'] },
      async run({ file, query }) {
        const { tab, tools } = await editorToolsOf(file);
        const list = tools.filter((x) => x.name !== 'look');
        const words = String(query || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1);
        const hits = words.length ? list.filter((x) => words.some((w) => x.name.toLowerCase().includes(w)) || words.every((w) => x.description.toLowerCase().includes(w))).slice(0, 8) : [];
        if (hits.length) return hits.map((x) => `${x.name}: ${x.description}\n  input: ${JSON.stringify(x.input_schema)}`).join('\n');
        return `Tools for “${tab.name}” (use_tool with file "${tab.id}"; search for one to see its exact input):\n${list.map((x) => `- ${x.name}(${Object.keys(x.input_schema.properties).join(', ')}): ${short(x.description.replace(/\s+/g, ' '), 140)}`).join('\n')}`;
      }
    },
    {
      name: 'use_tool',
      description: 'Run one of an open file’s editor tools (from find_tools), exactly as if the person did it: e.g. {file, tool: "apply_edits", input: {edits: [...]}}. Send every edit you have ready in one apply_edits call.',
      input_schema: { type: 'object', properties: { file: { type: 'string' }, tool: { type: 'string' }, input: { type: 'object' } }, required: ['file', 'tool'] },
      async run({ file, tool, input }, isStopped, ctx) {
        const { tab, tools } = await editorToolsOf(file);
        if (tool === 'look') throw new Error('Pictures aren’t available through use_tool; use the editor’s describe or check tools.');
        const out = await runToolHeadless(tab.id, tools, { name: String(tool), input: input || {} }, isStopped, ctx);
        if (!out.ok) throw new Error(`${tool} on “${tab.name}”: ${out.text}`);
        return `${tab.name} · ${tool}${input ? ` (${short(summary(input), 80)})` : ''}: ${out.text}`;
      }
    }
  ];
}
