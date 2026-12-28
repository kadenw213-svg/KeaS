import { create } from 'zustand';
import { useTabs } from '../../store';
import { fileKey, onFileKeyChange } from '../../lib/fileKey';
import type { SentLink } from './links';

/** One line in a chat: what you said, the AI's answer, its reasoning, a step it took, or a quiet line from Kea. */
export interface ChatItem {
  id: string;
  kind: 'user' | 'assistant' | 'thinking' | 'tool' | 'error' | 'draft' | 'ask' | 'start' | 'filed' | 'added' | 'job' | 'note';
  /** (kind 'note') One quiet line from Kea about this request: "On Codex, because Claude Code isn’t signed in on this PC." `text` is the line. */
  /** (kind 'start') A run the AI proposed: it starts only when the person clicks Start. A pack draws it (slot "chat.start"). */
  start?: any;
  /** (kind 'filed') Something Kea saved in the project's notes (the vault's filing): "Saved to notes/january-plan.md · Undo". */
  filing?: { id: string; line: string; project: string; note: string; undone?: boolean };
  /** (kind 'added') Things the person added to the project's context with the bar: "Added January price sheet.xlsx to this project". */
  added?: { project: string; ids: string[]; undone?: boolean };
  /** (kind 'job') A background job this chat started, as it stands (docs/contracts/stage10.md). `text` is its title. */
  job?: import('./jobLines').JobLine;
  /** A question the AI asked in the chat (ask_person, lib/askPerson.ts), and the person's answer. */
  ask?: import('../../lib/askPerson').AskSpec;
  /** A prompt a button sent: it goes to Claude but the chat doesn't show it. */
  hidden?: boolean;
  /** A message Claude drafted (draft_message): shown for the person to approve before anything is sent. */
  draft?: { subject: string; body: string; recipients: { name: string; email: string }[]; state?: 'sent' | 'opened' | 'cancelled'; note?: string };
  text: string;
  /** Tool steps: the tool's name, and what it reported (or why it failed). */
  name?: string;
  result?: string;
  ok?: boolean;
  /** A picture sent with the message (what Claude was shown). */
  image?: string;
  /** Files the student attached to the message. */
  files?: { name: string; thumb?: string }[];
  /** The link and file cards sent with the message (core/chat/links.ts). */
  links?: SentLink[];
  /** The passage the student highlighted and sent with the message (Ask Claude). */
  focus?: string;
  /** Which model the funnel chose for this message, and why. */
  route?: { tier: 'quick' | 'standard' | 'deep'; model: string; why: string };
  /** Research (Kea 0.120): this request's conversation id and feature, for its thumbs up or down. */
  conv?: string;
  feature?: string;
}

/** A highlighted passage (or range of cells) sent to the chat with Ask Claude, shown as a chip until it's sent. */
export interface Focus {
  text: string;
  /** Where it is: "cells B2:D9" in a spreadsheet; nothing for document text. */
  where?: string;
}

/** A tab's conversation: the messages as Claude's API holds them, and what the panel shows. */
export interface Chat {
  messages: any[];
  items: ChatItem[];
  busy: boolean;
  reqId?: string;
  usage: { input: number; output: number; cached: number };
  /**
   * The engine's session this conversation continues (Claude Code's, Codex's…, or the conversation Kea keeps for an
   * API key or the Kea account), and the engine it belongs to (missing: Claude Code, from before Stage 3).
   */
  planSession?: string;
  sessionEngine?: string;
  /** (Own plan) the run's result is in: it ended by itself. */
  finished?: boolean;
  /** What `reqId` names: a run on an engine ('plan': the adapter stops it) or one model call ('api'). */
  via?: 'plan' | 'api';
  /** The assignment Claude was last given in this conversation (assignmentContext.ts assignmentSig). */
  assignmentSent?: string;
  /** On an API key: the model the last message went to (the funnel can pick another for the next one). */
  lastModel?: string;
  /** The editor memory's signature (a pipeline's, hooks.memory) last given in this conversation. */
  editorMemSent?: string;
  /** The fingerprint of what the project's vault gave this conversation (its brief, attached titles and note titles: vault.prompt). */
  vaultSent?: string;
  /** The day (YYYY-MM-DD) today's date was last given to the AI in this conversation. */
  dateSent?: string;
  /** The page in front of the person in Kea that this conversation was last told about (its tab and address: frontPage.cjs). */
  pageSent?: string;
  /**
   * Kea 0.152, each document's conversation kept (lib/docChats.ts): when the plan session's last message finished and
   * how many tokens it held (decides continuing it or starting from the recap: docChatCore.ts), whether it must branch
   * off first (a copy made with Save as), and whether it was brought back from the saved copy (its API messages
   * aren't kept, so an API-key or Kea AI conversation goes on from the recap).
   */
  planAt?: number;
  planTokens?: number;
  forkNext?: boolean;
  restored?: boolean;
  /** The chat this conversation is kept as (core/chat/keep.ts), once it has been kept. */
  chatId?: string;
  /** The project it is in: '' Home, a workspace's name, or a project folder's path. Missing: where its file is, else the picked workspace. */
  project?: string;
  /** The person's own name for it. */
  title?: string;
}

