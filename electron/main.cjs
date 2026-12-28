// Kea's main process: the short list of what starts, in order. Each module registers its own IPC handlers; the
// window's half of each is its own file too (core/ipc/<module>.preload.cjs and the packs' *.preload.cjs, joined into
// preload.cjs by scripts/preload.cjs). Packs (packs/<id>/) are started by the loader, core/packs/loader.cjs. The app's own parts are in core/app: the log, the window, links, background
// running, updates, the app:// address.
const { app, BrowserWindow, ipcMain } = require('electron');
const { log, hook } = require('./core/app/log.cjs');
hook();
const win = require('./core/app/window.cjs');
const links = require('./core/app/links.cjs');
require('./core/app/protocol.cjs').registerSchemes();

// Developer aid: KEA_USERDATA runs a separate profile (and lock), so tests don't touch a running copy.
const devUserData = process.env.KEA_USERDATA;
if (devUserData) app.setPath('userData', devUserData);
// Windows knows Kea by this id (its shortcuts carry the same one), for notifications and the taskbar. A development
// copy gets its own: sharing the id left an "Electron" Start-menu shortcut that Windows then showed on Kea's taskbar
// button.
if (process.platform === 'win32') app.setAppUserModelId(app.isPackaged ? 'com.kea.app' : 'com.kea.app.dev');
// Single instance: only the copy of Kea that holds the profile goes on (the rest of it is below).
const firstInstance = app.requestSingleInstanceLock();
// Data moves (core/dataMoves.cjs): a profile from an older Kea is brought up to date before anything reads it, the
// settings included. (What they say is logged after, because the log reads the settings.)
if (firstInstance) {
  const said = [];
  const moved = require('./core/dataMoves.cjs').run({ profile: app.getPath('userData'), app: app.getVersion(), log: (...parts) => said.push(parts) });
  for (const parts of said) log(...parts);
  if (moved.failed) console.error(`Data move ${moved.failed.id} (${moved.failed.name}) failed and was undone: ${moved.failed.error}`);
}
const settings = require('./core/settings.cjs');

// Smooth, GPU-accelerated scrolling everywhere (both can be turned off in Settings → General → Advanced).
if (settings.get('general.smoothScrolling', true)) app.commandLine.appendSwitch('enable-smooth-scrolling');
if (settings.get('general.hardwareAcceleration', true)) app.commandLine.appendSwitch('enable-gpu-rasterization');
else app.disableHardwareAcceleration();

// Single instance: opening a file from Explorer while the app runs sends it to the existing window.
if (!firstInstance) {
  app.exit(0);
} else {
  app.on('second-instance', (_e, argv) => {
    if (links.fromArgv(argv, win.get(), win.bringToFront)) return;
    win.openFromSecondInstance(argv);
  });
}

// The app's own parts that answer the window from the start.
const background = require('./core/app/background.cjs');
const session = require('./core/app/session.cjs');
const updates = require('./core/app/updates.cjs');
const openSave = require('./editors/openSave.cjs');
require('./editors/print.cjs');

