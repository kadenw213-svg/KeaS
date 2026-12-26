// The bar (Ctrl+K; docs/contracts/stage5.md and stage6.md): one box that finds, goes and adds.
//   Finding ("Search or go to"): chats, places, open files, recent files, notes in every project, words inside files,
//   commands and settings; the last row asks Kea about what was typed. A sentence ("take me to my exam due
//   tonight", "bring up the budget spreadsheet") is answered first, by the list of everything Kea can open
//   (core/goto/go.ts): Enter goes to the exact place, with no AI unless more than one thing fits.
//   Adding (the + in a chat's message box): attach things to the chat's project, so every chat in it can use them
//   (`vault.attach`): files and folders on this PC, files open in Kea (cloud files too), a page by its address, an
//   email or any text pasted in, class items and other dated items the packs know, another chat, a note from
//   another project. A picture or PDF for just this message is offered first.
import { useEffect, useMemo, useRef, useState } from 'react';
import { AppWindow, Bell, CalendarDays, FileCode2, FileDown, FileSearch, FileText, Folder, FolderOpen, Folders, Globe, History, Image, LayoutTemplate, Loader2, Mail, MessageSquare, Mic, NotebookText, Presentation, Printer, RefreshCw, Save, Search, Settings, Sheet, Sparkles, SquarePen, UserRound, Workflow, X, GraduationCap } from 'lucide-react';
import { useTabs, editorRegistry, toast } from '../../store';
import { api, type RecentEntry } from '../../lib/api';
import { chats as chatsApi } from '../../lib/api/chats';
import { vault, type AttachedItem, type AttachedKind, type VaultHit } from '../../lib/api/vault';
import { links } from '../chat/links';
import { cardFor, isDoc } from './listed';
import type { DatedItem } from '../../lib/api/dates';
import { requestCloseTab } from '../../lib/closing';
import { newFile, openWithDialog, openPaths } from '../../lib/open';
import { menuGroups, remoteKey } from '../../lib/cloudProviders';
import { refreshCloudStatus, useCloudStatus } from '../../lib/cloudFiles';
import { newCloudFile } from '../../components/home/NewCloudFile';
import { DriveLogo } from '../../components/home/DriveLogo';
import { timeAgo, uid } from '../../lib/util';
import { activeSpaceName } from '../../lib/spaces';
import { ask } from '../../lib/assistant';
import { FileIcon } from '../../components/FileIcon';
import { openHistory } from '../../components/settings/VersionHistory';
import { openUpdates } from '../../components/Updates';
import { toggleVoice } from '../voice';
import { TEMPLATES } from '../../editors/doc/templates';
import { openTemplate } from '../../components/home/Templates';
import { openSettings, SECTIONS, setting, useSettings } from '../settings';
import { packEditorOn, packFinds, packPlaces, packScreenOn } from '../packs/registry';
import { NOT_A_FILE, patchChat } from '../chat/store';
import { newChatTab, openChat, projectName, projectOf, useChatList, whenReady } from '../chat/keep';
import { pickMessageFiles } from '../chat/Chat';
import { goPlace, goPlaceOn, openNotes } from '../shell/nav';
import { findPlace, openTarget } from '../goto/go';
import type { GoAnswer, GoCandidate } from '../../lib/api/goto';
import { closeBar, useBar } from './bar';
import './vault.css';

export interface Item {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon: React.ReactNode;
  run(): void | Promise<void>;
}
export const match = (text: string, q: string) => q.split(/\s+/).every((w) => text.toLowerCase().includes(w));
const isUrl = (t: string) => /^(https?:\/\/|www\.)\S+\.\S+$/i.test(t.trim());
const said = (e: any) => toast(String(e?.message || e).replace(/^Error: /, ''), 'error');

interface Found {
  /** (adding) The project's listed documents: a click puts one on this message as a card. */
  listed?: AttachedItem[];
  recent: RecentEntry[];
  hits: { path: string; name: string; snippet: string }[] | null;
  notes: VaultHit[];
  dates: DatedItem[];
}

