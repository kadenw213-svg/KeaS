// The tool families that run in the window, offered to the one registry (host.ts; docs/contracts/stage2.md section 5):
//   chat         a chat's tools: its editor's, and what every chat gets (src/lib/editorTools.ts toolsFor)
//   file         another open file's editor tools, for a chat working in it (find_tools / use_tool with `file`)
//   outside      for an app outside Kea: the workspace tools (tabs, open a file, jobs) and the active file's
//   connections  the person's MCP servers and saved APIs on a session's allow-list (src/lib/connectionTools.ts)
// An editor's own tools reach the registry through its AiHooks (the "chat" and "file" families); an editor that wants
// a family of its own (B: batch tools) calls provide() from host.ts the same way.
import { api } from '../../lib/api';
import { useTabs, editorRegistry, type AssistantTool } from '../../store';
import { provide, startToolHost, type ToolScope, type WindowTool } from './host';
import { listTabs, toolsFor, runToolHeadless, picture, hooksForTab, activeTabId, family } from '../../lib/editorTools';
import { editorToolsOf } from '../../lib/fileTools';
import { askChoice } from '../../lib/askPerson';
import { askSentence } from './askWords';
import { askInCall, isCall } from '../voice/call';
import { openPaths } from '../../lib/open';
import { allowOpen } from '../../lib/aiGate';
import { jobStatus, cancelJob } from '../../lib/jobs';
import { startPay } from '../pay/store';
import { openTarget, windowCandidates } from '../goto/go';
import { chatOf } from '../chat/store';

const DOC_LIMIT = 400_000;

/** Which kind of scope this is: one family answers each. */
const kindOf = (s: ToolScope) => (s.refs ? 'connections' : s.project ? 'project' : s.file ? 'file' : s.outside ? 'outside' : s.tab ? 'chat' : 'none');
/** The tab a scope's tools act on. */
const tabOfScope = (s: ToolScope) => (s.outside ? activeTabId() : s.tab || '');

// ---------- For an app outside Kea: the workspace itself ----------
const outsideTools = (): AssistantTool[] =>
  family(
    [
      {
        name: 'kea_list_tabs',
        description: 'List the files open in Kea: each with its id, name, kind, whether it offers tools, and which one is active. Also readable, with no turn cost, as the resource kea://workspace/tabs.',
        input_schema: { type: 'object', properties: {} },
        effect: 'read',
        run: () => JSON.stringify(listTabs(), null, 1)
      },
      {
        name: 'kea_focus_tab',
        description: 'Make a tab the active editor, so the editor tools (and the look picture) act on it. Pass the id from kea_list_tabs.',
        input_schema: { type: 'object', properties: { tab: { type: 'string' } }, required: ['tab'] },
        run({ tab }) {
          const t = useTabs.getState().tabs.find((x) => x.id === tab);
          if (!t) throw new Error('No tab with that id. Call kea_list_tabs for the ids.');
          useTabs.getState().setActive(t.id);
          return `Focused "${t.name}".`;
        }
      },
      {
        name: 'kea_open_file',
        description: 'Open a file from disk in Kea (absolute path) and make it the active editor. The file opens in the right editor for its type.',
        input_schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
        async run({ path }) {
          if (!path) throw new Error('Give a file path.');
          // (A file that isn't open yet is asked about first.)
          if (!(await allowOpen(String(path), []))) throw new Error('The person didn’t allow opening that file.');
          await openPaths([String(path)]);
          return `Opened "${String(path)}".`;
        }
      },
      {
        name: 'kea_jobs_status',
        description: 'Check long-running work started by a tool (indexing a clip, exporting a video). With a jobId, returns that job; otherwise lists recent jobs. Each has status (running/done/error/canceled), progress 0–1, a note, and, when done, a small result.',
        input_schema: { type: 'object', properties: { jobId: { type: 'string' } } },
        effect: 'read',
        run: ({ jobId }) => JSON.stringify(jobStatus(jobId), null, 1)
      },
      {
        name: 'kea_jobs_cancel',
        description: 'Cancel a running job.',
        input_schema: { type: 'object', properties: { jobId: { type: 'string' } }, required: ['jobId'] },
        run({ jobId }) {
          if (!cancelJob(String(jobId || ''))) throw new Error('No running job with that id.');
          return 'Canceled.';
        }
      }
    ],
    { tags: ['workspace', 'tabs'] }
  );