interface AssistantStore {
  /** Which tabs have the panel open: it belongs to the file it was opened on and comes back with it. */
  openTabs: Record<string, boolean>;
  /** What's typed in each tab's message box but not sent yet. */
  drafts: Record<string, string>;
  /** The passage each tab sent with Ask Claude, waiting to go with the next message. */
  focus: Record<string, Focus | undefined>;
  chats: Record<string, Chat>;
  /** What Claude is doing in each tab right now ("Adding a text box"), for the overlay on the file. */
  activity: Record<string, string | undefined>;
  key: { hasKey: boolean; hint: string } | null;
  /** Whether the window has room for a file and its chat side by side. */
  width: 'wide' | 'narrow';
  set(p: Partial<AssistantStore>): void;
}

const DRAFT_KEY = 'kea.assistant.drafts';
const loadDrafts = (): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem(DRAFT_KEY) || '{}') || {};
  } catch {
    return {};
  }
};
export const useAssistant = create<AssistantStore>((set) => ({
  openTabs: {},
  drafts: {},
  focus: {},
  chats: {},
  activity: {},
  key: null,
  width: window.innerWidth >= 1100 ? 'wide' : 'narrow',
  set: (p) => set(p)
}));

export const emptyChat = (): Chat => ({ messages: [], items: [], busy: false, usage: { input: 0, output: 0, cached: 0 } });
export const chatOf = (tabId: string) => useAssistant.getState().chats[tabId] || emptyChat();
export function patchChat(tabId: string, p: Partial<Chat> | ((c: Chat) => Partial<Chat>)) {
  const s = useAssistant.getState();
  const cur = s.chats[tabId] || emptyChat();
  s.set({ chats: { ...s.chats, [tabId]: { ...cur, ...(typeof p === 'function' ? p(cur) : p) } } });
}

/**
 * Move a whole conversation to another tab (Home's Ask Claude handing off to the file it made, Kea 0.103): what the
 * panel shows, what Claude was told, and the Claude Code session, so the chat goes on in that file's sidebar as if it
 * had started there. The tab it leaves has no chat afterwards.
 */
export function moveChat(from: string, to: string) {
  const s = useAssistant.getState();
  const c = s.chats[from];
  if (!c || from === to) return;
  const chats = { ...s.chats, [to]: { ...c, busy: false, reqId: undefined } };
  delete chats[from];
  const drafts = { ...s.drafts };
  if (drafts[from] && !drafts[to]) drafts[to] = drafts[from];
  delete drafts[from];
  s.set({ chats, drafts });
}

export const setActivity =(tabId: string, text: string | undefined) => {
  const s = useAssistant.getState();
  if (s.activity[tabId] !== text) s.set({ activity: { ...s.activity, [tabId]: text } });
};

/** Steps Claude takes to look and plan, not edits: never listed in the chat. */
export const INTERNAL_STEPS = new Set(['design_guide', 'describe_slide', 'describe_pages', 'look', 'read_document', 'check_design', 'read_range', 'measure_picture', 'go_to_slide', 'go_to_page', 'show_in_document', 'measure_loudness', 'kea_list_tabs', 'describe_sheet', 'find_assignment', 'class_search', 'class_read', 'list_project_files', 'read_project_file', 'open_card', 'save_card', 'ask_person']);