/** Everything the bar finds for what was typed, while finding. `close` runs before each item's action. */
function findItems(q: string, f: Found, close: () => void, max = 60): Item[] {
  const tabs = useTabs.getState().tabs;
  const activeId = useTabs.getState().activeId;
  const active = tabs.find((t) => t.id === activeId);
  const handle = active && !NOT_A_FILE.has(active.kind) ? editorRegistry.get(activeId) : undefined;
  const act = (fn: () => void) => () => (close(), fn());
  const chats = useChatList.getState().list;
  const places = packPlaces();
  const list: Item[] = [
    { id: 'new-chat', group: 'Go to', label: 'New chat', hint: 'Ctrl+1', icon: <SquarePen size={16} />, run: act(() => goPlace('home')) },
    { id: 'files', group: 'Go to', label: 'Files', hint: 'Ctrl+5', icon: <Folders size={16} />, run: act(() => goPlace('files')) },
    { id: 'calendar', group: 'Go to', label: 'Calendar', hint: 'Ctrl+2', icon: <CalendarDays size={16} />, run: act(() => goPlace('calendar')) },
    { id: 'alerts', group: 'Go to', label: 'Alerts', icon: <Bell size={16} />, run: act(() => goPlace('alerts')) },
    { id: 'notes', group: 'Go to', label: 'Notes in this workspace', icon: <NotebookText size={16} />, run: act(() => openNotes()) },
    { id: 'about-me', group: 'Go to', label: 'What Kea knows about you', icon: <UserRound size={16} />, run: act(() => goPlace('about-me')) },
    ...(packScreenOn('studio') ? [{ id: 'pipelines', group: 'Go to', label: 'Pipelines', hint: 'Ctrl+6', icon: <Workflow size={16} />, run: act(() => goPlace('studio')) }] : []),
    ...places.filter((p) => p.in === 'workspace').map((p) => ({ id: `place-${p.id}`, group: 'Go to', label: `${p.pack === 'school' ? 'School' : p.pack === 'work' ? 'Work' : p.pack}: ${p.label}`, hint: p.key ? `Ctrl+${p.key}` : undefined, icon: p.pack === 'school' ? <GraduationCap size={16} /> : <AppWindow size={16} />, run: act(() => void goPlaceOn(p.id)) })),
    ...chats.slice(0, q.trim() ? 400 : 8).map((c) => ({ id: `chat-${c.id}`, group: 'Chats', label: c.title, hint: `${projectName(c.project)} · ${timeAgo(c.updatedAt)}`, icon: <MessageSquare size={16} />, run: act(() => void openChat(c.id)) })),
    ...tabs.filter((t) => !NOT_A_FILE.has(t.kind)).map((t) => ({ id: 'tab-' + t.id, group: 'Open files', label: t.name, icon: <FileIcon name={t.name} size={16} />, run: act(() => useTabs.getState().setActive(t.id)) })),
    ...(handle
      ? [
          { id: 'save', group: 'This file', label: 'Save', hint: 'Ctrl+S', icon: <Save size={16} />, run: act(() => void handle.save(false)) },
          { id: 'save-as', group: 'This file', label: 'Save as…', hint: 'Ctrl+Shift+S', icon: <Save size={16} />, run: act(() => void handle.save(true)) },
          ...(handle.print ? [{ id: 'print', group: 'This file', label: 'Print…', hint: 'Ctrl+P', icon: <Printer size={16} />, run: act(() => handle.print!()) }] : []),
          ...(handle.exportPdf ? [{ id: 'export-pdf', group: 'This file', label: 'Export as PDF…', icon: <FileDown size={16} />, run: act(() => handle.exportPdf!()) }] : []),
          { id: 'history', group: 'This file', label: 'Version history', hint: 'Ctrl+Shift+H', icon: <History size={16} />, run: act(() => openHistory()) },
          { id: 'close-tab', group: 'This file', label: 'Close', hint: 'Ctrl+W', icon: <X size={16} />, run: act(() => void requestCloseTab(activeId)) }
        ]
      : []),
    { id: 'new-doc', group: 'New', label: 'New document', hint: 'Ctrl+N', icon: <FileText size={16} />, run: act(() => void newFile('doc')) },
    { id: 'new-sheet', group: 'New', label: 'New spreadsheet', icon: <Sheet size={16} />, run: act(() => void newFile('sheet')) },
    { id: 'new-slides', group: 'New', label: 'New presentation', icon: <Presentation size={16} />, run: act(() => void newFile('slides')) },
    { id: 'new-text', group: 'New', label: 'New text file', icon: <FileCode2 size={16} />, run: act(() => void newFile('code')) },
    // (A file made in a connected drive, so everyone it is shared with sees it: Google Drive, Microsoft 365, Dropbox.)
    ...menuGroups(useCloudStatus.getState().states).shown.flatMap((p) =>
      p.kinds.map((k) => ({ id: `new-${p.id}-${k.kind}`, group: 'New', label: `New ${k.label}`, hint: p.label, icon: <DriveLogo id={p.mark} size={16} />, run: act(() => newCloudFile(p.id, k.kind)) }))
    ),
    ...TEMPLATES.map((t) => ({ id: 'tpl-' + t.id, group: 'New', label: `New from template: ${t.name}`, hint: t.group, icon: <LayoutTemplate size={16} />, run: act(() => openTemplate(t)) })),
    { id: 'open', group: 'Files', label: 'Open a file…', hint: 'Ctrl+O', icon: <FolderOpen size={16} />, run: act(() => void openWithDialog()) },
    ...f.recent.map((r) => ({ id: 'rec-' + r.path, group: 'Recent files', label: r.name, hint: timeAgo(r.openedAt), icon: <FileIcon name={r.name} size={16} />, run: act(() => void openPaths([r.path])) })),
    { id: 'voice', group: 'Tools', label: 'Voice: talk to Kea (on or off)', hint: 'Ctrl+Alt+V', icon: <Mic size={16} />, run: act(() => toggleVoice()) },
    { id: 'updates', group: 'Tools', label: 'Check for updates', icon: <RefreshCw size={16} />, run: act(() => openUpdates()) },
    { id: 'feedback', group: 'Tools', label: 'Send feedback: report a bug or ask for a feature', icon: <Settings size={16} />, run: act(() => openSettings('feedback')) },
    { id: 'settings', group: 'Settings', label: 'Settings', hint: 'Ctrl+,', icon: <Settings size={16} />, run: act(() => openSettings()) },
    ...SECTIONS.map((s) => ({ id: 'set-' + s.id, group: 'Settings', label: `Settings: ${s.label}`, icon: <Settings size={16} />, run: act(() => openSettings(s.id)) })),
    // A switch is flipped right here ("Spell check: turn off"); other settings open their page.
    ...SECTIONS.flatMap((s) =>
      s.fields.map((fl) => {
        if (fl.type !== 'toggle') return { id: 'opt-' + fl.key, group: 'Settings', label: fl.label, hint: s.label, icon: <Settings size={16} />, run: act(() => openSettings(s.id)) };
        const on = setting(fl.key) !== false;
        return {
          id: 'opt-' + fl.key,
          group: 'Settings',
          label: `${fl.label}: turn ${on ? 'off' : 'on'}`,
          hint: s.label,
          icon: <Settings size={16} />,
          run: act(() => {
            useSettings.getState().set({ [fl.key]: !on });
            toast(`${fl.label}: ${on ? 'off' : 'on'}`);
          })
        };
      })
    )
  ];
  const query = q.trim().toLowerCase();
  const shown = query ? list.filter((i) => match(`${i.label} ${i.group} ${i.hint || ''}`, query)) : list.filter((i) => !/^(opt-|tpl-|set-)/.test(i.id) && !['Tools', 'This file'].includes(i.group)).slice(0, 40);
  const notes = f.notes.map((h) => ({
    id: `note-${h.project}-${h.kind}-${h.id}`,
    group: 'Notes',
    label: h.title,
    hint: `${projectName(h.project)} · ${h.snippet}`.slice(0, 120),
    icon: <NotebookText size={16} />,
    run: act(() => (h.kind === 'me' ? goPlace('about-me') : openNotes(h.project, h.kind === 'note' ? h.id : undefined)))
  }));
  const content = (f.hits || []).map((h) => ({ id: 'in-' + h.path, group: 'Inside files', label: h.name, hint: h.snippet, icon: <FileSearch size={16} />, run: act(() => void openPaths([h.path])) }));
  // (What the packs add for these words: Personal's saved links, and saving a link or a quick note. First, so
  // Enter on a pasted address saves it.)
  const theirs = query ? packFinds(q).map((i) => ({ ...i, run: act(() => void i.run()) })) : [];
  return [...theirs, ...shown.slice(0, max), ...notes, ...content];
}

