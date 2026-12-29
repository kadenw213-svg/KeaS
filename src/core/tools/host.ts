// The window's half of Kea's tools (docs/contracts/stage2.md, section 5). The registry and the gate are in the main
// process (electron/core/tools); the tools that need an open editor or a chat run here. A family offers its tools
// with provide(); the main process asks this host to list them for a scope and to run one, and every engine, the
// tool server and the window's own loop reach them only that way.
//
//   provide('sheet', (scope) => tools)     offer a family's tools for the scopes it serves ([] for the others)
//   startToolHost({ ... })                 answer the main process (once, at app start: families.ts)
import { api } from '../../lib/api';
import type { AssistantTool, ToolRunCtx } from '../../store';

/** Who is asking (docs/contracts/stage2.md "Scope"). */
export interface ToolScope {
  /** The chat (today its tab id). */
  tab?: string;
  /** Only that chat's own editor tools. */
  only?: boolean;
  /** A voice call (core/voice): the tools of the file in front, for a conversation that has no chat to show cards in. */
  call?: boolean;
  /** Another open file's editor tools, for a chat working in it (find_tools / use_tool with `file`). */
  file?: string;
  /** A project folder's tools. */
  project?: string;
  info?: { name?: string; dailyLimit?: number };
  /** The person's connections on an allow-list (a Claude Code session started from Kea). */
  refs?: string[];
  /** An app outside Kea: the workspace tools and the active file's. */
  outside?: boolean;
  /** Who is asking, in words for the person. */
  label?: string;
  /** The chat a call is made for, when the scope itself isn't that chat's. */
  chat?: string;
  /** The engine can't search the web by itself. */
  search?: boolean;
}
export type WindowTool = AssistantTool;
export interface ToolOutcome {
  ok: boolean;
  text: string;
  image?: { dataUrl: string; width?: number; height?: number; note?: string };
}
type Provider = (scope: ToolScope) => WindowTool[] | Promise<WindowTool[]>;

const providers = new Map<string, Provider>();
/** Offer a family's tools. The provider is asked at every listing, so it always answers for the editors open now. */
export function provide(owner: string, tools: Provider): () => void {
  providers.set(owner, tools);
  return () => {
    if (providers.get(owner) === tools) providers.delete(owner);
  };
}

/** Every provider's tools for a scope; the first of a name wins. */
export async function windowTools(scope: ToolScope): Promise<WindowTool[]> {
  const out: WindowTool[] = [];
  const seen = new Set<string>();
  for (const [owner, p] of providers) {
    let list: WindowTool[] = [];
    try {
      list = await p(scope);
    } catch (e) {
      console.warn(`[tools] the ${owner} tools couldn’t be listed:`, e);
    }
    for (const t of list) if (!seen.has(t.name) && seen.add(t.name)) out.push(t);
  }
  return out;
}

/** A tool as the registry keeps it (electron/core/tools/registry.cjs): no code, host "window". */
export const recordOf = (t: WindowTool) => ({
  id: t.name,
  title: t.title || t.name.replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase()),
  description: t.description,
  input_schema: t.input_schema,
  host: 'window',
  source: t.source || 'core',
  effect: (t as any).changes === true && !t.effect ? 'by-name' : t.effect || 'write-local',
  tags: t.tags || [],
  ...(t.pinned ? { pinned: true } : {}),
  ...(t.undo ? { undo: t.undo } : {})
});

export interface HostParts {
  /** Run one tool of a scope's list. */
  run(scope: ToolScope, tools: WindowTool[], name: string, input: any, isStopped: () => boolean, ctx: ToolRunCtx): Promise<ToolOutcome>;
  resources(scope: ToolScope): Promise<{ resources: any[]; templates: any[] }> | { resources: any[]; templates: any[] };
  readResource(scope: ToolScope, uri: string): Promise<{ text?: string; blob?: string; mimeType: string }>;
  tabs(): any[];
  /** The gate's question, in the chat it is about: true, false, or null when no one is there to answer. */
  ask(q: { chat: string; effect: string; what: string; where?: string }): Promise<boolean | null>;
  /** go_to (electron/core/goto/tool.cjs): what only the window can open (`extras`), and opening a target here (`open`). */
  go(a: { op?: string; target?: any; chat?: string }): Promise<{ extra?: any[]; skip?: string[]; ok?: boolean }>;
}

let started = false;
/** Answer the main process's requests. Call once at app start, after the families are provided. */
export function startToolHost(parts: HostParts) {
  if (started || !api.tools) return;
  started = true;
  const stopped = new Set<string>();
  api.tools.onWindowStop(({ callId }) => stopped.add(callId));
  api.tools.onAsk(async (q) => {
    let allow: boolean | null = null;
    try {
      allow = await parts.ask(q);
    } catch {}
    api.tools.answer(q.askId, allow);
  });
  api.tools.onWindowRequest(async (req) => {
    const done = (result: any) => api.tools.windowRespond(req.callId, { ok: true, result });
    const fail = (error: string) => api.tools.windowRespond(req.callId, { ok: false, error });
    const scope: ToolScope = req.scope || {};
    try {
      switch (req.kind) {
        case 'list':
          return done({ tools: (await windowTools(scope)).map(recordOf) });
        case 'call': {
          const ctx: ToolRunCtx = { approve: async (a) => !!(await api.tools.approve(req.callId, a))?.allow, chat: String((req as any).chat || scope.tab || scope.chat || '') };
          try {
            return done(await parts.run(scope, await windowTools(scope), String(req.name || ''), req.input || {}, () => stopped.has(req.callId), ctx));
          } finally {
            stopped.delete(req.callId);
          }
        }
        case 'resources':
          return done(await parts.resources(scope));
        case 'resource':
          return done(await parts.readResource(scope, String(req.uri || '')));
        case 'tabs':
          return done({ tabs: parts.tabs() });
        case 'go':
          return done(await parts.go(req as any));
        default:
          return fail(`Unknown tool request “${req.kind}”.`);
      }
    } catch (err: any) {
      fail(String(err?.message || err));
    }
  });
  api.tools.windowReady();
}