const VERBS: Record<string, string> = { add: 'Adding', set: 'Setting', update: 'Updating', delete: 'Removing', remove: 'Removing', arrange: 'Arranging', replace: 'Rewriting', mark: 'Marking', insert: 'Inserting', format: 'Formatting', place: 'Placing', move: 'Moving', apply: 'Applying', fill: 'Filling', redact: 'Redacting', rotate: 'Rotating', duplicate: 'Duplicating', edit: 'Editing', split: 'Cutting', trim: 'Trimming', select: 'Selecting', crop: 'Cropping', resize: 'Resizing', export: 'Exporting', page: 'Setting up' };
const DOING: Record<string, string> = {
  ask_person: 'Waiting for your answer',
  class_search: 'Searching your classes',
  class_read: 'Reading your class material',
  class_lookup: 'Reading your class site',
  class_lookup_wait: 'Reading your class site',
  class_open: 'Opening it',
  design_guide: 'Planning the design',
  look: 'Checking how it looks',
  read_document: 'Reading the file',
  describe_slide: 'Reading the slide',
  describe_pages: 'Reading the pages',
  check_design: 'Checking the design',
  add_image: 'Placing artwork',
  place_image: 'Placing artwork',
  insert_image: 'Placing artwork',
  add_comment: 'Leaving a comment',
  apply_edits: 'Making the edits',
  remember: 'Remembering that',
  open_card: 'Reading the file',
  save_card: 'Noting where things are',
  forget: 'Forgetting that'
};
/** "add_text_box" → "Adding text box" (what the overlay says while a step runs). */
export function doing(name = '') {
  if (DOING[name]) return DOING[name];
  const [verb, ...rest] = name.split('_');
  return VERBS[verb] ? `${VERBS[verb]} ${rest.join(' ')}`.trim() : name.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

/** Tabs that aren't a file (a chat, a place, a pack's screen): no document's chat belongs to them. */
export const NOT_A_FILE = new Set(['chat', 'files', 'calendar', 'alerts', 'notes', 'about-me', 'scholar', 'work', 'studio']);
const canHold = (tabId: string) => {
  const t = useTabs.getState().tabs.find((x) => x.id === tabId);
  return !!t && !NOT_A_FILE.has(t.kind);
};

/**
 * Is the chat showing beside the file in front. It is there by default (the chat is the home; a file opens beside
 * it), unless the person closed it on that file, or the window is too narrow for both: then the file has the window
 * and the chat is one click away (docs/contracts/stage5.md, the layout).
 */
export const ROOM_FOR_BOTH = 1100;
const roomy = () => typeof window === 'undefined' || !(window.innerWidth < ROOM_FOR_BOTH);
export const isAssistantOpen = (s: { openTabs: Record<string, boolean> }, activeId: string) => canHold(activeId) && (s.openTabs[activeId] ?? roomy());
export function useAssistantOpen() {
  const activeId = useTabs((s) => s.activeId);
  useTabs((s) => s.tabs.find((t) => t.id === s.activeId)?.kind);
  useAssistant((s) => s.width);
  return useAssistant((s) => isAssistantOpen(s, activeId));
}
if (typeof window !== 'undefined')
  window.addEventListener?.('resize', () => {
    const w = roomy() ? 'wide' : 'narrow';
    if (useAssistant.getState().width !== w) useAssistant.getState().set({ width: w });
  });

/**
 * Show or hide the chat beside a file (the one in front unless named). The choice stays with that file while it is
 * open.
 */
export function setAssistantOpen(open: boolean, tabId = useTabs.getState().activeId) {
  const s = useAssistant.getState();
  if (s.openTabs[tabId] === open) return;
  s.set({ openTabs: { ...s.openTabs, [tabId]: open } });
}
export const toggleAssistant = () => {
  const id = useTabs.getState().activeId;
  if (canHold(id)) setAssistantOpen(!isAssistantOpen(useAssistant.getState(), id), id);
};

export const focusOf = (tabId: string) => useAssistant.getState().focus[tabId] || null;
export function setFocus(tabId: string, focus: Focus | null) {
  const s = useAssistant.getState();
  s.set({ focus: { ...s.focus, [tabId]: focus || undefined } });
}

/**
 * Ask Claude about a highlighted passage (the selection menu's AI button, or Ctrl+Shift+A): the panel opens on that
 * file with the passage attached as a chip, and the cursor in the message box.
 */
export function askAboutSelection(tabId: string, focus: Focus) {
  if (!focus.text.trim()) return;
  setFocus(tabId, focus);
  setAssistantOpen(true, tabId);
  setTimeout(() => (document.querySelector(`.chat[data-chat="${tabId}"] textarea`) as HTMLTextAreaElement | null)?.focus(), 80);
}

// Drafts are kept by file (its path once saved), so a half-written message is still there when the file is reopened.
let draftFiles: Record<string, string> = loadDrafts();
const saveDrafts = () => {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(Object.fromEntries(Object.entries(draftFiles).filter(([f, t]) => !f.startsWith('tab:') && t))));
  } catch {}
};
export const draftOf = (tabId: string) => useAssistant.getState().drafts[tabId] ?? draftFiles[fileKey(tabId)] ?? '';
let saveTimer: ReturnType<typeof setTimeout> | undefined;
export function setDraft(tabId: string, text: string) {
  const s = useAssistant.getState();
  s.set({ drafts: { ...s.drafts, [tabId]: text } });
  const k = fileKey(tabId);
  if (text) draftFiles[k] = text;
  else delete draftFiles[k];
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveDrafts, 400);
}
onFileKeyChange((from, to) => {
  if (draftFiles[from] && !draftFiles[to]) {
    draftFiles = { ...draftFiles, [to]: draftFiles[from] };
    if (from.startsWith('tab:')) delete draftFiles[from];
    saveDrafts();
  }
});
// A closed tab's panel, draft and chat go with it (the draft stays saved by the file's path).
useTabs.subscribe((s, prev) => {
  if (s.tabs === prev.tabs) return;
  const gone = prev.tabs.filter((t) => !s.tabs.some((x) => x.id === t.id)).map((t) => t.id);
  if (!gone.length) return;
  const a = useAssistant.getState();
  const openTabs = { ...a.openTabs };
  const drafts = { ...a.drafts };
  for (const id of gone) {
    delete openTabs[id];
    delete drafts[id];
  }
  a.set({ openTabs, drafts });
});
