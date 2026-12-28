// Google Calendar sync: Kea's calendar (classes, assignments, work, personal events: the same events as the calendar
// link) copied into a calendar named "Kea" in the person's Google Calendar, kept up to date every 15 minutes.
// One way, Kea to Google. It asks Google only for calendar.app.created: Kea can make and change its own "Kea" calendar
// and nothing else in the person's Google Calendar. The connection is its own (google-calendar.bin, encrypted like
// the Drive one), so connecting the calendar never grants Drive and the other way round. Disconnecting removes the
// "Kea" calendar from Google. While Google hasn't reviewed Kea for this scope, only Kea's listed test users get through;
// everyone else is told plainly and can use the calendar link (calendarShare.cjs) instead.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const SCOPE = 'https://www.googleapis.com/auth/calendar.app.created';
const API = 'https://www.googleapis.com/calendar/v3';
const DAY = 864e5;
// (A break doesn't make the person busy.)
const BREAKS_FREE = new Set(['break', 'no_class']);

// ---------- Pure parts (tested in packs/school/test/calendar/gcal.test.mjs) ----------
/** Google's event id for a Kea event: stable, and only the characters Google allows (0-9, a-v). */
const gid = (keaId) => `kea${crypto.createHash('sha1').update(String(keaId)).digest('hex')}`;
const nextDay = (d) => {
  const [y, m, dd] = d.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, dd + 1));
  return t.toISOString().slice(0, 10);
};

// Google's event colours by kind (Kea 0.119): tests red, due work blue, labs green, classes grey, work basil,
// personal yellow, breaks peacock.
const COLOR = {
  exam: '11', final_exam: '11', midterm: '11', quiz: '6', pre_lab_quiz: '6', lab_practical: '11',
  assignment: '9', discussion: '9', peer_review: '9', project: '9', paper: '9', draft: '9', presentation: '9', reading: '9', other_deadline: '9',
  lab: '2', lab_handout: '2', class_session: '8', lecture: '8', recitation: '8', seminar: '8', office_hours: '8',
  work_shift: '10', personal: '5', break: '7', no_class: '7',
};
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/**
 * The event's description as Google Calendar shows it (it allows simple HTML): what it is in bold, when and what it
 * covers, the details, then each link by its name. Without `detail` (an older caller), the plain notes.
 */
function describe(e) {
  const d = e.detail;
  if (!d) return [e.notes, e.url].filter(Boolean).join('\n\n') || undefined;
  const [head, ...rest] = d.lines;
  const parts = [];
  if (head) parts.push(`<b>${esc(head)}</b>`);
  if (rest.length) parts.push(rest.map(esc).join('<br>'));
  if (d.about) parts.push(esc(d.about).replace(/\n/g, '<br>'));
  // (Kea 0.194, owner 2026-12-22: Google is the calendar, and each item still opens in Kea: a page on the Kea account
  // server that hands over to kea://open, since Google Calendar keeps only web links. gcal.openLinks false: none.)
  const open = openLink(e);
  const links = [...(open ? [{ label: 'Open in Kea', url: open }] : []), ...d.links];
  if (links.length) parts.push(links.map((l) => `<a href="${esc(l.url)}">${esc(l.label)}</a>`).join('<br>'));
  parts.push('<i>From Kea</i>');
  return parts.join('<br><br>').slice(0, 7000);
}

