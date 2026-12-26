import { create } from 'zustand';
import type { EditorKind } from './lib/fileTypes';
import { uid } from './lib/util';

export interface Tab {
  id: string;
  /**
   * A file's editor; 'chat': a chat's own page (the tab with id 'home' is the new-chat page, always there); the core's
   * places ('files', 'calendar', 'alerts', 'notes', 'about-me'); or a pack's screen ('scholar', 'work', 'studio').
   */
  kind: EditorKind | 'chat' | 'files' | 'calendar' | 'alerts' | 'notes' | 'about-me' | 'scholar' | 'work' | 'studio';
  /** A chat's page, or the notes page: the project it is in ('' Home, a workspace's name, a project folder's path). */
  project?: string;
  /** The notes page: the note it shows (none: the list). */
  note?: string;
  name: string;
  path: string | null;
  /** A new file made in a project: the folder its first save goes to (no Save dialog). */
  folder?: string;
  data: Uint8Array | null;
  dirty: boolean;
  /**
   * A cloud file edited in Kea and saved back where it lives: a Google Docs/Sheets/Slides file in Google Drive
   * (modifiedTime is the version it opened), or (Kea 0.160) a Word, Excel or PowerPoint file in OneDrive or Dropbox
   * (rev: the eTag or rev it opened; account: the Connection it came through).
   */
  remote?: { provider: 'google' | 'microsoft' | 'dropbox'; id: string; ext: string; localPath?: string; canEdit: boolean; modifiedTime?: string; rev?: string; account?: string };
  /** Bumped when the file is reloaded from disk so the editor remounts. */
  version: number;
  /** Kea 0.116: another device changed this file while it had unsaved changes here (lib/cloudChanges.ts): the next save keeps both. */
  diskChanged?: boolean;
  /**
   * Kea 0.137: a file the AI or a pipeline works on without showing it: loaded (its editor's tools work) but not in
   * the tab bar, never made the active tab, not remembered for the next session. `reveal` shows it; when the work is
   * done it's closed (saved) or shown (unsaved changes, so nothing is lost): lib/backgroundTabs.ts.
   */
  background?: boolean;
}

export interface EditorHandle {
  save(saveAs: boolean): Promise<boolean>;
  /**
   * A short reason when this tab's changes must wait for an explicit Save (autosave would lose or destroy
   * something the user didn't ask to lose), or null when autosave is safe. The editor shows the reason itself.
   */
  holdAutosave?(): string | null;
  print?(): Promise<void>;
  exportPdf?(): Promise<void>;
  /** Produce the file bytes without saving (used by automated checks). */
  debugBuild?(): Promise<Uint8Array>;
  /** Produce the PDF export without asking where to save (used by automated checks). */
  debugPdf?(): Promise<Uint8Array>;
  /** Hooks the AI sidebar uses to read and change the document. */
  ai?: AiHooks;
}

export interface DocSection {
  id: string;
  label: string;
  text: string;
}

