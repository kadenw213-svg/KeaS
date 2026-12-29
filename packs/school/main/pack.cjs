// The School pack's main entry (docs/contracts/stage4.md, section 3). Everything School does in the main process
// starts here when the pack is on, and stops when it is turned off.
'use strict';

module.exports = {
  activate(ctx) {
    const settings = require('../../../electron/core/packs/api.cjs').settings;
    // Kea classes (a class code), study sets, leaderboards and class sessions on the calendar.
    require('./hubClasses.cjs').register();
    // The Kea account's notifications (a list in the account panel, and Windows notifications).
    const notes = require('./hubNotes.cjs');
    notes.register();
    // The calendar's copy for Google, Apple and Outlook.
    const share = require('./calendarShare.cjs');
    share.register();
    // Classes, class sites, scans, study and the calendar.
    const school = require('./index.cjs');
    school.register();
    // The class sync (site adapters over the core's access order) and each class's notes in the vault.
    require('./sync/live.cjs').register(ctx);

    // A hidden copy of Kea that runs one account job for someone else, then quits (worker.cjs).
    ctx.modes.add('worker', () => require('./worker.cjs').run());

    // What the core asks a pack for.
    ctx.provide('account.seen', (latest) => notes.seen(latest));
    ctx.provide('calendar.items', (q) => share.calendarItems(q));
    ctx.provide('calendar.events', () => share.events());
    ctx.provide('sync.target', () => require('./cloud.cjs').target());
    ctx.provide('sync.driveChanged', () => school.driveChanged());
    ctx.provide('drives.workerRoot', () => {
      const remote = require('./remote.cjs');
      return remote.active() ? remote.syncRoot() : null;
    });
    ctx.provide('study.dir', () => {
      const profiles = require('./profiles.cjs');
      return require('path').join(profiles.paths(profiles.home()).dir, 'study');
    });
    ctx.provide('addressMap.dir', () => require('./profiles.cjs').paths().dir);
    // (Kea stays running for the class checks while they're on and a class site is set up; the words are the tray's.)
    ctx.provide('background.wanted', () => (settings.get('scholar.background', true) !== false && require('./browser.cjs').schoolInfo().home ? 'checking your classes' : ''));
    // (An update isn't installed in the middle of a scan.)
    ctx.provide('busy', () => !!require('./runner.cjs').status().running);

    // ("Take me to my school site", typed or said to the AI: each class site is a place to go, and it opens in Kea's
    // own window, signed in. electron/core/goto, docs/contracts/stage18.md.)
    const eachSite = (fn) => {
      const profiles = require('./profiles.cjs');
      return profiles.ids().map((ws) => profiles.within(ws, () => fn(require('./browser.cjs'))));
    };
    ctx.provide('goto.places', () =>
      eachSite((b) => b.schoolInfo())
        .filter((s) => s.home)
        .map((s) => ({ title: 'School: Class site', names: ['College site', 'University site', 'Course site', 'Student portal', ...(s.platform === 'd2l' ? ['D2L', 'Brightspace'] : s.platform === 'canvas' ? ['Canvas'] : [])], also: 'school class classes courses', hint: s.host, url: s.home }))
    );
    ctx.provide('goto.show', async (url) => {
      const profiles = require('./profiles.cjs');
      const ws = profiles.ids().find((x) => profiles.within(x, () => require('./browser.cjs').isClassSite(url)));
      return ws ? !!(await profiles.within(ws, () => require('./browser.cjs').show(url))) : false;
    });

    // The calendar's items, for every pack's dated items in one feed (contract section 6).
    ctx.dates.provide(async ({ from, to }) => {
      const items = (await share.calendarItems({ from, to })) || [];
      // (The person's own events are on the calendar too; their pack publishes those.)
      return items
        .filter((it) => it.type !== 'personal')
        .map((it) => ({
          id: String(it.id),
          kind: String(it.type || 'due'),
          title: String(it.title || ''),
          start: it.start ? `${it.date}T${it.start}` : String(it.date || ''),
          ...(it.end ? { end: `${it.dateEnd || it.date}T${it.end}` } : it.dateEnd ? { end: String(it.dateEnd) } : {}),
          allDay: !it.start,
          group: String(it.courseCode || ''),
          done: !!it.done,
          open: { place: 'calendar', args: { item: String(it.id), day: String(it.date || '') } }
        }));
    });
  },
  deactivate() {
    // (Scans in the middle of running are stopped; they pick up again when School is back on.)
    try {
      require('./runner.cjs').shutdown();
    } catch {}
  }
};
