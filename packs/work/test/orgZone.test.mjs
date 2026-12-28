// An organization made without a time zone gets the one its owner's PC is set to, never a built-in place: its shifts,
// days and pay periods are all read in the organization's zone, so a wrong one puts every shift at the wrong hour.
// (Kea's own form always sent the PC's zone; anything else that made one got America/Denver.)
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// This test's computer is in New York, whatever the one running it is set to. (Node re-reads TZ when it is set.)
process.env.TZ = 'America/New_York';
const { createHost, tmp, ok } = await import('./hostHelpers.mjs');

const dir = tmp('kea-work-zone-');
const T = Date.UTC(2027, 0, 4, 15);
const host = await createHost({ dir, now: () => T });
const owner = { id: 'kea-zone-1', name: 'Ola Owner', email: 'ola@example.org' };
after(async () => { await host.close?.(); fs.rmSync(dir, { recursive: true, force: true }); });

const orgOf = async (id) => ok(await host.callLocal(id, 'GET', `/v1/orgs/${id}`)).org;

test('this computer is in New York for the test', () => {
  assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone, 'America/New_York');
});

test('an organization made without a zone is in the zone of the PC it is made on', async () => {
  const made = await host.createOrg(owner, { name: 'Harbor Cafe' });
  assert.equal((await orgOf(made.id)).tz, 'America/New_York');
  // A 9:00 to 17:00 shift is 9:00 where the organization is: 14:00 UTC in January, not 16:00 (9:00 in Denver).
  const O = (p) => `/v1/orgs/${made.id}${p}`;
  const pos = ok(await host.callLocal(made.id, 'POST', O('/positions'), { name: 'Barista' }), 201).position;
  const sched = ok(await host.callLocal(made.id, 'POST', O('/schedules'), { periodStart: '2027-01-04', periodEnd: '2027-01-31' }), 201).schedule;
  const shift = ok(await host.callLocal(made.id, 'POST', O('/shifts'), { scheduleId: sched.id, positionId: pos.id, date: '2027-01-05', start: '09:00', end: '17:00' }), 201).shift;
  assert.deepEqual([shift.start, shift.end], ['2027-01-05T14:00:00.000Z', '2027-01-05T22:00:00.000Z']);
});

test('a zone that is given is kept, and so is one an organization already has', async () => {
  const made = await host.createOrg({ ...owner, id: 'kea-zone-2' }, { name: 'Canyon Pool', tz: 'America/Denver', state: 'CO' });
  assert.equal((await orgOf(made.id)).tz, 'America/Denver');
  // Saving other settings doesn't move it to this PC's zone.
  ok(await host.callLocal(made.id, 'POST', `/v1/orgs/${made.id}`, { name: 'Canyon Pool and Spa' }));
  const o = await orgOf(made.id);
  assert.deepEqual([o.name, o.tz], ['Canyon Pool and Spa', 'America/Denver']);
});