export interface AiHooks {
  /** Short noun for the UI: "document", "PDF", "sheet", "presentation", "file". */
  noun: string;
  /** A Claude page (no file of its own): only its own tools, the project's and Kea's shared ones, none of the file tools. */
  workspace?: boolean;
  /** Only its own tools (and problem reports): no shared class, source, design or file-reading tools (a pipeline). */
  lean?: boolean;
  /** Only `tools`, nothing shared added (a pipeline's Web agent: it may read only its allowed sites). */
  toolsOnly?: boolean;
  /** The last word on the tools this chat gets, shared ones included (a pipeline step's hidden chat: what no one is there to approve is left out). */
  limitTools?(tools: AssistantTool[]): AssistantTool[];
  /** What Claude is told about where it is, in place of "[Open document: name]". */
  context?(): string;
  /**
   * Standing guidelines for this editor's chat, added to the system prompt (cached, so not paid again each turn): the
   * pipeline builder's planning rules (Kea 0.167).
   */
  guide?: string;
  /** Kea 0.167.1: an editor's own memory (a pipeline's), given once per conversation and again only after it changes. */
  memory?(): string;
  /** The usage label for this chat on KeaC (track-every-ai-tool: "pipeline:builder-chat"), and its conversation id stem. */
  feature?: string;
  conv?(): string;
  /** `annotated`: the text as Claude should read it (structure and formatting noted), when it differs from the sections. */
  getDocument(): Promise<{ full: string; sections: DocSection[]; annotated?: string }>;
  /** Replace the current selection; false if this editor can't. */
  replaceSelection?(text: string): boolean;
  /** What's highlighted right now, for Ask Claude (Ctrl+Shift+A): null when nothing is. `where`: "cells B2:D9". */
  focusSelection?(): { text: string; where?: string } | null;
  /** Insert after the selection / at the cursor (or as a comment for PDFs). */
  insertText?(text: string): boolean;
  /** Scroll to and highlight a quote from the document. */
  reveal?(quote: string): boolean;
  /** Find a quote and replace it (used by "Apply" on suggestions). */
  replaceQuote?(quote: string, replacement: string): boolean;
  /** Run edits so they show up as tracked suggestions (accept / reject) instead of changing the text. */
  track?<T>(fn: () => T): T;
  /** Leave a reviewer comment (from "Kea AI") on a quote; false if the quote can't be found. */
  addComment?(quote: string, text: string): boolean;
  /** Called before each of Claude's tool calls, so each is its own undo step. */
  beginStep?(): void;
  /** Called when the person sends Claude a request (remember where they are: Claude's "here") and when it's done. */
  beginRun?(): void;
  endRun?(): void;
  insertLabel?: string;
  /** What the editor looks like right now, for Claude to see (an image, a slide, a video frame). */
  getImage?(): Promise<{ dataUrl: string; width: number; height: number; note?: string } | null>;
  /** The editor's own actions Claude may call (Assistant sidebar): "apply a blur", "split the clip at 4.2 s". */
  tools?: AssistantTool[];
  /** Extra MCP resources this editor exposes for cheap reads (a video's transcript, a project's JSON). Full kea:// URIs. */
  resources?(): { uri: string; name: string; mimeType: string; description?: string }[];
  /** Read one of this editor's own resources; null if the URI isn't one of them. */
  readResource?(uri: string): Promise<{ text?: string; blob?: string; mimeType: string } | null>;
}

/** One action an editor offers Claude: a name, what it does, a JSON schema for its input, and the code that runs it. */
export interface AssistantTool {
  name: string;
  description: string;
  input_schema: { type: 'object'; properties: Record<string, unknown>; required?: string[] };
  /**
   * Runs the action and returns a short result for Claude ("Blurred layer 2 by 4 px"), or throws with what went wrong.
   * `ctx.approve`: ask the gate first about a step that turns out to send, pay, delete or submit (false: the person said no).
   */
  run(input: any, isStopped?: () => boolean, ctx?: ToolRunCtx): Promise<string> | string;
  // What the tool registry needs to know (docs/contracts/stage2.md section 2). All optional: an editor's tool that
  // says nothing is a change inside the open file ("write-local"), or a read when its name starts with a read verb.
  /** A few words for the person: "Format cells". */
  title?: string;
  /** What running it can do; the one gate goes by this. */
  effect?: ToolEffect;
  /** Words find_tools matches on; the first names its family ("sheet", "browser"). */
  tags?: string[];
  /** Always in an engine's tool list, even a lean one. */
  pinned?: boolean;
  /** Who offers it: "core", "editor:sheet", "pack:school", "connector:<name>", "mcp:<server>", "api:<name>". */
  source?: string;
  /** How to take it back, in a few words (the editor's own undo, by default). */
  undo?: string;
}
export type ToolEffect = 'read' | 'write-local' | 'write-external' | 'public' | 'spends-money';
export interface ToolRunCtx {
  approve(a: { effect?: 'public' | 'spends-money'; what: string; where?: string }): Promise<boolean>;
  /** The chat the call is for. */
  chat?: string;
}

