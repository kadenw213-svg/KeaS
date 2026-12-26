// A workspace's listed documents: documents kept on a workspace's list without being moved there. A Google Doc, a
// file on the Desktop or a link stays where it is; the workspace only remembers it, so it is one click away while
// working there.
//
// The list is the vault's attached context (electron/core/vault/attached.cjs, `attached.json` in the workspace's
// .kea-vault folder, so it syncs with the workspace): the same list the chat's Context panel calls "Attached". That
// is also why the AI in that workspace sees the titles (vault/tools.cjs promptText) and can ask for one by name.
//   - One document can be on several workspaces' lists; each list holds a reference, never a copy.
//   - Taking it off a list never touches the document.
//   - A click on a listed document puts it on the message box as a card (core/chat/links.ts), in that workspace's chat.
import { create } from 'zustand';
import { useTabs, toast } from '../../store';
import { vault, type AttachedItem } from '../../lib/api/vault';
import { activeSpaceName } from '../../lib/spaces';
import { addFileCard, addLinkCard } from '../chat/links';
import { projectOf } from '../chat/keep';
import { goWorkspace, showHome } from '../shell/nav';

/** The kinds that are documents (an attached email, note or chat isn't one). */
const DOCS = new Set(['file', 'folder', 'cloud', 'url']);
export const isDoc = (i: AttachedItem) => DOCS.has(i.kind);

const keyOf = (ws: string) => ws.toLowerCase();
export const useListed = create<{ by: Record<string, AttachedItem[]> }>(() => ({ by: {} }));
const NONE: AttachedItem[] = [];
/** A workspace's listed documents, as last loaded. */
export const listedOf = (ws: string) => useListed.getState().by[keyOf(ws)] || NONE;

export async function loadListed(ws: string): Promise<AttachedItem[]> {
  const items = (await vault.attached({ project: ws }).catch(() => [] as AttachedItem[])).filter(isDoc);
  useListed.setState((s) => ({ by: { ...s.by, [keyOf(ws)]: items } }));
  return items;
}
let watching = false;
/** Keep the loaded lists current: a list changed here, by the AI, or on another PC. */
export function watchListed() {
  if (watching || !window.api?.onVault) return;
  watching = true;
  window.api.onVault((ev) => {
    if (ev.type !== 'changed' || ev.what !== 'attached') return;
    for (const k of Object.keys(useListed.getState().by)) if (k === keyOf(ev.project)) void loadListed(ev.project);
  });
}

const same = (a: string, b: string) => a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase();
/** The list's entry for a file or folder on this PC, if it is listed. */
export const listedPath = (items: AttachedItem[], path: string) => items.find((i) => !!i.path && same(i.path, path));

/** Put a file or folder on a workspace's list. It stays where it is. */
export async function listPath(ws: string, path: string, dir = false): Promise<AttachedItem | null> {
  try {
    const item = await vault.attach({ project: ws, kind: dir ? 'folder' : 'file', ref: { path } });
    await loadListed(ws);
    return item;
  } catch (e: any) {
    toast(String(e?.message || e).replace(/^Error: /, ''), 'error');
    return null;
  }
}
/** Put a link on a workspace's list: a document in a connected service by its real title, any other page as a page. */
export async function listLink(ws: string, url: string, known: { title?: string; provider?: string; service?: string } = {}): Promise<AttachedItem | null> {
  try {
    const item = known.provider
      ? await vault.attach({ project: ws, kind: 'cloud', ref: { provider: known.provider, url }, ...(known.title ? { title: known.title } : {}), ...(known.service ? { where: known.service } : {}) })
      : await vault.attach({ project: ws, kind: 'url', ref: { url }, ...(known.title ? { title: known.title } : {}), where: 'Web' });
    await loadListed(ws);
    return item;
  } catch (e: any) {
    toast(String(e?.message || e).replace(/^Error: /, ''), 'error');
    return null;
  }
}
/** Take a document off a workspace's list. The document itself is not touched. */
export async function unlist(ws: string, id: string): Promise<boolean> {
  const ok = await vault.detach({ project: ws, id }).catch(() => false);
  await loadListed(ws);
  return ok;
}

/** The link a listed cloud document opens by. */
export function linkOf(item: AttachedItem): string {
  const r = item.ref || {};
  if (typeof r.url === 'string' && r.url) return r.url;
  if (item.kind === 'cloud' && r.provider === 'google' && typeof r.id === 'string' && r.id) return `https://drive.google.com/file/d/${r.id}/view`;
  return '';
}

/** Put a listed document on a chat's message box as a card. False when there is nothing to make a card from. */
export async function cardFor(tabId: string, item: AttachedItem): Promise<boolean> {
  if (item.path) return !!(await addFileCard(tabId, item.path));
  const url = linkOf(item);
  if (!url) return false;
  return !!addLinkCard(tabId, url, { pinned: true, title: item.title });
}

/**
 * A click on a listed document in Files: it goes on the message box of that workspace's chat. The chat in front is
 * used when it is in that workspace; otherwise a new chat there.
 */
export async function referListed(ws: string, item: AttachedItem): Promise<string> {
  const tabs = useTabs.getState();
  const active = tabs.tabs.find((t) => t.id === tabs.activeId);
  let tabId = active && active.kind === 'chat' && keyOf(projectOf(active.id)) === keyOf(ws) ? active.id : '';
  if (!tabId) {
    if (keyOf(activeSpaceName()) !== keyOf(ws)) await goWorkspace(ws);
    else showHome();
    tabId = 'home';
  } else if (tabs.split) tabs.closeSplit();
  if (!(await cardFor(tabId, item))) toast(`Kea can’t put ${item.title} on a message. Open it from where it is kept.`, 'error');
  return tabId;
}
