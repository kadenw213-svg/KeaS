// Files (docs/contracts/stage5.md): a core place. First, everything grouped by workspace: Home (files that are in no
// workspace), then each workspace with its newest files, each row with its type's icon, its name, where it lives
// (this PC, Kea cloud, a drive) and when it changed. "All files" under a group opens the full browser for that
// workspace: its folders, the drives, search, previews, New and Upload (components/home/FilesPage.tsx).
import { useEffect, useState } from 'react';
import { ArrowLeft, ChevronRight, Folder, Globe, Home as HomeIcon, X } from 'lucide-react';
import { api, type DirEntry, type RecentEntry } from '../../lib/api';
import { FileIcon } from '../../components/FileIcon';
import { FilesPage } from '../../components/home/FilesPage';
import { openPaths } from '../../lib/open';
import { timeAgo } from '../../lib/util';
import { loose, pickSpace, useSpaces, useWorkspace, type Space } from '../../lib/spaces';
import { inKeaCloud, useKeaCloud } from '../account/keaCloud';
import { packIcon } from '../packs/icons';
import { usePackWorkspaces } from '../packs/registry';
import { useFilesView } from './nav';
import type { AttachedItem } from '../../lib/api/vault';
import { DriveLogo } from '../../components/home/DriveLogo';
import { linkOf, loadListed, referListed, unlist, useListed, watchListed } from '../vault/listed';
import './shell.css';

interface Row {
  path: string;
  name: string;
  at: number;
}
const sourceOf = (p: string) => (inKeaCloud(p) ? 'Kea cloud' : /onedrive/i.test(p) ? 'OneDrive' : /google ?drive/i.test(p) ? 'Google Drive' : /dropbox/i.test(p) ? 'Dropbox' : 'This PC');
const HIDE = /^(\.|~\$)|\.(keamemory\.md|tmp)$/i;

/** A workspace's newest files: its own folder and one level of folders under it. */
async function newest(s: Space, n: number): Promise<Row[]> {
  const out: Row[] = [];
  const top: DirEntry[] = await api.listDir(s.dir, {}).catch(() => []);
  for (const e of top) if (!e.dir && !HIDE.test(e.name)) out.push({ path: e.path, name: e.name, at: e.mtime });
  for (const d of top.filter((e) => e.dir && !HIDE.test(e.name)).slice(0, 12)) {
    const inner: DirEntry[] = await api.listDir(d.path, {}).catch(() => []);
    for (const e of inner) if (!e.dir && !HIDE.test(e.name)) out.push({ path: e.path, name: e.name, at: e.mtime });
  }
  return out.sort((a, b) => b.at - a.at).slice(0, n);
}

const MARK: Record<string, string> = { google: 'gdrive', microsoft: 'onedrive', dropbox: 'dropbox' };
function ListedIcon({ item }: { item: AttachedItem }) {
  if (item.kind === 'folder') return <Folder size={18} />;
  if (item.path) return <FileIcon name={item.title} size={18} />;
  const mark = MARK[String(item.ref.provider || '')];
  return mark ? <DriveLogo id={mark} size={18} /> : <Globe size={18} />;
}
/**
 * A workspace's listed documents (core/vault/listed.ts): documents kept on its list without being moved there.
 * Nothing shows until something is listed. A click puts the document on the message box of that workspace's chat;
 * × takes it off the list and leaves the document alone.
 */
