// The left side (docs/contracts/stage5.md): Kea and the fold button, "Search or go to" (the bar, Ctrl+K), New chat,
// the places (Files, Calendar, Alerts, and the rail places of the packs that are on), the workspaces (Home, the
// packs' premade ones, the person's own), the picked workspace's chats, the files that are open, and at the bottom
// what is running and the account. Folded (the person's choice, or a narrow window) it is a 56px strip of icons.
// A name is shown once: the picked workspace, chat or file is lit here and not repeated in the header.
import { useEffect, useState } from 'react';
import { Bell, CalendarDays, ChevronDown, Folder, Folders, Home as HomeIcon, Keyboard, LogIn, MessageSquareWarning, MoreHorizontal, PanelLeftClose, PanelLeftOpen, Pencil, Plug, Plus, RefreshCw, Search, Settings as SettingsIcon, SquarePen, Trash2, UserRound, Workflow, X, EyeOff, LogOut, NotebookText } from 'lucide-react';
import { useTabs, confirmDanger, prompt, toast } from '../../store';
import { Logo } from '../../components/Logo';
import { FileIcon } from '../../components/FileIcon';
import { tabMark } from '../../lib/cloudProviders';
import { MenuButton } from '../../components/Popover';
import { installNow, openUpdates, useUpdates } from '../../components/Updates';
import { requestCloseTab } from '../../lib/closing';
import { snapshotActivity } from '../../lib/activity';
import { createSpace, deleteSpace, pickSpace, refreshSpaces, renameSpace, useSpaces, useWorkspace } from '../../lib/spaces';
import { jobs, type Job } from '../../lib/api/jobs';
import { openSettings } from '../settings';
import { Avatar, useAccount } from '../account/Account';
import { signOutAsked } from '../account/HubAccount';
import { SIGN_IN_WAITS, signInWaits, signInWithGoogle, useHubNotifications, useHubStatus } from '../account/hubStore';
import { useKeaCloud } from '../account/keaCloud';
import { packIcon } from '../packs/icons';
import { setPackOn, useLive, usePackBadge, usePackPlaces, usePackScreen, usePackWorkspaces, usePacks, whenPackOn, type PackPlace } from '../packs/registry';
import { NOT_A_FILE, useAssistant } from '../chat/store';
import { openChat, removeChat, renameChat, useChatList, watchChats } from '../chat/keep';
import { showJob } from '../chat/jobLines';
import { openBar } from '../vault/bar';
import { goPlace, goWorkspace, openNotes, showHome, usePlace } from './nav';
import { setFolded } from './shellStore';
import { useNeeds } from './NeedsYou';

const said = (e: any) => toast(String(e?.message || e).replace(/^Error: /, ''), 'error');

/** One row: an icon and a name; folded, the icon alone (the name is its tooltip and its label for screen readers). */
function Row({ icon, label, on, n, title, onClick, testid, children }: { icon: React.ReactNode; label: string; on?: boolean; n?: number; title?: string; onClick: () => void; testid?: string; children?: React.ReactNode }) {
  return (
    <div className={`side-row ${on ? 'on' : ''}`}>
      <button className="side-item" title={title || label} aria-label={n ? `${label}, ${n}` : label} aria-current={on ? 'page' : undefined} onClick={onClick} data-testid={testid}>
        <span className="side-icon">{icon}</span>
        <span className="side-text">{label}</span>
        {!!n && n > 0 && <span className="side-n">{n > 99 ? '99+' : n}</span>}
      </button>
      {children}
    </div>
  );
}

function PackPlaceRow({ p, on }: { p: PackPlace; on: boolean }) {
  const n = useLive(p.badge, 0);
  const Icon = packIcon(p.icon);
  return <Row icon={<Icon size={17} />} label={p.label} on={on} n={n} title={`${p.title || p.label}${p.key ? ` (Ctrl+${p.key})` : ''}`} onClick={() => goPlace(p.id)} testid={`place-${p.id}`} />;
}

/**
 * Alerts, with how many things need the person: a job's question, what waits in the outbox, and what the packs add
 * to the count (School's unread news).
 */
