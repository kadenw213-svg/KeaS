// The pack API, main process: the only core file a pack's main code requires (docs/contracts/stage4.md, section 3).
//
//   const api = require('<…>/electron/core/packs/api.cjs');
//   const ctx = api.pack('school');     // the pack's handle: its data folder, IPC, timers, tools, jobs, dated items…
//   api.settings.get('…');              // a core service
//
// The services below are the whole of the core a pack may use. Each is read when first asked for, so a pack's file
// can take one at its top without starting it early. A service a pack needs that isn't here is added as one line.
'use strict';
const loader = require('./loader.cjs');

/** name → the core module, from electron/core/. */
const SERVICES = {
  // The profile's settings and safely written state files.
  settings: '../settings.cjs',
  stateFile: '../stateFile.cjs',
  themes: '../../themes.json',
  // The theme in use: { id, dark, c }.
  theme: '../app/theme.cjs',
  // The window's side: who may call a handler.
  ipcGuard: '../ipc/ipcGuard.cjs',
  // The Kea account, Kea cloud and sync.
  hub: '../account/hub.cjs',
  // What the account server can do, organizations wherever they are kept, joined servers, shared folders.
  features: '../account/features.cjs',
  orgs: '../account/orgs.cjs',
  servers: '../connect/servers.cjs',
  teamFolders: '../account/teamFolders.cjs',
  pipelineRemote: '../account/pipelineRemote.cjs',
  hubsync: '../account/hubsync.cjs',
  drives: '../account/drives.cjs',
  syncChoice: '../account/syncChoice.cjs',
  ownerauth: '../account/ownerauth.cjs',
  // The AI: engines, routing, single calls.
  claudeRoute: '../engine/claudeRoute.cjs',
  claudeCode: '../engine/claudeCode.cjs',
  claudeCodeEngine: '../engine/claudeCodeEngine.cjs',
  ownRoute: '../engine/ownRoute.cjs',
  ownAgent: '../engine/ownAgent.cjs',
  ownAi: '../engine/ownAi.cjs',
  ownAiProviders: '../engine/ownAiProviders.cjs',
  aiRef: '../engine/aiRef.cjs',
  aiCall: '../engine/aiCall.cjs',
  agentRun: '../engine/agentRun.cjs',
  backend: '../engine/backend.cjs',
  runStops: '../engine/runStops.cjs',
  partialJson: '../engine/partialJson.cjs',
  procTree: '../engine/procTree.cjs',
  // Usage.
  usage: '../governor/usage.cjs',
  usageTally: '../governor/usageTally.cjs',
  // Sites and sign-ins: Kea's browser parts, page reading, safe paths.
  safePaths: '../logins/safePaths.cjs',
  addressMap: '../logins/addressMap.cjs',
  frontPage: '../logins/frontPage.cjs',
  sitePolicy: '../logins/sitePolicy.cjs',
  pageRead: '../logins/pageRead.cjs',
  // The access order (api, connector, page as text, vision) and the one password store.
  ladder: '../logins/ladder.cjs',
  loginsVault: '../logins/vault.cjs',
  // The vault (projects, notes) and where workspaces are kept.
  vault: '../vault/index.cjs',
  spaces: '../vault/spaces.cjs',
  hopFetch: '../logins/hopFetch.cjs',
  adblock: '../logins/adblock.cjs',
  web: '../connect/web.cjs',
  // How a run reads websites when what it runs for says (a pipeline's robots.txt choice and pace).
  webRules: '../logins/webRules.cjs',
  // Notifications and triggers.
  notify: '../jobs/notify.cjs',
  pipelineTriggers: '../jobs/pipelineTriggers.cjs',
  // What the Pipelines pack runs on: the engines there are, the AI the person chose, the run log's figures, the
  // tools' side (what a chat's person typed), a real click on Kea's window, Kea cloud's folder, named places.
  engines: '../engine/adapter.cjs',
  engineChoice: '../engine/engineChoice.cjs',
  runlog: '../runlog/index.cjs',
  tools: '../tools/index.cjs',
  userAction: '../tools/outbox/approvals/userAction.cjs',
  keaCloud: '../account/keaCloud.cjs',
  pipelineFolders: '../vault/pipelineFolders.cjs',
  places: '../tools/builtin/biz.cjs',
  // The feed of dated items (packs publish through their handle; this is for saying one changed).
  dates: '../dates/index.cjs'
};

const api = {
  /** A pack's handle (ctx): the same object its activate(ctx) gets. */
  pack: (id) => loader.handle(String(id)),
  /** Whether a pack is loaded. */
  isOn: (id) => loader.loaded(String(id)),
  /**
   * Ask for something another part offers by name (ctx.provide): the first loaded pack's answer, or undefined when no
   * one offers it. How one pack uses another's without importing its files.
   */
  ask: (name, ...args) => loader.ask(name, ...args),
  askAll: (name, ...args) => loader.askAll(name, ...args)
};
for (const [name, file] of Object.entries(SERVICES)) Object.defineProperty(api, name, { enumerable: true, get: () => require(file) });

module.exports = api;