const GO_ICON: Record<GoCandidate['type'], (c: GoCandidate) => React.ReactNode> = {
  place: () => <AppWindow size={16} />,
  setting: () => <Settings size={16} />,
  workspace: () => <Folders size={16} />,
  file: (c) => <FileIcon name={c.title} size={16} />,
  tab: (c) => <FileIcon name={c.title} size={16} />,
  chat: () => <MessageSquare size={16} />,
  date: () => <CalendarDays size={16} />,
  note: () => <NotebookText size={16} />,
  site: () => <Globe size={16} />,
  link: () => <Globe size={16} />
};
/**
 * Where a sentence leads, as rows: the place itself first. Enter on it goes there; when more than one thing fits
 * what was asked, the AI's one small pick decides first (`pick`), and any other row is the person's own choice.
 */
function goItems(go: GoAnswer | null, pick: (c: GoCandidate) => Promise<void>): Item[] {
  if (!go || !go.natural || !go.pick) return [];
  const list = go.list.length ? go.list : [go.pick];
  return list.slice(0, go.sure ? 1 : 5).map((c, i) => ({
    id: `go-${c.id}`,
    group: 'Take me to',
    label: c.title,
    hint: [c.label, c.hint].filter(Boolean).join(' · ').slice(0, 80),
    icon: GO_ICON[c.type]?.(c) || <AppWindow size={16} />,
    run: () => (i === 0 && !go.sure && go.go && list.length > 1 ? pick(c) : (closeBar(), void openTarget(c.target)))
  }));
}