// What goes to Google Calendar (Kea 0.166, owner 2026-12-12: "what it displays is completely useless and clutters";
// make it "closer to Kea's calendar in showing what is due and when"):
// - a class's week of readings (weekly_reading, and its "No reading: ..." notes) stays out, as on Kea's own Calendar,
//   where it's never on a day (gcal.readings to keep them);
// - work due at a time is an all-day item on its due day with the time in its title ("BIO101 · Lab 11 Handout · due
//   11:59 PM"), not a half-hour block before midnight (gcal.dueAs 'block' for the block);
// - class-site leftovers come off titles ("Online Quiz 5 (D2L quiz 1470283)").
const DEFAULTS = { readings: false, dueAs: 'day' };
const DEFAULT_ACCOUNT = 'https://kadensdesktop.tailc64e1d.ts.net';
/** The "Open in Kea" address for an item: <Kea account server>/open?i=<item>&d=<its day>. */
function openLink(e) {
  let base = DEFAULT_ACCOUNT;
  try {
    const s = require('../settings.cjs');
    if (s.get('gcal.openLinks', true) === false) return null;
    base = String(s.get('hub.url', '') || process.env.KEA_HUB_URL || DEFAULT_ACCOUNT);
  } catch {}
  const day = e.detail?.day || String(e.start || '').slice(0, 10);
  if (!e.id) return null;
  return `${base.replace(/\/+$/, '')}/open?i=${encodeURIComponent(String(e.id))}${/^\d{4}-\d{2}-\d{2}$/.test(day) ? `&d=${day}` : ''}`;
}
const CLASS_MEETING = new Set(['lecture', 'class_session', 'recitation', 'seminar']);
function options() {
  try {
    const s = require('../settings.cjs');
    return { readings: s.get('gcal.readings', false) === true, dueAs: s.get('gcal.dueAs', 'day') === 'block' ? 'block' : 'day' };
  } catch {
    return DEFAULTS;
  }
}
const tidy = (t) =>
  String(t || '')
    .replace(/\s*\((?:D2L|Brightspace|Canvas)[^)]*\d{4,}[^)]*\)/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
/** The events worth a place in Google Calendar, shaped for it (see above). */
function forGoogle(events, opts = DEFAULTS) {
  const out = [];
  for (const e of events) {
    const d = e.detail;
    if (d && d.type === 'weekly_reading' && !opts.readings) continue;
    let ev = { ...e, title: tidy(e.title) || e.title };
    // A class meeting named only for its topic ("BIO101 · Chapter 54: Community Ecology") says it's a class.
    if (d && CLASS_MEETING.has(d.type) && !/\b(class|lecture|seminar|recitation|office hours|lab)\b/i.test(ev.title)) ev.title = ev.title.replace(/^([^·]+ · )?/, (m) => `${m}Class: `);
    if (d?.due && d.day && opts.dueAs !== 'block') {
      const { start, end, ...rest } = ev;
      ev = { ...rest, allDay: true, start: d.day, title: `${ev.title} · due ${d.due}` };
    }
    out.push(ev);
  }
  return out;
}

/** A calendar-link event (calendarShare.cjs toEvent) as a Google Calendar event. */
function toGoogle(e, timeZone = 'UTC') {
  const description = describe(e);
  const colorId = COLOR[e.detail?.type];
  const base = { id: gid(e.id), summary: e.title, status: 'confirmed', ...(e.location ? { location: e.location } : {}), ...(description ? { description } : {}), ...(colorId ? { colorId } : {}), ...(e.detail?.links?.[0] ? { source: { title: e.detail.links[0].label, url: e.detail.links[0].url } } : {}), ...(e.detail && BREAKS_FREE.has(e.detail.type) ? { transparency: 'transparent' } : {}), extendedProperties: { private: { kea: String(e.id) } }, reminders: { useDefault: false } };
  if (e.allDay) return { ...base, start: { date: e.start }, end: { date: nextDay(e.end && e.end > e.start ? e.end : e.start) } };
  const end = e.end && Date.parse(e.end) > Date.parse(e.start) ? e.end : new Date(Date.parse(e.start) + 30 * 60e3).toISOString().replace(/\.\d{3}Z$/, 'Z');
  return { ...base, start: { dateTime: e.start, timeZone }, end: { dateTime: end, timeZone } };
}

const hashOf = (g) => crypto.createHash('sha1').update(JSON.stringify(g)).digest('hex').slice(0, 16);

/**
 * What to send: `state` is { [googleId]: hash } from the last sync. Returns { upserts: [googleEvent], deletes:
 * [googleId], next } where `next` is the state once all of it went through.
 */
function diff(state, events, timeZone, opts = DEFAULTS) {
  const next = {};
  const upserts = [];
  for (const e of forGoogle(events, opts)) {
    const g = toGoogle(e, timeZone);
    const h = hashOf(g);
    next[g.id] = h;
    if (state[g.id] !== h) upserts.push(g);
  }
  const deletes = Object.keys(state).filter((id) => !(id in next));
  return { upserts, deletes, next };
}