app.whenReady().then(() => {
  const getWindow = win.get;
  log('start', app.getVersion(), process.argv.slice(1));
  background.removeStrayShortcuts();
  require('./core/engine/ai.cjs').register({ log, getWindow });
  require('./editors/files.cjs').register({ log, getWindow });
  settings.register();
  require('./editors/history.cjs').register({ log });
  require('./core/connect/google.cjs').register({ log });
  require('./core/account/cloudFiles.cjs').register({ log });
  require('./core/vault/cite.cjs').register({ log });
  require('./core/vault/sources.cjs').register();
  require('./core/vault/library.cjs').register();
  require('./core/vault/figures.cjs').register();
  require('./core/engine/adapter.cjs').register({ getWindow });
  require('./core/engine/turn.cjs').register();
  // (What a Claude Code or Codex run in a project's folder is given: its guidelines, check and hard rules.)
  require('./core/engine/sessionRules.cjs').register();
  // Kea's chats, kept by project (docs/contracts/stage5.md).
  require('./core/chats/index.cjs').register({ getWindow });
  require('./core/engine/ownAi.cjs').register();
  // (Claude Code and Codex sessions: an opt-in feature, Settings → AI & tools → Advanced.)
  require('./sessions/index.cjs').register({ getWindow });
  require('./core/connect/web.cjs').register();
  require('./core/tools/builtin/generate/index.cjs').register();
  require('./core/engine/local.cjs').register({ getWindow });
  require('./editors/fonts.cjs').register();
  require('./editors/media.cjs').register();
  require('./core/tools/server.cjs').register({ getWindow, wakeWindow: () => win.create({ hidden: true }), log });
  require('./core/account/account.cjs').register();
  require('./core/account/hub.cjs').register();
  require('./core/account/keaCloud.cjs').register();
  // The feed of dated items the packs publish into (core/dates): registered before any pack starts.
  require('./core/dates/index.cjs').register();
  require('./core/connect/gcal.cjs').register();
  require('./core/connect/contacts.cjs').register();
  require('./core/account/teamFolders.cjs').register();
  require('./core/governor/usageTally.cjs').register();
  require('./core/connect/mail.cjs').register();
  require('./core/vault/contextShares.cjs').register();
  // Sign-in clients from the Kea account server when this build has none (Kea 0.102.1).
  require('./core/account/oauthClients.cjs').ensure();
  require('./core/connect/servers.cjs').register();
  // (Only the installed Kea opens kea:// links: a development copy never takes them over.)
  if (app.isPackaged) app.setAsDefaultProtocolClient('kea');
  links.register();
  require('./core/account/syncChoice.cjs').register();
  // Triggers and runs sent from other PCs wait for the Pipelines pack: it starts them when it is on.
  require('./core/jobs/pipelineTriggers.cjs').setPaused(true);
  require('./core/account/pipelineRemote.cjs').setPaused(true);
  // Packs (core/packs/loader.cjs, docs/contracts/stage4.md): every pack that is on starts here.
  const packs = require('./core/packs/loader.cjs');
  // (A Kea installed for one pack, "Kea for School": that pack on and its setup first, once: core/app/firstRun.cjs.)
  try {
    const first = require('./core/app/firstRun.cjs').apply({ settings, has: (id) => !!packs.manifestOf(id) });
    if (first) log('first run for', first);
  } catch (e) {
    log('first run', String(e?.message || e));
  }
  packs.start({ getWindow, log, wakeWindow: () => win.create({ hidden: true }) });
  links.wakePacks();
  updates.register();
  // Quizzes were removed in v0.15.0: clear the per-file quiz progress they kept.
  require('fs').rm(require('path').join(app.getPath('userData'), 'study'), { recursive: true, force: true }, () => {});
  require('./editors/present.cjs').register({ log, getWindow });
  require('./core/tools/builtin/search.cjs').register();
  require('./editors/tts.cjs').register();
  require('./editors/speech.cjs').register({ log, getWindow });
  // A call with Claude (docs/contracts/stage19.md): the key and the call button in every window Kea has open.
  require('./core/voice/index.cjs').register({ log, getWindow, wakeWindow: () => win.create({ hidden: true }) });
  require('./editors/models.cjs').register({ log, getWindow });
  require('./editors/engine.cjs').register({ log });
  // Pipelines: Connections (write-only secrets for pipeline steps) and the triggers that run on this PC.
  require('./core/connect/credentials.cjs').register();
  // Connect: the one way a service gets connected, from every Connect button (connectFlow.cjs).
  require('./core/connect/connectFlow.cjs').register();
  // Approvals on the phone, and the social post queue that uses them (2026-12-11).
  require('./core/tools/outbox/approvals/index.cjs').register({ getWindow });
  require('./core/tools/builtin/social/index.cjs').register({ log });
  require('./core/jobs/pipelineTriggers.cjs').register({
    log,
    getWindow,
    wakeWindow: () => win.create({ hidden: true }),
    showWindow: win.show,
    // (A window opened hidden for a run closes again when nothing is running; one the person opened stays.)
    releaseWindow: () => {
      const w = win.get();
      if (w && !w.isDestroyed() && !w.isVisible()) w.destroy();
    },
    onChange: background.applyLoginItem
  });
  // Webhook and Kea form triggers (answered by the Kea account server while this PC is off) and this PC as a runner.
  require('./core/account/pipelineRemote.cjs').register({ log });
  // Business steps: Google Sheets rows, Drive upload, the Kea calendar and named folders (core/tools/builtin/biz.cjs).
  // The Kea browser: hidden tabs the AI opens and works in, signed in as the person (keaBrowser.cjs), and the
  // password store's sync between the person's PCs, encrypted on this one (vaultSync.cjs). docs/contracts/stage15.md.
  require('./core/logins/keaBrowser.cjs').register();
  // Paying: only after the person approved that one purchase, with their own press in Kea's window (checkout.cjs).
  require('./core/logins/checkout.cjs').register({ getWindow });
  // (Never in a hidden worker copy: it has no account of its own to sync with.)
  if (!process.env.KEA_WORKER_JOB) require('./core/logins/vaultSync.cjs').start();
  // The watchdog: a run that has gone quiet is nudged, started again, and only then handed to the person.
  require('./core/engine/watchdog.cjs').main().start();
  // Kea's own web search, for an AI that can't search by itself (Kea 0.186, freeSearch.cjs).
  require('./core/tools/builtin/freeSearch.cjs').register();
  // Spaces (Kea 0.184): Media, Club…, each one folder of its own (spaces.cjs). A move keeps Recent and sidebar chats.
  require('./core/vault/spaces.cjs').register(ipcMain, {
    onMoved: (from, to) => {
      openSave.recentMoved(from, to);
      require('./core/chats/index.cjs').renamed(from, to);
    }
  });
  // The vault (docs/contracts/stage6.md): each project's brief, notes and attached context, about-me, site memory.
  require('./core/vault/index.cjs').register(ipcMain, { getWindow, log });
  // Link cards: what a link or file in the chat's message box is, and its text when the message is sent.
  require('./core/vault/linkCards.cjs').register(ipcMain);
  // The governor, the run log and background jobs (docs/contracts/stage10.md): limits and budgets for background
  // work, what every run did with undo, and the jobs a chat hands off so it can keep talking.
  require('./core/governor/index.cjs').register(ipcMain, { getWindow, log });
  require('./core/runlog/index.cjs').register(ipcMain, { getWindow, log });
  require('./core/jobs/index.cjs').register(ipcMain, { getWindow, log });
  // Research into the vault, the project brain, the daily briefing, playbooks and the outbox (docs/contracts/stage11.md).
  require('./core/brain/index.cjs').register(ipcMain, { getWindow, log });
  // "Take me to …": the list of everything Kea can open, answered with no AI (docs/contracts/stage18.md).
  require('./core/goto/index.cjs').register(ipcMain, { getWindow, log, recent: openSave.recent });
  // Stage 7 (docs/contracts/stage7.md): what each connection may do and spend, the tools the AI builds and saves
  // (tested and run in a sandbox), and the list of what Kea couldn't do.
  require('./core/connect/caps.cjs').register({ getWindow });
  require('./core/tools/saved/index.cjs').register(ipcMain, { getWindow, log });
  require('./core/tools/gaps.cjs').register(ipcMain, { getWindow, log });
  // "Which AI does what" follows the person to their other PCs, in the pipelines folder (Kea 0.155: aiChoices.cjs).
  // (Not in a hidden worker copy of Kea.)
  if (!process.env.KEA_WORKER_JOB) {
    try {
      require('./core/engine/aiChoices.cjs').start();
    } catch (e) {
      console.warn('Which AI sync', e);
    }
  }
  session.register();
  require('./core/app/protocol.cjs').register();

  // Worker mode: a hidden copy that runs one account job for someone else, then quits (a pack's way to start).
  if (process.env.KEA_WORKER_JOB) return void (packs.runMode('worker') || app.quit());
  // Started by Windows at sign-in: stay in the notification area until the user opens Kea.
  if (background.startHidden && background.wanted() && !win.hasPendingOpen()) background.ensureTray();
  else win.create();
  background.applyLoginItem();
  settings.onChange(background.applyLoginItem);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) win.create();
  });
});

app.on('open-file', (e, filePath) => {
  // macOS: file opened from Finder / dock.
  e.preventDefault();
  win.sendOpen([filePath]);
});

// Anything that quits the app (updates, shutdown) must not be blocked by the unsaved-work prompt.
app.on('before-quit', () => {
  win.letClose();
  // Lets the hidden class-site window close too (it normally only hides).
  global.keaQuitting = true;
  // Don't leave a voice talking after Kea closes.
  require('./editors/tts.cjs').stop();
});

app.on('window-all-closed', () => {
  if (process.env.KEA_WORKER_JOB) return;
  if (process.platform !== 'darwin' && !background.wanted()) app.quit();
});