/** Stable hooks object that always calls the editor's latest implementation. */
export function proxyAi(ref: { current: AiHooks }): AiHooks {
  const c = ref.current;
  return {
    get noun() {
      return ref.current.noun;
    },
    get insertLabel() {
      return ref.current.insertLabel;
    },
    getDocument: () => ref.current.getDocument(),
    get tools() {
      return ref.current.tools;
    },
    ...(c.resources ? { resources: () => ref.current.resources?.() ?? [] } : {}),
    ...(c.readResource ? { readResource: (uri: string) => ref.current.readResource?.(uri) ?? Promise.resolve(null) } : {}),
    ...(c.getImage ? { getImage: () => ref.current.getImage?.() ?? Promise.resolve(null) } : {}),
    ...(c.replaceSelection ? { replaceSelection: (t: string) => ref.current.replaceSelection?.(t) ?? false } : {}),
    ...(c.focusSelection ? { focusSelection: () => ref.current.focusSelection?.() ?? null } : {}),
    ...(c.insertText ? { insertText: (t: string) => ref.current.insertText?.(t) ?? false } : {}),
    ...(c.reveal ? { reveal: (q: string) => ref.current.reveal?.(q) ?? false } : {}),
    ...(c.replaceQuote ? { replaceQuote: (q: string, r: string) => ref.current.replaceQuote?.(q, r) ?? false } : {}),
    ...(c.addComment ? { addComment: (q: string, t: string) => ref.current.addComment?.(q, t) ?? false } : {}),
    ...(c.track ? { track: <T,>(fn: () => T) => (ref.current.track ? ref.current.track(fn) : fn()) } : {}),
    ...(c.beginStep ? { beginStep: () => ref.current.beginStep?.() } : {}),
    ...(c.beginRun ? { beginRun: () => ref.current.beginRun?.() } : {}),
    ...(c.endRun ? { endRun: () => ref.current.endRun?.() } : {}),
    // (Kea 0.133: an editor's own context line and its lean tool set, e.g. a pipeline's, reach the AI too.)
    ...(c.context ? { context: () => ref.current.context?.() ?? '' } : {}),
    ...(c.lean ? { lean: true } : {}),
    // (Kea 0.167.1, audit: the builder's guide, memory tail and usage names were dropped here, so none reached the AI.)
    ...(c.guide !== undefined
      ? {
          get guide() {
            return ref.current.guide;
          }
        }
      : {}),
    ...(c.feature ? { get feature() { return ref.current.feature; } } : {}),
    ...(c.conv ? { conv: () => ref.current.conv?.() ?? '' } : {}),
    ...(c.memory ? { memory: () => ref.current.memory?.() ?? '' } : {})
  };
}

/** Two tabs side by side. The active tab (keyboard focus) is one of them. */
export interface Split {
  left: string;
  right: string;
  /** Share of the width the left side gets (0.15–0.85). */
  ratio: number;
}

interface TabState {
  tabs: Tab[];
  activeId: string;
  split: Split | null;
  /** Show `id` beside the active tab (or the next tab if `id` is the active one). */
  openSplit(id?: string): void;
  closeSplit(): void;
  setSplitRatio(r: number): void;
  addTab(t: Omit<Tab, 'id' | 'dirty' | 'version' | 'remote'> & { remote?: Tab['remote'] }): string;
  closeTab(id: string): void;
  setActive(id: string): void;
  /** A background tab shown in the tab bar (and made the active tab unless `focus` is false). */
  reveal(id: string, focus?: boolean): void;
  updateTab(id: string, patch: Partial<Tab>): void;
  moveTab(from: number, to: number): void;
}

const HOME: Tab = { id: 'home', kind: 'chat', name: 'New chat', path: null, data: null, dirty: false, version: 0 };

export const useTabs = create<TabState>((set, get) => ({
  tabs: [HOME],
  activeId: 'home',
  split: null,
  openSplit(id) {
    const { tabs, activeId, split } = get();
    const cur = activeId;
    let other = id && id !== cur ? id : undefined;
    if (!other) {
      // Pick a neighbour: the next tab, else the previous one, else Home.
      const i = tabs.findIndex((t) => t.id === cur);
      other = (tabs[i + 1] || tabs[i - 1] || HOME).id;
    }
    if (other === cur) return;
    // Keep the same left-to-right order as the tab bar.
    const idx = (x: string) => tabs.findIndex((t) => t.id === x);
    const [left, right] = idx(other) < idx(cur) ? [other, cur] : [cur, other];
    set({ split: { left, right, ratio: split?.ratio ?? 0.5 }, activeId: other });
  },
  closeSplit() {
    set({ split: null });
  },
  setSplitRatio(r) {
    const s = get().split;
    if (s) set({ split: { ...s, ratio: Math.min(0.85, Math.max(0.15, r)) } });
  },
  addTab(t) {
    const id = uid();
    // (A background tab loads without taking the screen: the active tab stays as it was.)
    set((s) => ({ tabs: [...s.tabs, { ...t, id, dirty: false, version: 0 }], activeId: t.background ? s.activeId : id }));
    return id;
  },
  closeTab(id) {
    if (id === 'home') return;
    const { tabs, activeId } = get();
    const idx = tabs.findIndex((t) => t.id === id);
    const next = tabs.filter((t) => t.id !== id);
    let nextActive = activeId;
    if (activeId === id) {
      // (Back to what was open beside it in the list on the left, else to a new chat.)
      const showing = (t?: Tab) => (t && !t.background ? t : undefined);
      nextActive = (showing(next[idx]) || showing(next[idx - 1]) || HOME).id;
    }
    editorRegistry.delete(id);
    let split = get().split;
    if (split && (split.left === id || split.right === id)) {
      // Closing one side of a split leaves the other side on its own.
      nextActive = split.left === id ? split.right : split.left;
      split = null;
    }
    set({ tabs: next, activeId: nextActive, split });
  },
  reveal(id, focus = true) {
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, background: undefined } : t)) }));
    if (focus) get().setActive(id);
  },
  setActive(id) {
    // (Choosing a background tab shows it.)
    if (get().tabs.find((t) => t.id === id)?.background) set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, background: undefined } : t)) }));
    const { split, activeId } = get();
    if (split && id !== split.left && id !== split.right) {
      // Picking another tab while split replaces the side that has focus.
      const side = activeId === split.left ? 'left' : 'right';
      return set({ activeId: id, split: { ...split, [side]: id } });
    }
    set({ activeId: id });
  },
  updateTab(id, patch) {
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)) }));
  },
  moveTab(from, to) {
    set((s) => {
      if (from === 0 || to === 0) return s;
      const tabs = [...s.tabs];
      const [t] = tabs.splice(from, 1);
      tabs.splice(to, 0, t);
      return { tabs };
    });
  }
}));