// ---------- The connection and the sync (Electron) ----------
let session = null; // { clientId, refresh_token, access_token, expires_at, calendarId, email }
let syncState = null; // { events: { [googleId]: hash }, lastSync, count, error }
const dir = () => require('electron').app.getPath('userData');
const tokenFile = () => path.join(dir(), 'google-calendar.bin');
const stateFile = () => path.join(dir(), 'google-calendar-sync.json');

function loadSession() {
  if (session) return session;
  const { safeStorage } = require('electron');
  try {
    const raw = fs.readFileSync(tokenFile());
    session = JSON.parse(safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(raw) : raw.toString('utf8'));
  } catch {
    session = null;
  }
  return session;
}
function saveSession(s) {
  const { safeStorage } = require('electron');
  session = s;
  if (!s) return fs.rmSync(tokenFile(), { force: true });
  const json = JSON.stringify(s);
  fs.writeFileSync(tokenFile(), safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(json) : Buffer.from(json));
}
function loadState() {
  if (syncState) return syncState;
  try {
    syncState = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
  } catch {
    syncState = { events: {}, lastSync: null, count: 0, error: null };
  }
  return syncState;
}
function saveState(s) {
  syncState = s;
  try {
    fs.writeFileSync(stateFile(), JSON.stringify(s));
  } catch {}
}

