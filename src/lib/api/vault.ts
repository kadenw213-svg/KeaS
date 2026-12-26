// window.api.vault: the vault (electron/core/vault, docs/contracts/stage6.md). A project's brief, notes and attached
// context, what Kea knows about the person, and site and app memory. `vault.<op>()` below are the typed calls.

/** '' (Home), a workspace's name, or the full path of a folder with a .kea-project.json. */
export type ProjectId = string;
export interface VaultProject {
  id: ProjectId;
  name: string;
  dir: string;
  builtin?: string;
}
export type NoteKind = 'note' | 'session' | 'pipeline' | 'card' | 'file' | 'playbook';
export interface NoteSource {
  title: string;
  url?: string;
  path?: string;
  date?: string;
  note?: string;
}
export interface NoteMeta {
  id: string;
  title: string;
  kind: NoteKind;
  by: 'kea' | 'you';
  updated: string;
  /** How many sources it names. */
  sources: number;
  /** "2027-01-20 why": it may be out of date. */
  stale?: string;
  /** kind "file": the file it is about. */
  about?: string;
  /** As shown: "notes/january-plan.md". */
  path: string;
}
export interface Note extends NoteMeta {
  body: string;
  created: string;
  sourceList: NoteSource[];
  links: { id: string; title: string; missing?: boolean }[];
  backlinks: { id: string; title: string }[];
}
export type AttachedKind = 'file' | 'folder' | 'cloud' | 'url' | 'email' | 'class-item' | 'chat' | 'note' | 'pipeline' | (string & {});
export interface AttachedItem {
  id: string;
  kind: AttachedKind;
  title: string;
  ref: Record<string, string | number | boolean>;
  where: string;
  linked: boolean;
  addedAt: string;
  changedAt: string;
  checkedAt: string;
  stamp?: string;
  /** Kea keeps its text (attached:read). */
  text?: boolean;
  gone?: boolean;
  /** A file or folder on this PC: its full path. */
  path?: string;
}
export interface Filing {
  id: string;
  at: string;
  project: ProjectId;
  note: string;
  title: string;
  path: string;
  created: boolean;
  chat?: string;
  text: string;
  /** "Saved to notes/january-plan.md" */
  line: string;
  same?: boolean;
  undone?: boolean;
}
export interface AboutMe {
  text: string;
  path: string;
  lines: { id: string; subject: string; text: string; at?: string }[];
}
export interface MemoryMeta {
  kind: 'site' | 'app';
  key: string;
  title: string;
  updated: string;
  urls: number;
  projects: string[];
}
export interface Memory {
  kind: 'site' | 'app';
  key: string;
  title: string;
  body: string;
  urls: { title: string; url: string }[];
  connect?: string;
  path?: string;
  projects: string[];
  updated: string;
  file: string;
}
export interface VaultHit {
  project: ProjectId;
  kind: 'note' | 'brief' | 'attached' | 'site' | 'app' | 'me';
  id: string;
  title: string;
  snippet: string;
  score: number;
  linkedFrom?: string;
}
export interface VaultContext {
  project: VaultProject;
  brief: { text: string; updated: string };
  attached: AttachedItem[];
  notes: NoteMeta[];
  noteCount: number;
  sites: MemoryMeta[];
  /** false: automatic notes were switched off for this folder in an older Kea. */
  capture: boolean;
}
export type VaultEvent = { type: 'changed'; project: ProjectId; what: 'brief' | 'notes' | 'attached' | 'me' | 'memory'; id?: string } | { type: 'filed'; chat: string; filing: Filing };

/** This module’s part of window.api. */
export interface VaultPart {
  vault?(op: string, args?: Record<string, any>): Promise<{ ok: true; value: any } | { ok: false; error: string }>;
  onVault?(cb: (ev: VaultEvent) => void): () => void;
  /** Link cards (electron/core/vault/linkCards.cjs); the typed calls are `links` in core/chat/links.ts. */
  links?(op: string, args?: Record<string, any>): Promise<{ ok: true; value: any } | { ok: false; error: string }>;
}

type P = { project?: ProjectId; chat?: string };
async function call<T>(op: string, args?: Record<string, any>): Promise<T> {
  const r = await window.api.vault!(op, args);
  if (!r.ok) throw new Error(r.error);
  return r.value as T;
}

