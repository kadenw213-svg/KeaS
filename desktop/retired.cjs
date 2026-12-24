// KeaS is now part of Kea. Organizations are set up in Kea itself (Work → Set up an organization): the organization
// and its payroll live on the owner's computer, and staff reach it from Kea or their phone. This is the notice KeaS
// shows about it: once when this version first opens (and again from the tray), never in the way of a running server.
'use strict';

const KEA_URL = 'https://github.com/kadenw213-svg/kea/releases/latest';
const NOTICE = {
  title: 'KeaS is now part of Kea',
  message: 'KeaS is now part of Kea.',
  detail: [
    'Organizations are now set up in Kea itself: open Kea, choose Work, then Set up an organization. Your schedules, time clock, pay codes and payroll run on your own computer as before, and your staff reach them from Kea or their phone.',
    'This is the last version of KeaS. It keeps running, but it gets no more updates, and newer versions of Kea don’t connect to a KeaS server.',
    'Nothing moves by itself: set your organization up in Kea, give your staff the new join code, and keep this server until you no longer need its records.',
  ].join('\n\n'),
  buttons: ['Get Kea', 'Close'],
  url: KEA_URL,
};

/** True when this version hasn't shown the notice yet. `config.retiredNotice` is the version that showed it. */
const shouldShow = (config, version) => !!version && (config?.retiredNotice ?? null) !== version;

/**
 * Shows the notice. `deps`: { dialog, shell, getConfig, setConfig, version, win }. Marks it shown first, so a crash
 * or a closed dialog never brings it back on every start. Answers 'kea' when the person chose Get Kea.
 */
async function show(deps, { force = false } = {}) {
  if (!force && !shouldShow(deps.getConfig(), deps.version)) return null;
  deps.setConfig({ retiredNotice: deps.version });
  const opts = { type: 'info', title: NOTICE.title, message: NOTICE.message, detail: NOTICE.detail, buttons: NOTICE.buttons, defaultId: 0, cancelId: 1, noLink: true };
  const r = await (deps.win ? deps.dialog.showMessageBox(deps.win, opts) : deps.dialog.showMessageBox(opts));
  if (r.response !== 0) return 'closed';
  await deps.shell.openExternal(NOTICE.url);
  return 'kea';
}

module.exports = { NOTICE, KEA_URL, shouldShow, show };