export function ListedDocs({ ws, bare }: { ws: string; bare?: boolean }) {
  const items = useListed((s) => s.by[ws.toLowerCase()]);
  useEffect(() => {
    watchListed();
    void loadListed(ws);
  }, [ws]);
  if (!items?.length) return null;
  return (
    <div className={`files-listed ${bare ? 'bare' : ''}`} data-testid="files-listed">
      <div className="files-listed-head">Listed here</div>
      {items.map((i) => (
        <div key={i.id} className="files-row listed" title={i.path || linkOf(i) || i.title}>
          <button className="files-listed-open" title="Use in a chat in this workspace" onClick={() => void referListed(ws, i)} data-testid="files-listed-row">
            <ListedIcon item={i} />
            <span className="files-name">{i.title}</span>
            <span className="files-source">{i.gone ? 'Not found' : i.where}</span>
          </button>
          <button className="icon-btn sm" title="Take off this list (the document stays where it is)" aria-label={`Take ${i.title} off this list`} onClick={() => void unlist(ws, i.id)}>
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}

function Group({ name, icon, rows, onAll, testid, listed }: { name: string; icon: React.ReactNode; rows: Row[] | null; onAll: () => void; testid: string; listed?: string }) {
  return (
    <section className="files-group" data-testid={testid}>
      <h2>
        <span className="files-group-icon">{icon}</span>
        {name}
      </h2>
      <div className="files-rows">
        {listed && <ListedDocs ws={listed} />}
        {rows?.map((r) => (
          <button key={r.path} className="files-row" title={r.path} onClick={() => void openPaths([r.path])} data-testid="files-row">
            <FileIcon name={r.name} size={18} />
            <span className="files-name">{r.name}</span>
            <span className="files-source">{sourceOf(r.path)}</span>
            <span className="files-when">{timeAgo(r.at)}</span>
          </button>
        ))}
        {rows && !rows.length && <div className="files-none">No files yet</div>}
        <button className="files-all" onClick={onAll} data-testid={`${testid}-all`}>
          All files <ChevronRight size={14} />
        </button>
      </div>
    </section>
  );
}

export function FilesPlace({ visible }: { visible: boolean }) {
  const spaces = useSpaces((s) => s.spaces);
  const ws = useWorkspace();
  const packWs = usePackWorkspaces();
  const wanted = useFilesView((s) => s.source);
  useKeaCloud((s) => s.status?.root);
  // (The full browser, for the picked workspace; null: the groups.)
  const [browsing, setBrowsing] = useState(false);
  const [recent, setRecent] = useState<RecentEntry[] | null>(null);
  const [bySpace, setBySpace] = useState<Record<string, Row[]>>({});
  useEffect(() => {
    if (wanted) setBrowsing(true);
  }, [wanted]);
  useEffect(() => {
    if (!visible || browsing) return;
    let live = true;
    void api.getRecent().then((r) => live && setRecent(r));
    for (const s of spaces) void newest(s, 6).then((rows) => live && setBySpace((all) => ({ ...all, [s.name]: rows })));
    return () => {
      live = false;
    };
  }, [visible, browsing, spaces]);
  const browse = async (name: string) => {
    await pickSpace(name);
    setBrowsing(true);
  };
  if (browsing)
    return (
      <div className="files-place browsing" data-testid="files-place">
        <button className="back-btn" onClick={() => setBrowsing(false)} data-testid="files-back">
          <ArrowLeft size={15} /> All workspaces
        </button>
        <h1>{ws.space ? ws.space.name : 'Home'}</h1>
        {ws.space && <ListedDocs ws={ws.space.name} bare />}
        <FilesPage visible={visible} />
      </div>
    );
  const iconOf = (s: Space) => {
    const Icon = s.builtin ? packIcon(packWs.find((w) => w.pack === s.builtin)?.icon) : Folder;
    return <Icon size={17} />;
  };
  const home = recent ? recent.filter((r) => loose(r.path)).slice(0, 8).map((r) => ({ path: r.path, name: r.name, at: r.openedAt })) : null;
  return (
    <div className="files-place" data-testid="files-place">
      <div className="files-in">
        <h1>Files</h1>
        <Group name="Home" icon={<HomeIcon size={17} />} rows={home} onAll={() => void browse('')} testid="files-home" />
        {spaces.map((s) => (
          <Group key={s.name} name={s.name} icon={iconOf(s)} rows={bySpace[s.name] || null} onAll={() => void browse(s.name)} testid={`files-ws`} listed={s.name} />
        ))}
      </div>
    </div>
  );
}