/** The vault, typed. Every call throws the main process's words when it fails. */
export const vault = {
  projects: () => call<(VaultProject & { notes: number; attached: number })[]>('projects'),
  context: (a: P = {}) => call<VaultContext>('context', a),
  prompt: (a: P = {}) => call<{ text: string }>('prompt', a),
  briefRead: (a: P = {}) => call<{ text: string; updated: string }>('brief:read', a),
  briefWrite: (a: P & { text: string }) => call<{ text: string; updated: string }>('brief:write', a),
  notes: (a: P & { kind?: NoteKind } = {}) => call<NoteMeta[]>('notes:list', a),
  note: (a: P & { note: string }) => call<Note>('notes:read', a),
  writeNote: (a: P & { note?: string; title?: string; body: string; sources?: NoteSource[]; kind?: NoteKind; by?: 'kea' | 'you'; stale?: string; about?: string }) => call<NoteMeta>('notes:write', a),
  appendNote: (a: P & { note: string; text: string; source?: NoteSource | string }) => call<NoteMeta>('notes:append', a),
  renameNote: (a: P & { note: string; title: string }) => call<NoteMeta>('notes:rename', a),
  removeNote: (a: P & { note: string }) => call<boolean>('notes:remove', a),
  search: (a: P & { query: string; whole?: boolean; limit?: number }) => call<VaultHit[]>('search', a),
  attach: (a: P & { kind: AttachedKind; ref: Record<string, string | number | boolean>; title?: string; where?: string; linked?: boolean; text?: string; stamp?: string }) => call<AttachedItem>('attach', a),
  detach: (a: P & { id: string }) => call<boolean>('detach', a),
  attached: (a: P = {}) => call<AttachedItem[]>('attached', a),
  readAttached: (a: P & { id: string }) => call<{ item: AttachedItem; text: string }>('attached:read', a),
  refresh: (a: P & { id?: string; force?: boolean } = {}) => call<{ checked: number; changed: string[] }>('refresh', a),
  file: (a: P & { text: string; note?: string; title?: string; source?: NoteSource | string }) => call<Filing>('file', a),
  filings: (a: { chat?: string } = {}) => call<Filing[]>('filings', a),
  undo: (id: string) => call<Filing>('undo', { id }),
  me: () => call<AboutMe>('me:read'),
  writeMe: (text: string) => call<AboutMe>('me:write', { text }),
  setMe: (a: { id?: string; subject?: string; text: string }) => call<AboutMe>('me:set', a),
  memories: (a: { kind: 'site' | 'app'; project?: ProjectId }) => call<MemoryMeta[]>('memory:list', a),
  memory: (a: { kind: 'site' | 'app'; key: string }) => call<Memory>('memory:read', a),
  writeMemory: (a: { kind: 'site' | 'app'; key: string; body?: string; urls?: { title: string; url: string }[]; connect?: string; path?: string; title?: string; project?: ProjectId }) => call<Memory>('memory:write', a),
  removeMemory: (a: { kind: 'site' | 'app'; key: string }) => call<boolean>('memory:remove', a),
  chatProject: (chat: string, project: ProjectId) => call<boolean>('chat:project', { chat, project }),
  /** One-line notes of the project a folder is in (electron/core/vault/lines.cjs): what the project builder and pipelines keep. */
  linesAdd: (a: (P | { dir: string }) & { notes: { text: string; category?: string; until?: string; replaces?: string; pin?: boolean }[]; src?: string }) => call<string[]>('lines:add', a),
  linesRead: (a: (P | { dir: string }) & { query?: string; cap?: number }) => call<{ lines: string[]; total: number }>('lines:read', a),
  linesForget: (a: (P | { dir: string }) & { id: string }) => call<string>('lines:forget', a),
  fold: (a: { dirs?: string[]; local?: { me?: string; docs?: Record<string, string> } } = {}) => call<{ projects: number; notes: number; lines: number; skipped: number }>('fold', a),
  on: (cb: (ev: VaultEvent) => void) => window.api.onVault?.(cb) ?? (() => {})
};