export const editorRegistry = new Map<string, EditorHandle>();
(window as any).__kea = { useTabs: () => useTabs, editorRegistry };

/** Counts edits per tab, so a save only marks a tab clean if nothing changed while it was saving. */
export const editSeq = new Map<string, number>();

export function setDirty(id: string, dirty: boolean) {
  if (dirty) editSeq.set(id, (editSeq.get(id) || 0) + 1);
  const t = useTabs.getState().tabs.find((x) => x.id === id);
  if (t && t.dirty !== dirty) useTabs.getState().updateTab(id, { dirty });
}

// ---------- Dialogs & toasts ----------
export interface DialogButton {
  id: string;
  label: string;
  primary?: boolean;
  danger?: boolean;
}
export interface DialogRequest {
  id: string;
  title: string;
  message?: string;
  buttons?: DialogButton[];
  input?: { label?: string; value: string; placeholder?: string };
  resolve(result: { button: string; value?: string }): void;
}
export interface Toast {
  id: string;
  message: string;
  kind: 'info' | 'error' | 'success';
}

interface UiState {
  dialogs: DialogRequest[];
  toasts: Toast[];
  pushDialog(d: DialogRequest): void;
  popDialog(id: string): void;
  toast(message: string, kind?: Toast['kind']): void;
}

export const useUi = create<UiState>((set) => ({
  dialogs: [],
  toasts: [],
  pushDialog: (d) => set((s) => ({ dialogs: [...s.dialogs, d] })),
  popDialog: (id) => set((s) => ({ dialogs: s.dialogs.filter((d) => d.id !== id) })),
  toast: (message, kind = 'info') => {
    const id = uid();
    set((s) => ({ toasts: [...s.toasts, { id, message, kind }] }));
    setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), kind === 'error' ? 6000 : 3200);
  }
}));

export function ask(title: string, message: string, buttons: DialogButton[]): Promise<string> {
  return new Promise((res) => {
    useUi.getState().pushDialog({ id: uid(), title, message, buttons, resolve: (r) => res(r.button) });
  });
}

export function prompt(title: string, label: string, value = '', placeholder = ''): Promise<string | null> {
  return new Promise((res) => {
    useUi.getState().pushDialog({
      id: uid(),
      title,
      input: { label, value, placeholder },
      buttons: [
        { id: 'cancel', label: 'Cancel' },
        { id: 'ok', label: 'OK', primary: true }
      ],
      resolve: (r) => res(r.button === 'ok' ? (r.value ?? '') : null)
    });
  });
}

export const toast = (m: string, k?: Toast['kind']) => useUi.getState().toast(m, k);

/** "Delete X?": true when the person picks the action (shown as the dangerous one), false on Cancel. */
export const confirmDanger = async (title: string, message: string, action: string) =>
  (await ask(title, message, [
    { id: 'cancel', label: 'Cancel' },
    { id: 'go', label: action, danger: true }
  ])) === 'go';