const LISTED_MARK: Record<string, string> = { google: 'gdrive', microsoft: 'onedrive', dropbox: 'dropbox' };
/** What can be added to a project for what was typed. Each row attaches one thing and says so in the chat. */
function addItems(q: string, f: Found, project: string, chat: string | undefined, close: () => void): Item[] {
  const tabs = useTabs.getState().tabs;
  const text = q.trim();
  const query = text.toLowerCase();
  /** Attach, then one quiet line in the chat it was added from. */
  const add = (label: string, a: { kind: AttachedKind; ref: Record<string, string | number | boolean>; title?: string; where?: string; linked?: boolean; text?: string }) => async () => {
    close();
    try {
      const item = await vault.attach({ project, ...a });
      if (chat) patchChat(chat, (c) => ({ items: [...c.items, { id: uid(), kind: 'added', text: `Added ${item.title} to ${project ? projectName(project) : 'Home'}`, added: { project, ids: [item.id] } }], vaultSent: undefined }));
      else toast(`Added ${item.title} to ${project ? projectName(project) : 'Home'}`, 'success');
    } catch (e) {
      said(e);
    }
    void label;
  };
  const pick = (folder: boolean) => async () => {
    close();
    const one = folder ? await api.openFolderDialog().catch(() => null) : null;
    const paths: string[] = folder ? (one ? [one] : []) : await api.context.pickFiles({ title: 'Add files' }).catch(() => []);
    for (const p of paths) await add(p, { kind: folder ? 'folder' : 'file', ref: { path: p }, where: 'This PC' })();
  };
  const list: Item[] = [];
  if (!text) {
    if (chat) list.push({ id: 'msg-file', group: 'For this message', label: 'A picture or PDF, for this message only', icon: <Image size={16} />, run: () => (close(), void pickMessageFiles(chat)) });
    list.push({ id: 'pick-files', group: 'From this PC', label: 'Files…', icon: <FileText size={16} />, run: pick(false) });
    list.push({ id: 'pick-folder', group: 'From this PC', label: 'A folder…', icon: <Folder size={16} />, run: pick(true) });
  }
  // (The project's listed documents first: a click puts one on this message's box as a card, core/chat/links.ts.)
  if (chat)
    for (const i of (f.listed || []).filter((i) => !query || match(`${i.title} ${i.where}`, query)).slice(0, query ? 12 : 8))
      list.push({ id: `listed-${i.id}`, group: `Listed in ${project ? projectName(project) : 'Home'}`, label: i.title, hint: i.where, icon: i.path ? <FileIcon name={i.title} size={16} /> : LISTED_MARK[String(i.ref.provider || '')] ? <DriveLogo id={LISTED_MARK[String(i.ref.provider)]} size={16} /> : <Globe size={16} />, run: async () => (close(), void (await cardFor(chat, i))) });
  if (isUrl(text)) {
    const url = /^www\./i.test(text) ? `https://${text}` : text;
    // (A document in Google Drive, Microsoft 365 or Dropbox is listed as that document, by its real title, and read
    // through the connection; any other address as a page Kea reads and checks for changes.)
    const doc = /^https?:\/\/([\w-]+\.)*(docs\.google\.com|drive\.google\.com|1drv\.ms|onedrive\.live\.com|sharepoint\.com|dropbox\.com)\//i.test(url);
    list.push({
      id: 'url',
      group: doc ? 'A document' : 'A page',
      label: `Add this ${doc ? 'document' : 'page'}: ${url}`,
      hint: doc ? 'Kea lists it here and reads it through your connection' : 'Kea reads it and checks it for changes',
      icon: <Globe size={16} />,
      run: async () => {
        const info = doc ? await links.info(url).catch(() => null) : null;
        if (info?.kind === 'cloud' && info.provider) await add(url, { kind: 'cloud', ref: { provider: info.provider, url }, ...(info.state === 'ready' ? { title: info.title } : {}), where: info.service })();
        else await add(url, { kind: 'url', ref: { url }, where: 'Web' })();
      }
    });
  } else if (text.length > 160 || /\n/.test(q)) {
    // (Something pasted in: an email, or any text worth keeping with the project.)
    const first = text.split(/\n/).find((l) => l.trim())?.trim().slice(0, 80) || 'Pasted text';
    const subject = /^subject:\s*(.+)$/im.exec(text)?.[1]?.trim();
    const from = /^from:\s*(.+)$/im.exec(text)?.[1]?.trim();
    list.push({ id: 'email', group: 'Pasted', label: `Add as an email: ${subject || first}`, hint: from || 'A copy is kept with the project', icon: <Mail size={16} />, run: add('email', { kind: 'email', ref: { provider: 'pasted', id: uid(), ...(from ? { from } : {}) }, title: subject || first, where: 'Email', linked: false, text }) });
    list.push({
      id: 'note',
      group: 'Pasted',
      label: `Save as a note: ${first}`,
      icon: <NotebookText size={16} />,
      run: async () => {
        close();
        try {
          const n = await vault.writeNote({ project, title: first, body: text, by: 'you' });
          if (chat) patchChat(chat, (c) => ({ items: [...c.items, { id: uid(), kind: 'added', text: `Saved the note “${n.title}” in ${project ? projectName(project) : 'Home'}` }], vaultSent: undefined }));
        } catch (e) {
          said(e);
        }
      }
    });
  }
  const m = (s: string) => !query || match(s, query);
  for (const t of tabs) {
    if (NOT_A_FILE.has(t.kind) || !m(t.name)) continue;
    if (t.path) list.push({ id: `tab-${t.id}`, group: 'Open in Kea', label: t.name, hint: t.path, icon: <FileIcon name={t.name} size={16} />, run: add(t.name, { kind: t.kind === 'flow' ? 'pipeline' : 'file', ref: { path: t.path }, where: 'This PC' }) });
    else if (t.remote) {
      const provider = t.remote.provider || 'google';
      list.push({ id: `tab-${t.id}`, group: 'Open in Kea', label: t.name, hint: provider === 'google' ? 'Google Drive' : provider === 'microsoft' ? 'Microsoft 365' : 'Dropbox', icon: <FileIcon name={t.name} size={16} />, run: add(t.name, { kind: 'cloud', ref: { provider, id: t.remote.id, key: remoteKey(t.remote) }, title: t.name, where: provider === 'google' ? 'Google Drive' : provider === 'microsoft' ? 'Microsoft 365' : 'Dropbox' }) });
    }
  }
  for (const r of f.recent.filter((r) => m(r.name)).slice(0, query ? 12 : 6)) list.push({ id: `rec-${r.path}`, group: 'Recent files', label: r.name, hint: timeAgo(r.openedAt), icon: <FileIcon name={r.name} size={16} />, run: add(r.name, { kind: 'file', ref: { path: r.path }, where: 'This PC' }) });
  for (const h of (f.hits || []).slice(0, 8)) list.push({ id: `in-${h.path}`, group: 'Inside files', label: h.name, hint: h.snippet, icon: <FileSearch size={16} />, run: add(h.name, { kind: 'file', ref: { path: h.path }, where: 'This PC' }) });
  for (const d of f.dates.filter((d) => m(`${d.title} ${d.group || ''}`)).slice(0, query ? 12 : 5)) {
    const when = d.date ? new Date(`${d.date}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '';
    const body = [d.title, d.group ? `Class: ${d.group}` : '', when ? `${d.kind === 'due' ? 'Due' : 'On'} ${d.date}` : '', typeof d.description === 'string' ? d.description : '', typeof d.url === 'string' ? d.url : ''].filter(Boolean).join('\n');
    list.push({ id: `date-${d.pack}-${d.id}`, group: d.pack === 'school' ? 'Class items' : 'Calendar', label: d.title, hint: [d.group, when].filter(Boolean).join(' · '), icon: d.pack === 'school' ? <GraduationCap size={16} /> : <CalendarDays size={16} />, run: add(d.title, { kind: 'class-item', ref: { pack: d.pack, id: d.id, ...(d.group ? { course: d.group } : {}) }, title: d.title, where: d.group || (d.pack === 'school' ? 'School' : 'Calendar'), linked: false, text: body }) });
  }
  const mine = useChatList.getState().list;
  for (const c of mine.filter((c) => m(c.title)).slice(0, query ? 12 : 5))
    list.push({
      id: `chat-${c.id}`,
      group: 'Chats',
      label: c.title,
      hint: `${projectName(c.project)} · ${timeAgo(c.updatedAt)}`,
      icon: <MessageSquare size={16} />,
      run: async () => {
        // (What the chat came to, as its recap: a copy taken now.)
        const rec = await chatsApi.get(c.id).catch(() => null);
        await add(c.title, { kind: 'chat', ref: { chat: c.id }, title: c.title, where: projectName(c.project), linked: false, text: rec?.recap || c.title })();
      }
    });
  for (const h of f.notes.filter((h) => h.kind === 'note' && h.project.toLowerCase() !== project.toLowerCase()).slice(0, 8)) list.push({ id: `note-${h.project}-${h.id}`, group: 'Notes in other projects', label: h.title, hint: `${projectName(h.project)} · ${h.snippet}`.slice(0, 120), icon: <NotebookText size={16} />, run: add(h.title, { kind: 'note', ref: { project: h.project, note: h.id }, title: h.title, where: projectName(h.project) }) });
  return list;
}

export function AddBar() {
  const { open, mode, chat, query } = useBar();
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const [recent, setRecent] = useState<RecentEntry[]>([]);
  const [hits, setHits] = useState<Found['hits']>(null);
  const [notes, setNotes] = useState<VaultHit[]>([]);
  const [dates, setDates] = useState<DatedItem[]>([]);
  const [listed, setListed] = useState<AttachedItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [go, setGo] = useState<GoAnswer | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const tabs = useTabs((s) => s.tabs);
  const chatList = useChatList((s) => s.list);
  const adding = mode === 'add';
  const project = adding ? (chat ? projectOf(chat) : activeSpaceName()) : '';

  useEffect(() => {
    if (!open) return;
    setQ(query || '');
    setSel(0);
    setHits(null);
    setNotes([]);
    setGo(null);
    void api.getRecent().then(setRecent);
    void refreshCloudStatus().catch(() => {});
    setListed([]);
    if (adding)
      void vault
        .attached({ project })
        .then((l) => setListed(l.filter(isDoc)))
        .catch(() => {});
    if (adding) {
      const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
      void api.dates
        ?.items({ from: day(-14), to: day(60) })
        .then((d) => setDates(d.filter((x) => x.kind !== 'class')))
        .catch(() => setDates([]));
    }
  }, [open, adding, query, project]);

  // Notes at once; words inside files once the query is long enough (after a short pause).
  useEffect(() => {
    const text = q.trim();
    if (!open || text.length < 2 || isUrl(text) || text.length > 160) {
      setNotes([]);
      setHits(null);
      setGo(null);
      return;
    }
    let alive = true;
    // (Where a sentence leads: asked at every keystroke, answered from a list kept ready, with no AI.)
    if (adding) setGo(null);
    else void findPlace(text).then((r) => alive && setGo(r));
    void vault
      .search({ project: adding ? project : activeSpaceName(), query: text, whole: true, limit: 8 })
      .then((r) => alive && setNotes(r))
      .catch(() => {});
    const t = setTimeout(async () => {
      if (text.length < 3) return;
      setSearching(true);
      try {
        const r = await api.searchContent(text);
        if (alive) setHits(r);
      } finally {
        if (alive) setSearching(false);
      }
    }, 450);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [q, open, adding, project]);

  const items = useMemo<Item[]>(() => {
    if (!open) return [];
    const found = { recent, hits, notes, dates, listed };
    if (adding) return addItems(q, found, project, chat, closeBar);
    const text = q.trim();
    // (More than one thing fits and Enter was pressed on the first: the AI's one small pick, then go.)
    const pick = async (first: GoCandidate) => {
      setSearching(true);
      const r = await findPlace(text, { ai: true });
      setSearching(false);
      closeBar();
      void openTarget((r.sure && r.pick ? r.pick : first).target);
    };
    const there = goItems(go, pick);
    const rest = findItems(q, found, closeBar);
    // (Asked the way people ask to go somewhere: that row is first. Otherwise what the packs offer stays first, so
    // Enter on "note buy milk" still saves the note.)
    const packsFirst = there.length && !go?.go && text ? packFinds(q).length : 0;
    const list = [...rest.slice(0, packsFirst), ...there, ...rest.slice(packsFirst)];
    if (text)
      list.push({
        id: 'ask',
        group: 'Ask Kea',
        label: `Ask Kea: “${text.slice(0, 80)}”`,
        hint: 'Ctrl+Enter',
        icon: <Sparkles size={16} />,
        run: () => {
          closeBar();
          const id = newChatTab();
          whenReady(id, () => void ask(id, text));
        }
      });
    return list;
  }, [q, tabs, chatList, open, recent, hits, notes, dates, listed, adding, project, chat, go]);

  useEffect(() => setSel(0), [q]);
  useEffect(() => {
    listRef.current?.querySelector('.bar-item.on')?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  if (!open) return null;
  let lastGroup = '';
  return (
    <div className="scrim bar-scrim" onMouseDown={(e) => e.target === e.currentTarget && closeBar()}>
      <div className="bar" role="dialog" aria-label={adding ? 'Add to this project' : 'Search or go to'} data-testid="bar" data-mode={mode}>
        <div className="bar-input">
          <Search size={18} />
          <textarea
            autoFocus
            rows={1}
            placeholder={adding ? `Add to ${project ? projectName(project) : 'Home'}: a file, a link, pasted text, a class item, a chat or a note` : 'Search chats, files and notes, go anywhere, or ask Kea'}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') (e.preventDefault(), setSel((s) => Math.min(items.length - 1, s + 1)));
              else if (e.key === 'ArrowUp') (e.preventDefault(), setSel((s) => Math.max(0, s - 1)));
              else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && q.trim() && !adding) (e.preventDefault(), void items.find((i) => i.id === 'ask')?.run());
              else if (e.key === 'Enter' && !e.shiftKey) (e.preventDefault(), void items[sel]?.run());
              else if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), closeBar());
            }}
          />
          {searching && <Loader2 size={16} className="spin muted" />}
        </div>
        <div className="bar-list" ref={listRef}>
          {items.map((it, i) => {
            const head = it.group !== lastGroup ? it.group : null;
            lastGroup = it.group;
            return (
              <div key={it.id}>
                {head && <div className="bar-group">{head}</div>}
                <button className={`bar-item ${i === sel ? 'on' : ''}`} onMouseMove={() => setSel(i)} onClick={() => void it.run()} data-testid={`bar-${it.id.split('-')[0]}`}>
                  <span className="bar-icon">{it.icon}</span>
                  <span className="bar-label">{it.label}</span>
                  {it.hint && <span className="bar-hint">{it.hint}</span>}
                </button>
              </div>
            );
          })}
          {!items.length && !searching && <div className="bar-empty">{adding ? 'Type a name, paste a link or some text.' : `Nothing found${q.trim().length >= 3 ? ', not even inside your files' : ''}.`}</div>}
        </div>
      </div>
    </div>
  );
}