// ---------- Resources (an outside app reads these with no turn cost) ----------
async function documentText(tabId: string): Promise<string> {
  const hooks = hooksForTab(tabId);
  if (!hooks) throw new Error('That view has no readable document.');
  const d = await hooks.getDocument();
  const text = d.annotated ?? (d.sections.length > 1 ? d.sections.map((s) => `### ${s.label}\n${s.text}`).join('\n\n') : d.full);
  return text.length > DOC_LIMIT ? `${text.slice(0, DOC_LIMIT)}\n\n[cut off: ${text.length - DOC_LIMIT} more characters]` : text;
}
function resourceList(scope: ToolScope) {
  const resources: { uri: string; name: string; mimeType: string; description?: string }[] = [{ uri: 'kea://workspace/tabs', name: 'Open tabs', mimeType: 'application/json', description: 'The files open in Kea right now.' }];
  for (const t of listTabs()) {
    if (!t.tools) continue;
    resources.push({ uri: `kea://tab/${t.id}/document`, name: `${t.name} (text)`, mimeType: 'text/plain', description: `The ${t.noun || 'file'} "${t.name}" as text.` });
    resources.push({ uri: `kea://tab/${t.id}/image`, name: `${t.name} (picture)`, mimeType: 'image/png', description: `What "${t.name}" looks like right now.` });
    // Resources the editor contributes itself (a video's transcript, scene index, project JSON).
    try {
      for (const r of hooksForTab(t.id)?.resources?.() || []) resources.push(r);
    } catch {
      /* an editor still loading its resources isn't fatal */
    }
  }
  // (A chat's run sees only its own file's.)
  if (scope.tab) {
    const own = new Set((hooksForTab(scope.tab)?.resources?.() || []).map((r) => r.uri));
    return { resources: resources.filter((r) => r.uri.startsWith(`kea://tab/${scope.tab}/`) || own.has(r.uri)), templates: [] };
  }
  return {
    resources,
    templates: [
      { uriTemplate: 'kea://tab/{tabId}/document', name: 'Tab document (text)', mimeType: 'text/plain' },
      { uriTemplate: 'kea://tab/{tabId}/image', name: 'Tab picture', mimeType: 'image/png' }
    ]
  };
}
async function readResource(scope: ToolScope, uri: string): Promise<{ text?: string; blob?: string; mimeType: string }> {
  if (scope.tab && !uri.startsWith(`kea://tab/${scope.tab}/`)) {
    const got = await hooksForTab(scope.tab)?.readResource?.(uri);
    if (!got) throw new Error('That resource belongs to another file.');
    return got;
  }
  if (uri === 'kea://workspace/tabs') return { text: JSON.stringify(listTabs(), null, 1), mimeType: 'application/json' };
  const m = /^kea:\/\/tab\/([^/]+)\/(document|image)$/.exec(uri);
  if (m) {
    const [, tabId, what] = m;
    if (!useTabs.getState().tabs.some((t) => t.id === tabId)) throw new Error('That tab is not open.');
    if (what === 'document') return { text: await documentText(tabId), mimeType: 'text/plain' };
    const img = await picture(tabId);
    if (!img) throw new Error('That tab can’t produce a picture right now.');
    return { blob: img.dataUrl.split(',')[1], mimeType: 'image/png' };
  }
  // Otherwise ask each editor whether this is one of its own resources.
  for (const t of useTabs.getState().tabs) {
    const got = await hooksForTab(t.id)?.readResource?.(uri);
    if (got) return got;
  }
  throw new Error(`Unknown resource "${uri}".`);
}

/** Run one tool of a scope's list: an editor's against its tab (one undo step, `look` as a picture). */
async function run(scope: ToolScope, tools: WindowTool[], name: string, input: any, isStopped: () => boolean, ctx: Parameters<typeof runToolHeadless>[4]) {
  const kind = kindOf(scope);
  let tabId = tabOfScope(scope);
  if (kind === 'file') tabId = (await editorToolsOf(scope.file!)).tab.id;
  if ((kind === 'chat' || kind === 'file') && !editorRegistry.get(tabId)?.ai) return { ok: false, text: 'That file was closed.' };
  if (kind === 'outside' && !tools.some((t) => t.name === name) && !editorRegistry.get(tabId)?.ai) return { ok: false, text: 'No editor is active (open or focus a file first). kea_list_tabs shows what’s open.' };
  return runToolHeadless(tabId, tools, { name, input }, isStopped, ctx);
}

/**
 * The gate's question (electron/core/tools/gate.cjs), in the chat it is about: before something that sends, posts,
 * deletes or pays. true or false is the person's answer; null: there is no one in that chat to ask (a pipeline
 * step's hidden chat, a chat that was closed), or they never answered.
 */
async function askInChat(q: { chat: string; effect: string; what: string; where?: string }): Promise<boolean | null> {
  // (A voice call has no chat: its question shows beside the call. core/voice/call.ts.)
  if (isCall(q.chat)) return askInCall(askSentence(q));
  if (!q.chat || /^(pipeline|grade):/.test(q.chat) || !useTabs.getState().tabs.some((t) => t.id === q.chat)) return null;
  const answer = await askChoice(q.chat, askSentence(q), ['Allow', 'Don’t']);
  return answer === '' ? null : answer === 'Allow';
}

let started = false;
/** Offer the window's families and start answering the main process. Call once at app start. */
export function startTools() {
  if (started) return;
  started = true;
  // (A voice call asks out loud: a question card would sit in a chat nobody is looking at.)
  provide('chat', (s) => (kindOf(s) === 'chat' ? toolsFor(editorRegistry.get(s.tab!)?.ai, s.tab, { only: !!s.only }).filter((t) => !s.call || t.name !== 'ask_person') : []));
  provide('file', async (s) => (kindOf(s) === 'file' ? (await editorToolsOf(s.file!)).tools : []));
  // (Not ask_person: an outside app's questions belong in its own app, not in a Kea chat.)
  provide('outside', (s) => (kindOf(s) === 'outside' ? [...outsideTools(), ...toolsFor(editorRegistry.get(activeTabId())?.ai, activeTabId(), { outside: true })] : []));
  provide('connections', async (s) => (kindOf(s) === 'connections' ? (await import('../../lib/connectionTools')).connectionTools(s.refs || [], s.label) : []));
  startToolHost({
    run,
    resources: resourceList,
    readResource,
    tabs: listTabs,
    ask: askInChat,
    // (go_to, the AI's "take me to": the main process finds the thing, the window opens it. core/goto/go.ts.)
    // (`skip`: the saved chat that is asking, which is named after the request itself.)
    go: async (a) => (a.op === 'open' ? { ok: !!a.target && (await openTarget(a.target)) } : { extra: windowCandidates(), skip: a.chat && chatOf(a.chat).chatId ? [`chat:${chatOf(a.chat).chatId}`] : [] })
  });
  // (Purchases the person approves: their cards go into the chats that asked. core/pay/store.ts.)
  startPay();
}