function AlertsRow({ on }: { on: boolean }) {
  const own = useNeeds().count;
  const theirs = usePackBadge('alerts');
  return <Row icon={<Bell size={17} />} label="Alerts" on={on} n={own + theirs} title="Alerts: what needs you, what’s due soon and news from your classes and your Kea account" onClick={() => goPlace('alerts')} testid="place-alerts" />;
}

/** Background jobs that are going (docs/contracts/stage10.md): read once, then followed. */
function useRunning(): Job[] {
  const [list, setList] = useState<Job[]>([]);
  useEffect(() => {
    if (!window.api.jobs) return;
    let live = true;
    const read = () =>
      jobs
        .list({ all: false })
        .then((l) => live && setList(l.filter((j) => j.state === 'running' || j.state === 'queued' || j.state === 'paused')))
        .catch(() => {});
    void read();
    const off = jobs.onEvent((ev) => ev.type !== 'activity' && void read());
    return () => {
      live = false;
      off();
    };
  }, []);
  return list;
}

/** "2 running": the small list of what Kea is working on in the background, each with Stop; a click goes to its line. */
function Running() {
  const running = useRunning();
  if (!running.length) return null;
  const asks = running.filter((j) => j.waiting).length;
  return (
    <MenuButton
      align="side"
      title="What Kea is working on in the background"
      button={() => (
        <button className="side-item side-running" data-testid="running" aria-label={`${running.length} running${asks ? `, ${asks} waiting for you` : ''}`}>
          <span className="side-icon">
            <span className={`run-dot ${asks ? 'need' : ''}`} />
          </span>
          <span className="side-text">
            {running.length} running{asks ? ` · ${asks} ${asks === 1 ? 'needs' : 'need'} you` : ''}
          </span>
        </button>
      )}
    >
      {(close) => (
        <div role="menu" className="running-menu" data-testid="running-menu">
          {running.map((j) => (
            <div key={j.id} className="running-item">
              <button className="menu-item" onClick={() => (close(), void showJob(j))}>
                <span className="menu-grow">
                  {j.title}
                  <span className="model-note">{j.waiting ? 'Waiting for your answer' : j.state === 'queued' ? 'Waiting to start' : j.state === 'paused' ? 'Paused' : j.activity || j.line || 'Working'}</span>
                </span>
              </button>
              <button className="icon-btn sm" title="Stop this job" aria-label={`Stop ${j.title}`} onClick={() => void jobs.stop(j.id).catch(said)}>
                <X size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
    </MenuButton>
  );
}

/** The account at the bottom: who is signed in, and Settings, Connections, What Kea knows about you, Feedback and updates. */
function AccountMenu() {
  const status = useHubStatus();
  const [account] = useAccount();
  const notes = useHubNotifications();
  const upd = useUpdates();
  const hasUpdate = ['available', 'downloading', 'ready'].includes(upd.state.status);
  const signedOut = !!status && status.state === 'none';
  const waits = signInWaits(status);
  const unread = notes?.unread ?? status?.me?.notifications?.unread ?? 0;
  const name = account?.name || account?.email || '';
  return (
    <MenuButton
      align="side"
      title={account ? `${name} · your Kea account` : 'Settings and your Kea account'}
      button={() => (
        <button className="side-item side-account" data-testid="account-menu" aria-label={account ? `${name}: account and settings` : 'Account and settings'}>
          <span className="side-icon">{account ? <Avatar account={account} size={24} /> : <UserRound size={17} />}</span>
          <span className="side-text">{account ? name : signedOut ? 'Not signed in' : 'Settings'}</span>
          {(hasUpdate || unread > 0) && <span className="update-dot" />}
          <ChevronDown size={13} className="side-caret" />
        </button>
      )}
    >
      {(close) => (
        <div role="menu">
          {account && (
            <div className="menu-title acct-tb-who">
              <span className="muted">{account.email}</span>
              {status && status.state !== 'online' && <span className="muted">{status.state === 'offline' ? 'On this computer only' : 'Not signed in online right now'}</span>}
            </div>
          )}
          {signedOut && (
            <button className="menu-item" disabled={waits} title={waits ? `${SIGN_IN_WAITS} Kea tries again by itself.` : 'Sign in to use your classes, Kea cloud and organizations. Your files stay on this computer either way.'} onClick={() => (close(), void signInWithGoogle())}>
              <LogIn size={16} /> Sign in with Google
            </button>
          )}
          <button className="menu-item" onClick={() => (close(), openSettings())} data-testid="menu-settings">
            <SettingsIcon size={16} /> Settings <span className="kbd">Ctrl+,</span>
          </button>
          <button className="menu-item" onClick={() => (close(), openSettings('connections'))}>
            <Plug size={16} /> Connections
          </button>
          <button className="menu-item" onClick={() => (close(), goPlace('about-me'))} data-testid="menu-about-me">
            <UserRound size={16} /> What Kea knows about you
          </button>
          {account && (
            <button className="menu-item" onClick={() => (close(), openSettings('account'))}>
              <Bell size={16} /> Your account {unread > 0 && <span className="kbd">{unread}</span>}
            </button>
          )}
          <button className="menu-item" onClick={() => (close(), snapshotActivity(), openSettings('feedback'))}>
            <MessageSquareWarning size={16} /> Send feedback
          </button>
          <button className="menu-item" onClick={() => (close(), openSettings('shortcuts'))}>
            <Keyboard size={16} /> Keyboard shortcuts
          </button>
          <button className="menu-item" onClick={() => (close(), upd.state.status === 'ready' ? void installNow() : openUpdates())}>
            <RefreshCw size={16} /> {upd.state.status === 'ready' ? 'Restart to update' : hasUpdate ? 'Update available' : 'Check for updates'} <span className="kbd">{upd.version}</span>
          </button>
          {account && (
            <>
              <div className="menu-sep" />
              <button className="menu-item" onClick={() => (close(), void signOutAsked())}>
                <LogOut size={16} /> Sign out
              </button>
            </>
          )}
        </div>
      )}
    </MenuButton>
  );
}

export function LeftSide({ folded }: { folded: boolean }) {
  const place = usePlace();
  const tabs = useTabs((s) => s.tabs);
  const activeId = useTabs((s) => s.activeId);
  const active = tabs.find((t) => t.id === activeId);
  const spaces = useSpaces((s) => s.spaces);
  const ws = useWorkspace();
  const packWs = usePackWorkspaces();
  const packs = usePacks();
  const packPlaces = usePackPlaces();
  const pipelines = !!usePackScreen('studio');
  const chats = useChatList((s) => s.list);
  const openChats = useAssistant((s) => s.chats);
  // (Workspaces live in Kea cloud: read them again when a sync brings changes from another PC.)
  const tick = useKeaCloud((s) => `${s.status?.root}:${s.status?.last}`);
  useEffect(() => {
    void refreshSpaces();
  }, [tick]);
  useEffect(() => watchChats(), []);

  const project = ws.space?.name || '';
  const onPlace = !!place;
  // (A premade workspace shows the name the person gave it.)
  const nameOf = (pack: string, first: string) => spaces.find((s) => s.builtin === pack)?.name || first;
  const custom = spaces.filter((s) => !s.builtin);
  const lit = (kind: string, name?: string) => ws.kind === kind && (!name || ws.space?.name === name);
  // (The premade workspaces of packs that are off: choosing one turns its pack on and opens it.)
  const templates = packs.filter((p) => p.canRun && !p.on && p.manifest?.workspace);
  const make = async () => {
    const name = await prompt('New workspace', 'Name (for example Trip, Newsletter or Shop)', '');
    if (!name?.trim()) return;
    try {
      const s = await createSpace(name.trim());
      await goWorkspace(s.name);
    } catch (e) {
      said(e);
    }
  };
  const addPremade = async (id: string) => {
    try {
      await setPackOn(id, true);
      if (await whenPackOn(id)) await goWorkspace('', id);
    } catch (e) {
      said(e);
    }
  };
  const rename = async () => {
    if (!ws.space) return;
    const to = await prompt('Rename workspace', 'Name', ws.space.name);
    if (!to?.trim() || to.trim() === ws.space.name) return;
    await renameSpace(ws.space.name, to.trim()).catch(said);
  };
  const remove = async () => {
    if (!ws.space) return;
    if (!(await confirmDanger(`Delete the workspace “${ws.space.name}”?`, 'Its folder, with every file, pipeline and note in it, goes to the Recycle Bin.', 'Delete'))) return;
    await deleteSpace(ws.space.name).catch(said);
    showHome();
  };
  const hide = async (pack: string) => {
    await pickSpace('');
    await setPackOn(pack, false).catch(said);
    showHome();
  };
  const wsMenu = (pack?: string) => (
    <MenuButton
      title="This workspace"
      button={() => (
        <button className="side-more" aria-label="This workspace" data-testid="ws-menu">
          <MoreHorizontal size={15} />
        </button>
      )}
    >
      {(close) => (
        <div role="menu">
          <button className="menu-item" onClick={() => (close(), void rename())} data-testid="ws-rename">
            <Pencil size={16} /> Rename…
          </button>
          {pack ? (
            <button className="menu-item" title="Turns this part of Kea off. Its files and data stay; turn it back on in Settings → Packs." onClick={() => (close(), void hide(pack))} data-testid="ws-turn-off">
              <EyeOff size={16} /> Turn off
            </button>
          ) : (
            <button className="menu-item" onClick={() => (close(), void remove())}>
              <Trash2 size={16} /> Delete…
            </button>
          )}
        </div>
      )}
    </MenuButton>
  );
  const wsRows: { key: string; label: string; icon: React.ReactNode; title: string; on: boolean; go: () => void; pack?: string }[] = [
    { key: 'everything', label: 'Home', icon: <HomeIcon size={17} />, title: 'Home: chats, files and notes that aren’t in a workspace (Ctrl+1)', on: lit('everything'), go: () => void goWorkspace('') },
    ...packWs.map((w) => {
      const Icon = packIcon(w.icon);
      const label = nameOf(w.pack, w.name);
      return { key: w.pack, label, icon: <Icon size={17} />, title: w.title && label === w.name ? w.title : label, on: lit(w.pack), go: () => void goWorkspace('', w.pack), pack: w.pack };
    }),
    ...custom.map((s) => ({ key: `ws:${s.name}`, label: s.name, icon: <Folder size={17} />, title: `${s.name}: its chats, files and notes`, on: lit('custom', s.name), go: () => void goWorkspace(s.name) }))
  ];
  const mine = chats.filter((c) => c.project.toLowerCase() === project.toLowerCase()).slice(0, 30);
  const chatOn = (id: string) => !onPlace && openChats[activeId]?.chatId === id;
  const files = tabs.filter((t) => !NOT_A_FILE.has(t.kind) && !t.background);
  // (The packs' own places beside the core's.)
  const extra = packPlaces.filter((p) => p.in !== 'workspace');

  return (
    <nav className={`side ${folded ? 'folded' : ''}`} aria-label="Kea" data-testid="left-side">
      <div className="side-brand">
        <Logo size={22} />
        <span className="side-name">Kea</span>
        <button className="side-fold" title={folded ? 'Show the side' : 'Fold the side to a strip'} aria-label={folded ? 'Show the side' : 'Fold the side'} onClick={() => setFolded(!folded)} data-testid="side-fold">
          {folded ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
        </button>
      </div>
      <button className="side-find" title="Search everything, go anywhere, or add to this project (Ctrl+K)" aria-label="Search or go to" onClick={() => openBar()} data-testid="side-find">
        <Search size={15} />
        <span className="side-text">Search or go to</span>
        <kbd>Ctrl K</kbd>
      </button>
      <Row icon={<SquarePen size={17} />} label="New chat" on={active?.id === 'home' && !openChats.home?.items.length} onClick={showHome} testid="new-chat" />
      <div className="side-scroll">
        <Row icon={<Folders size={17} />} label="Files" on={place === 'files'} title="Files: everything, grouped by workspace (Ctrl+5)" onClick={() => goPlace('files')} testid="place-files" />
        <Row icon={<CalendarDays size={17} />} label="Calendar" on={place === 'calendar'} title="Calendar: what’s due, classes, shifts and your own events (Ctrl+2)" onClick={() => goPlace('calendar')} testid="place-calendar" />
        <AlertsRow on={place === 'alerts'} />
        {pipelines && <Row icon={<Workflow size={17} />} label="Pipelines" on={place === 'studio'} title="Pipelines: automations, what’s running and what’s waiting for you (Ctrl+6)" onClick={() => goPlace('studio')} testid="place-studio" />}
        {extra.map((p) => (
          <PackPlaceRow key={p.id} p={p} on={place === p.id} />
        ))}

        <div className="side-sec">
          <span>Workspaces</span>
          {templates.length ? (
            <MenuButton
              title="New workspace"
              button={() => (
                <button className="side-more always" aria-label="New workspace" data-testid="ws-new">
                  <Plus size={15} />
                </button>
              )}
            >
              {(close) => (
                <div role="menu">
                  <button className="menu-item" onClick={() => (close(), void make())} data-testid="ws-new-empty">
                    <Folder size={16} /> Empty workspace…
                  </button>
                  {templates.map((t) => {
                    const Icon = packIcon(t.manifest!.workspace!.icon);
                    return (
                      <button key={t.id} className="menu-item" title={t.about} onClick={() => (close(), void addPremade(t.id))} data-testid={`ws-new-${t.id}`}>
                        <Icon size={16} /> {t.manifest!.workspace!.title || t.name}
                      </button>
                    );
                  })}
                </div>
              )}
            </MenuButton>
          ) : (
            <button className="side-more always" title="New workspace: a place of its own for a project or an area" aria-label="New workspace" onClick={make} data-testid="ws-new">
              <Plus size={15} />
            </button>
          )}
        </div>
        {wsRows.map((w) => (
          <Row key={w.key} icon={w.icon} label={w.label} title={w.title} on={w.on} onClick={w.go} testid={`ws-${w.key}`}>
            {w.on && w.key !== 'everything' && wsMenu(w.pack)}
          </Row>
        ))}

        <div className="side-sec">
          <span>Chats</span>
          <button className="side-more always" title="This workspace’s notes" aria-label="Notes" onClick={() => openNotes(project)} data-testid="open-notes">
            <NotebookText size={15} />
          </button>
        </div>
        {mine.map((c) => (
          <div key={c.id} className={`side-row sub ${chatOn(c.id) ? 'on' : ''}`}>
            <button className="side-item" title={c.about?.kind === 'file' ? `${c.title} · about ${c.about.name}` : c.title} aria-current={chatOn(c.id) ? 'page' : undefined} onClick={() => void openChat(c.id)} data-testid="chat-row">
              <span className="side-text">{c.title}</span>
            </button>
            <MenuButton
              title="This chat"
              button={() => (
                <button className="side-more" aria-label={`Chat: ${c.title}`}>
                  <MoreHorizontal size={15} />
                </button>
              )}
            >
              {(close) => (
                <div role="menu">
                  <button
                    className="menu-item"
                    onClick={async () => {
                      close();
                      const to = await prompt('Rename chat', 'Name', c.title);
                      if (to?.trim()) void renameChat(c.id, to.trim());
                    }}
                  >
                    <Pencil size={16} /> Rename…
                  </button>
                  <button
                    className="menu-item"
                    onClick={async () => {
                      close();
                      if (await confirmDanger(`Delete the chat “${c.title}”?`, 'What was said in it is forgotten. Files it made and notes it saved stay.', 'Delete')) void removeChat(c.id);
                    }}
                  >
                    <Trash2 size={16} /> Delete…
                  </button>
                </div>
              )}
            </MenuButton>
          </div>
        ))}
        {!mine.length && <div className="side-none">No chats here yet</div>}

        {files.length > 0 && (
          <>
            <div className="side-sec">
              <span>Open</span>
            </div>
            {files.map((t) => (
              <div key={t.id} className={`side-row sub ${t.id === activeId ? 'on' : ''}`}>
                <button className="side-item" title={tabMark(t.remote)?.label || t.path || t.name} aria-current={t.id === activeId ? 'page' : undefined} onClick={() => useTabs.getState().setActive(t.id)} data-testid="open-file" data-cloud={t.remote ? t.remote.provider || 'google' : undefined}>
                  <span className="side-icon">
                    <FileIcon name={t.name} size={15} />
                  </span>
                  <span className="side-text">
                    {t.name}
                    {t.dirty ? ' •' : ''}
                  </span>
                </button>
                <button className="side-more" title="Close (Ctrl+W)" aria-label={`Close ${t.name}`} onClick={() => void requestCloseTab(t.id)}>
                  <X size={14} />
                </button>
              </div>
            ))}
          </>
        )}
      </div>
      <div className="side-foot">
        <Running />
        <AccountMenu />
      </div>
    </nav>
  );
}