async function call(method, url, body) {
  const google = require('./google.cjs');
  const { net } = require('electron');
  let s = loadSession();
  if (!s?.refresh_token) throw Object.assign(new Error('Connect Google Calendar first.'), { code: 'NO_ACCOUNT' });
  try {
    const r = await google.refreshed(s);
    if (r.access_token !== s.access_token) saveSession((s = { ...s, ...r }));
  } catch (err) {
    if (/invalid_grant|expired|revoked/i.test(String(err.message))) {
      saveSession(null);
      throw Object.assign(new Error('Your Google Calendar connection ended. Connect it again.'), { code: 'NO_ACCOUNT' });
    }
    throw err;
  }
  const res = await net.fetch(url.startsWith('http') ? url : API + url, { method, headers: { Authorization: `Bearer ${s.access_token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  if (res.status === 204) return null;
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw require('./google.cjs').googleError('Google Calendar', j.error?.message, res.status);
  return j;
}

const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

const DESCRIPTION = 'Your Kea calendar: classes, assignments, work and personal events. Kea keeps it up to date; changes made here are replaced.';
/**
 * Which of the "Kea" calendars Kea made to keep, from Google's calendar list: every PC keeps the same one (the lowest
 * id), so a second PC that connects joins the first one's calendar, and the extras go. (Before 0.166 each PC made its
 * own, and every event showed twice.)
 */
function pickCalendar(list) {
  const ours = (list || []).filter((c) => c && c.summary === 'Kea' && c.description === DESCRIPTION && /owner|writer/.test(String(c.accessRole || 'owner'))).map((c) => c.id).sort();
  return { keep: ours[0] || null, extra: ours.slice(1) };
}

/** The "Kea" calendar in the person's Google Calendar (made the first time, or again if they deleted it). */
async function ensureCalendar() {
  const s = loadSession();
  // (One "Kea" calendar for all the person's PCs: see pickCalendar. If Google won't list calendars, as before.)
  try {
    const list = await call('GET', '/users/me/calendarList?minAccessRole=writer&maxResults=250');
    const { keep, extra } = pickCalendar(list?.items);
    if (keep) {
      for (const id of extra) await call('DELETE', `/calendars/${encodeURIComponent(id)}`).catch(() => {});
      if (keep !== s.calendarId) {
        saveSession({ ...loadSession(), calendarId: keep });
        saveState({ events: {}, lastSync: null, count: 0, error: null });
      }
      return keep;
    }
  } catch (err) {
    if (err.code === 'NO_ACCOUNT') throw err;
  }
  if (s.calendarId) {
    try {
      await call('GET', `/calendars/${encodeURIComponent(s.calendarId)}`);
      return s.calendarId;
    } catch (err) {
      if (err.status !== 404 && err.status !== 410) throw err;
    }
  }
  const c = await call('POST', '/calendars', { summary: 'Kea', description: DESCRIPTION, timeZone: timeZone() });
  saveSession({ ...loadSession(), calendarId: c.id });
  saveState({ events: {}, lastSync: null, count: 0, error: null });
  return c.id;
}

let running = null;
/** Bring the "Kea" calendar up to date with Kea's calendar (only what changed). */
function sync() {
  if (running) return running;
  running = (async () => {
    if (!loadSession()?.refresh_token) return status();
    const st = loadState();
    try {
      const cal = encodeURIComponent(await ensureCalendar());
      // (Kea's calendar is a pack's: without it there is nothing to copy, and what is in Google stays.)
      const list = await require('../packs/loader.cjs').ask('calendar.events');
      if (!list) return status();
      const d = diff(loadState().events, list, timeZone(), options());
      const done = { ...loadState().events };
      // (Bounded per run so a first sync of thousands of events spreads over a few runs instead of hitting Google's limits.)
      for (const g of d.upserts.slice(0, 400)) {
        try {
          await call('PUT', `/calendars/${cal}/events/${g.id}`, g);
        } catch (err) {
          if (err.status !== 404) throw err;
          await call('POST', `/calendars/${cal}/events`, g);
        }
        done[g.id] = d.next[g.id];
      }
      for (const id of d.deletes.slice(0, 400)) {
        await call('DELETE', `/calendars/${cal}/events/${id}`).catch((err) => {
          if (err.status !== 404 && err.status !== 410) throw err;
        });
        delete done[id];
      }
      saveState({ events: done, lastSync: new Date().toISOString(), count: Object.keys(done).length, error: null });
    } catch (err) {
      saveState({ ...st, error: err.code === 'NO_ACCOUNT' ? err.message : `Kea couldn’t update Google Calendar: ${err.message}` });
    }
    return status();
  })().finally(() => (running = null));
  return running;
}

function status() {
  const s = loadSession();
  const st = loadState();
  return { connected: !!s?.refresh_token, email: s?.email || null, lastSync: st.lastSync, count: st.count || 0, error: st.error || null };
}

async function connect() {
  const google = require('./google.cjs');
  const t = await google.authorize([SCOPE]);
  saveSession({ ...t, email: google.signedInEmail?.() || null });
  schedule();
  return sync();
}

/** Disconnect: the "Kea" calendar is removed from Google (it would only go out of date) and access is revoked. */
async function disconnect() {
  const s = loadSession();
  if (s?.calendarId) await call('DELETE', `/calendars/${encodeURIComponent(s.calendarId)}`).catch(() => {});
  if (s?.refresh_token) require('electron').net.fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(s.refresh_token)}`, { method: 'POST' }).catch(() => {});
  saveSession(null);
  saveState({ events: {}, lastSync: null, count: 0, error: null });
  schedule();
  return status();
}

let timer = null;
function schedule() {
  clearInterval(timer);
  timer = null;
  if (!loadSession()?.refresh_token) return;
  timer = setInterval(() => sync().catch(() => {}), 15 * 60_000);
  timer.unref?.();
}

function register() {
  const { ipcMain } = require('electron');
  const { handleApp } = require('../ipc/ipcGuard.cjs');
  const wrap = (fn) => async () => {
    try {
      return await fn();
    } catch (err) {
      throw new Error(`${err.code ? `[${err.code}] ` : ''}${err.message || err}`);
    }
  };
  handleApp(ipcMain, 'gcal:status', () => status());
  handleApp(ipcMain, 'gcal:connect', wrap(connect));
  handleApp(ipcMain, 'gcal:disconnect', wrap(disconnect));
  handleApp(ipcMain, 'gcal:sync', wrap(sync));
  schedule();
  if (loadSession()?.refresh_token) setTimeout(() => sync().catch(() => {}), 30_000).unref?.();
}

module.exports = {
  openLink, register, sync, status, _test: { gid, toGoogle, diff, forGoogle, pickCalendar, tidy } };
