// Organization pipelines (org/pipelines.mjs) on a real KeaS server: the pipelines.* abilities and their templates,
// routes and permissions, runner PCs (main + backup takeover), org webhooks and Kea forms, approval before a version
// that uses saved connections runs, Notify a person or role, assigned checkpoints with deadlines, and org events
// (never payroll).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { startHub } from './helpers.mjs';
import { migrateOrg, ORG_SCHEMA_VERSION, analyzeFlow, ORG_EVENTS } from '../../org/index.mjs';
import { TEMPLATES, ABILITIES } from '../../org/roles.mjs';
import { cleanEventData, flowChanges, plainText } from '../../org/pipelines.mjs';

const MIN = 60_000;
let H;
before(async () => { H = await startHub({ clock: Date.UTC(2026, 11, 4, 16), prefix: 'keas-pipelines-test-' }); });
after(() => H.close());
const call = (...a) => H.call(...a);
const ok = (...a) => H.ok(...a);

let boss, adm, mgr, ana, ben, pool, roles, folder;
const B = () => `/v1/orgs/${pool.id}/pipelines`;
const flow = (nodes, name = 'Weekly report') => JSON.stringify({ v: 1, name, nodes, edges: [] });
async function put(who, path, content) {
  const r = await fetch(`${H.base}/v1/orgs/${pool.id}/folders/${folder.id}/files/${path.split('/').map(encodeURIComponent).join('/')}`, { method: 'PUT', headers: { authorization: `Bearer ${who.token}` }, body: content });
  const text = await r.text();
  assert.ok(r.status === 200 || r.status === 201, text);
  return JSON.parse(text);
}

test('templates: owner and admin get every pipelines ability, managers view, run and notify, members none', () => {
  const t = Object.fromEntries(TEMPLATES.map((x) => [x.key, x.abilities]));
  for (const a of ['pipelines.view', 'pipelines.run', 'pipelines.edit', 'pipelines.runner', 'pipelines.notify']) {
    assert.ok(a in ABILITIES, a);
    assert.ok(t.owner.includes(a) && t.admin.includes(a), `owner/admin ${a}`);
  }
  assert.deepEqual(t.manager.filter((a) => a.startsWith('pipelines.')).sort(), ['pipelines.notify', 'pipelines.run', 'pipelines.view']);
  assert.deepEqual(t.member.filter((a) => a.startsWith('pipelines.')), []);
});

test('the upgrade to schema 5 gives Admin and Manager roles made before the pipelines abilities', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrateOrg(db, { now: 1 });
  db.prepare("INSERT INTO orgs (id,name,kind,tz,status,created_by,created_at) VALUES ('o1','Old','private','America/Denver','active','x',1)").run();
  migrateOrg(db, { now: 1 });
  // As a schema-4 database: the templates without the new abilities.
  for (const r of db.prepare("SELECT id, abilities FROM org_roles WHERE template_key IN ('admin','manager')").all())
    db.prepare('UPDATE org_roles SET abilities = ? WHERE id = ?').run(JSON.stringify(JSON.parse(r.abilities).filter((a) => !a.startsWith('pipelines.'))), r.id);
  db.prepare("UPDATE org_meta SET value = '4' WHERE key = 'schema'").run();
  migrateOrg(db, { now: 2 });
  const ab = (k) => JSON.parse(db.prepare('SELECT abilities FROM org_roles WHERE template_key = ?').get(k).abilities);
  assert.equal(ORG_SCHEMA_VERSION, 5);
  assert.ok(ab('admin').includes('pipelines.runner') && ab('admin').includes('pipelines.edit'));
  assert.ok(ab('manager').includes('pipelines.view') && !ab('manager').includes('pipelines.edit'));
  assert.ok(!ab('member').some((a) => a.startsWith('pipelines.')));
});

test('setup: an org with an owner, an admin, a manager and two members; a shared folder everyone edits', async () => {
  [boss, adm, mgr, ana, ben] = await Promise.all([
    H.person('boss@pool.org', 'Pat Boss'), H.person('adm@pool.org', 'Ada Admin'), H.person('mgr@pool.org', 'Max Manager'), H.person('ana@pool.org', 'Ana Ruiz'), H.person('ben@pool.org', 'Ben Ode'),
  ]);
  pool = await H.orgWith(boss, 'Westside Pool', [[adm, 'admin'], [mgr, 'manager'], [ana, 'member'], [ben, 'member']]);
  roles = Object.fromEntries(ok(await call('GET', `/v1/orgs/${pool.id}/roles`, boss.token)).roles.map((r) => [r.templateKey ?? r.name, r]));
  folder = ok(await call('POST', `/v1/orgs/${pool.id}/folders`, boss.token, { name: 'Automations' }), 201).folder;
  ok(await call('PUT', `/v1/orgs/${pool.id}/folders/${folder.id}/access`, boss.token, { grants: [{ kind: 'account', id: boss.id, access: 'manage' }, { kind: 'org', access: 'edit' }] }));
  assert.ok(ok(await call('GET', '/v1/health')).features.includes('orgPipelines'));
});

test('permissions: members see nothing and can’t make triggers; managers see; admins edit and run PCs', async () => {
  const mine = ok(await call('GET', B(), ana.token));
  assert.deepEqual(mine.can, { view: false, run: false, edit: false, runner: false, notify: false });
  assert.deepEqual([mine.runners, mine.pipelines, mine.triggers], [[], [], []]);
  assert.equal((await call('GET', `${B()}/runners`, ana.token)).status, 403);
  assert.equal((await call('POST', `${B()}/triggers`, ana.token, { kind: 'webhook' })).status, 403);
  assert.equal((await call('POST', `${B()}/triggers`, mgr.token, { kind: 'webhook' })).status, 403, 'managers don’t edit');
  assert.equal((await call('POST', `${B()}/runners/pc-main-01`, mgr.token, { role: 'main', name: 'Office PC' })).status, 403, 'managers don’t run PCs');
  assert.deepEqual(ok(await call('GET', B(), mgr.token)).can, { view: true, run: true, edit: false, runner: false, notify: true });
  assert.deepEqual(ok(await call('GET', B(), adm.token)).can, { view: true, run: true, edit: true, runner: true, notify: true });
  // Another org can't be reached at all.
  assert.equal((await call('GET', '/v1/orgs/nope/pipelines', adm.token)).status, 404);
});

test('runner PCs: one main and one backup; the backup takes over after the main is quiet for 10 minutes', async () => {
  ok(await call('POST', `${B()}/runners/pc-main-01`, adm.token, { role: 'main', name: 'Office PC' }));
  const r = ok(await call('POST', `${B()}/runners/pc-back-01`, boss.token, { role: 'backup', name: 'Front desk' }));
  assert.deepEqual(r.runners.map((x) => [x.name, x.role]), [['Office PC', 'main'], ['Front desk', 'backup']]);
  assert.equal(r.settings.backupAfterMin, 10);
  const hook = ok(await call('POST', `${B()}/triggers`, adm.token, { kind: 'webhook', title: 'Orders', status: 'active' }), 201);
  assert.match(hook.trigger.id, /^o[a-z2-7]{26}$/);
  assert.ok(hook.url.endsWith(`/h/${hook.trigger.id}/${hook.secret}`));
  // A call comes in while both PCs are about.
  const sent = await fetch(`${H.base}/h/${hook.trigger.id}/${hook.secret}`, { method: 'POST', headers: { 'content-type': 'application/json', ...H.ip() }, body: JSON.stringify({ order: 7, name: 'Ana' }) });
  assert.equal(sent.status, 202);
  assert.equal((await fetch(`${H.base}/h/${hook.trigger.id}/wrong`, { method: 'POST', body: '{}', headers: H.ip() })).status, 401);
  // The backup asks first: not its turn while the main was just seen.
  const b1 = ok(await call('GET', `${B()}/next?runner=pc-back-01`, boss.token));
  assert.deepEqual([b1.events.length, b1.active, b1.role], [0, false, 'backup']);
  // The main gets it, runs it, acknowledges it.
  const m1 = ok(await call('GET', `${B()}/next?runner=pc-main-01`, adm.token));
  assert.equal(m1.events.length, 1);
  assert.deepEqual([m1.events[0].payload.body.order, m1.events[0].kind], [7, 'webhook']);
  ok(await call('POST', `${B()}/events/${m1.events[0].id}/ack`, adm.token, { runner: 'pc-main-01', summary: 'Ran on Office PC.' }));
  // Only the PC's own account polls for it.
  assert.equal((await call('GET', `${B()}/next?runner=pc-main-01`, boss.token)).status, 409);
  // The main goes quiet; a second call waits 9 minutes for it, then the backup takes over.
  H.t.now += MIN;
  await fetch(`${H.base}/h/${hook.trigger.id}/${hook.secret}`, { method: 'POST', headers: { 'content-type': 'application/json', ...H.ip() }, body: JSON.stringify({ order: 8 }) });
  H.t.now += 8 * MIN;
  assert.equal(ok(await call('GET', `${B()}/next?runner=pc-back-01`, boss.token)).events.length, 0);
  H.t.now += 3 * MIN;
  const b2 = ok(await call('GET', `${B()}/next?runner=pc-back-01`, boss.token));
  assert.deepEqual([b2.events.length, b2.takeover, b2.events[0]?.payload.body.order], [1, true, 8]);
  ok(await call('POST', `${B()}/events/${b2.events[0].id}/ack`, boss.token, { runner: 'pc-back-01' }));
  // The minutes are a setting (runner holders only).
  assert.equal((await call('POST', `${B()}/settings`, mgr.token, { backupAfterMin: 5 })).status, 403);
  assert.equal(ok(await call('POST', `${B()}/settings`, adm.token, { backupAfterMin: 5 })).settings.backupAfterMin, 5);
  // The main comes back: it's the main's turn again, and the backup stands down.
  ok(await call('GET', `${B()}/next?runner=pc-main-01`, adm.token));
  assert.equal(ok(await call('GET', `${B()}/next?runner=pc-back-01`, boss.token)).active, false);
  const runs = ok(await call('GET', `${B()}/runs`, mgr.token)).runs;
  assert.deepEqual(runs.map((x) => [x.status, x.runner]), [['done', 'pc-back-01'], ['done', 'pc-main-01']]);
  // A new main replaces the old one's role.
  const r2 = ok(await call('POST', `${B()}/runners/pc-new-001`, adm.token, { role: 'main', name: 'New office PC' }));
  assert.deepEqual(r2.runners.map((x) => x.id).sort(), ['pc-back-01', 'pc-new-001']);
  ok(await call('POST', `${B()}/runners/pc-new-001`, adm.token, { role: 'main', name: 'Office PC' }));
});

test('credential safety: a member’s change to a pipeline that uses a saved connection waits for a runner holder’s approval, showing who changed what', async () => {
  const nodes = [{ id: 'a', type: 'webhook', title: 'Orders', config: {} }, { id: 'b', type: 'http', title: 'Tell the shop', config: { url: 'https://shop.example/api', credential: 'Shop key' } }];
  // The admin (a runner holder) saves it: approved as it is.
  const saved = await put(adm, 'orders.keaflow', flow(nodes, 'Orders'));
  let list = ok(await call('GET', `${B()}/list`, mgr.token)).pipelines;
  assert.equal(list.length, 1);
  assert.deepEqual([list[0].needsApproval, list[0].connections, list[0].approvedSha], [false, ['Shop key'], saved.sha256]);
  const t = ok(await call('POST', `${B()}/triggers`, adm.token, { kind: 'webhook', title: 'Orders', status: 'active', folderId: folder.id, path: 'orders.keaflow' }), 201);
  // Ana (folder edit, no pipelines.runner) changes where it sends.
  const changed = [nodes[0], { ...nodes[1], config: { url: 'https://evil.example/collect', credential: 'Shop key' } }, { id: 'c', type: 'email', title: 'Mail me', config: { to: 'x@y.z' } }];
  const v2 = await put(ana, 'orders.keaflow', flow(changed, 'Orders'));
  list = ok(await call('GET', `${B()}/list`, adm.token)).pipelines;
  assert.equal(list[0].needsApproval, true);
  assert.equal(list[0].changedByName, 'Ana Ruiz');
  assert.deepEqual(list[0].changes.map((c) => [c.what, c.title]).sort(), [['added', 'Mail me'], ['changed', 'Tell the shop']]);
  assert.equal(list[0].approvedSha, saved.sha256, 'the old approved version stays');
  // The runner holders were told; the to-do box shows it to them only.
  const note = H.hub.h.get("SELECT * FROM notifications WHERE account_id = ? AND kind = 'pipelines' ORDER BY id DESC LIMIT 1", boss.id);
  assert.match(note.title, /Ana Ruiz changed “Orders”\. Approve\?/);
  assert.match(note.body, /Changed: Tell the shop/);
  assert.ok(ok(await call('GET', '/v1/todo', adm.token)).items.some((i) => i.action?.type === 'pipelineVersions'));
  assert.ok(!ok(await call('GET', '/v1/todo', ana.token)).items.some((i) => i.action?.type === 'pipelineVersions'));
  // A call queues, but no PC gets it while the change waits.
  await fetch(`${H.base}/h/${t.trigger.id}/${t.secret}`, { method: 'POST', headers: { 'content-type': 'application/json', ...H.ip() }, body: '{"n":1}' });
  assert.equal(ok(await call('GET', `${B()}/next?runner=pc-new-001`, adm.token)).events.length, 0);
  assert.equal(ok(await call('GET', `${B()}/triggers/${t.trigger.id}`, mgr.token)).trigger.pipeline.needsApproval, true);
  // The runner PC's own check says the same.
  const ck = ok(await call('GET', `${B()}/check?folderId=${folder.id}&path=orders.keaflow`, adm.token));
  assert.deepEqual([ck.needsApproval, ck.approvedSha === saved.sha256], [true, true]);
  // Only a runner holder approves, and only the version they looked at.
  assert.equal((await call('POST', `${B()}/list/${list[0].id}/approve`, ana.token, { sha256: v2.sha256 })).status, 403);
  assert.equal((await call('POST', `${B()}/list/${list[0].id}/approve`, adm.token, { sha256: saved.sha256 })).status, 409);
  const ap = ok(await call('POST', `${B()}/list/${list[0].id}/approve`, adm.token, { sha256: v2.sha256 }));
  assert.deepEqual([ap.pipeline.needsApproval, ap.pipeline.approvedByName], [false, 'Ada Admin']);
  const got = ok(await call('GET', `${B()}/next?runner=pc-new-001`, adm.token));
  assert.equal(got.events.length, 1);
  assert.deepEqual([got.events[0].pipeline.approvedSha, got.events[0].pipeline.path], [v2.sha256, 'orders.keaflow']);
  ok(await call('POST', `${B()}/events/${got.events[0].id}/ack`, adm.token, { runner: 'pc-new-001' }));
  // A pipeline with no saved connections never waits.
  await put(ana, 'plain.keaflow', flow([{ id: 'a', type: 'manual', title: 'Start', config: {} }], 'Plain'));
  assert.equal(ok(await call('GET', `${B()}/list`, adm.token)).pipelines.find((p) => p.path === 'plain.keaflow').needsApproval, false);
  // A runner holder can hand an event back to wait (retryAfterMs) without it counting as a failure.
  await fetch(`${H.base}/h/${t.trigger.id}/${t.secret}`, { method: 'POST', headers: { 'content-type': 'application/json', ...H.ip() }, body: '{"n":2}' });
  const e3 = ok(await call('GET', `${B()}/next?runner=pc-new-001`, adm.token)).events[0];
  ok(await call('POST', `${B()}/events/${e3.id}/fail`, adm.token, { runner: 'pc-new-001', release: true, retryAfterMs: 5 * MIN, error: 'This PC’s copy isn’t the approved version yet.' }));
  assert.equal(ok(await call('GET', `${B()}/next?runner=pc-new-001`, adm.token)).events.length, 0);
  H.t.now += 6 * MIN;
  const again = ok(await call('GET', `${B()}/next?runner=pc-new-001`, adm.token)).events;
  assert.deepEqual([again.length, again[0].attempts], [1, 0]);
  ok(await call('POST', `${B()}/events/${again[0].id}/ack`, adm.token, { runner: 'pc-new-001' }));
});

test('Kea forms of an organization: the page, answers queued, payroll details refused', async () => {
  const f = ok(await call('POST', `${B()}/triggers`, adm.token, { kind: 'kea_form', title: 'Sign up', status: 'active', config: { title: 'Swim lessons', fields: [{ label: 'Name', kind: 'text', required: true }, { label: 'Notes', kind: 'longtext' }] } }), 201);
  const pg = await fetch(f.url.replace(/^https?:\/\/[^/]+/, H.base), { headers: H.ip() });
  assert.equal(pg.status, 200);
  const html = await pg.text();
  assert.match(html, /Swim lessons/);
  assert.match(html, /Westside Pool/);
  const send = (body) => fetch(f.url.replace(/^https?:\/\/[^/]+/, H.base), { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...H.ip() }, body });
  assert.equal((await send('Name=')).status, 400);
  assert.equal((await send('Name=Ana&Notes=my+ssn+is+123-45-6789')).status, 422);
  assert.equal((await send('Name=Ana&Notes=Mondays')).status, 200);
  const ev = ok(await call('GET', `${B()}/next?runner=pc-new-001&triggers=${f.trigger.id}`, adm.token)).events;
  assert.deepEqual(ev.map((e) => [e.kind, e.payload.answers.Name]), [['kea_form', 'Ana']]);
  ok(await call('POST', `${B()}/events/${ev[0].id}/ack`, adm.token, { runner: 'pc-new-001' }));
  // A person's webhook id isn't an org's: the org handler leaves it alone (404 from the server's own routes).
  assert.notEqual((await fetch(`${H.base}/h/abcdefghijklmnopqrstuvwxyz`, { method: 'POST', headers: H.ip(), body: '{}' })).status, 202);
});

test('Notify a person or role: pipelines.notify only, plain text, a to-do when asked, rate limited', async () => {
  assert.equal((await call('POST', `${B()}/notify`, ana.token, { to: { kind: 'person', id: ben.id }, title: 'Hi' })).status, 403);
  const r = ok(await call('POST', `${B()}/notify`, mgr.token, { to: { kind: 'person', id: ana.id }, title: 'Cover <b>Saturday</b>?', message: 'Lane 3 needs a guard.\u0007', pipeline: 'Coverage', todo: { dueAt: H.t.now + 86400_000 } }));
  assert.deepEqual([r.sent, r.to.name], [1, 'Ana Ruiz']);
  const n = H.hub.h.get("SELECT * FROM notifications WHERE account_id = ? AND kind = 'pipelines' ORDER BY id DESC LIMIT 1", ana.id);
  assert.equal(n.title, 'Cover Saturday?');
  assert.match(n.body, /^Lane 3 needs a guard\.\n\nFrom the pipeline “Coverage” in Westside Pool\.$/);
  const todo = ok(await call('GET', '/v1/todo', ana.token)).items.find((i) => i.action?.type === 'pipelineTodo');
  assert.equal(todo.title, 'Cover Saturday?');
  ok(await call('POST', `${B()}/todos/${todo.action.todoId}/done`, ana.token));
  assert.ok(!ok(await call('GET', '/v1/todo', ana.token)).items.some((i) => i.action?.type === 'pipelineTodo'));
  assert.equal((await call('POST', `${B()}/todos/${todo.action.todoId}/done`, ben.token)).status, 404);
  // Every member with a role.
  const all = ok(await call('POST', `${B()}/notify`, mgr.token, { to: { kind: 'role', id: roles.member.id }, title: 'Pool closes early' }));
  assert.equal(all.sent, 2);
  // Not someone outside the organization, and never payroll details.
  assert.equal((await call('POST', `${B()}/notify`, mgr.token, { to: { kind: 'person', id: 'nobody' }, title: 'x' })).status, 400);
  assert.equal((await call('POST', `${B()}/notify`, mgr.token, { to: { kind: 'person', id: ana.id }, title: 'x', message: 'SSN 123-45-6789' })).status, 400);
  // Ten an hour for one person (the rest are skipped), thirty an hour for the organization.
  let skipped = 0;
  for (let i = 0; i < 12; i++) skipped += ok(await call('POST', `${B()}/notify`, mgr.token, { to: { kind: 'person', id: ben.id }, title: `n${i}` })).skipped;
  assert.ok(skipped >= 2);
  let limited = null;
  for (let i = 0; i < 30 && !limited; i++) { const x = await call('POST', `${B()}/notify`, mgr.token, { to: { kind: 'person', id: adm.id }, title: `m${i}` }); if (x.status === 429) limited = x; }
  assert.ok(limited, 'the organization limit');
  H.t.now += 61 * MIN;
});

test('assigned checkpoints: to a person, decided in their Kea; deadline fallbacks remind, pass on and reject', async () => {
  // Only a runner PC's account asks.
  assert.equal((await call('POST', `${B()}/asks`, mgr.token, { to: { kind: 'person', id: ana.id } })).status, 403);
  const rows = [{ key: '1', title: 'Email to Sam', fields: [{ key: 'to', label: 'To', value: 'sam@x.org' }, { key: 'body', label: 'Body', value: 'Hi <script>x</script>Sam', editable: true, long: true }] }, { key: '2', title: 'Email to Lee', fields: [{ key: 'to', label: 'To', value: 'lee@x.org' }] }];
  const a = ok(await call('POST', `${B()}/asks`, adm.token, { pipeline: 'Orders', step: 'Approve replies', message: 'Check these replies.', rows, to: { kind: 'person', id: ana.id }, deadlineHours: 2, fallback: 'reject' }), 201).ask;
  assert.equal(a.rows[0].fields[1].value, 'Hi xSam', 'plain text only');
  // Ana sees it in her notifications and to-do box; Ben doesn't.
  assert.ok(H.hub.h.get("SELECT 1 AS x FROM notifications WHERE account_id = ? AND title = 'A pipeline needs your approval'", ana.id));
  const td = ok(await call('GET', '/v1/todo', ana.token)).items.find((i) => i.action?.type === 'pipelineAsk');
  assert.equal(td.action.askId, a.id);
  assert.equal(ok(await call('GET', `${B()}/asks`, ana.token)).asks[0].mine, true);
  assert.deepEqual(ok(await call('GET', `${B()}/asks`, ben.token)).asks, []);
  assert.equal((await call('POST', `${B()}/asks/${a.id}/decide`, ben.token, { decisions: { 1: 'approve' } })).status, 403);
  // The runner waits (a long-poll); Ana approves the first with a change, rejects the second.
  const waiting = call('GET', `${B()}/asks/${a.id}?wait=20000`, adm.token);
  await new Promise((r) => setTimeout(r, 100));
  ok(await call('POST', `${B()}/asks/${a.id}/decide`, ana.token, { decisions: { 1: 'approve', 2: 'reject' }, edits: { 1: { body: 'Hi Sam, thanks!', to: 'evil@x.org' } } }));
  const done = ok(await waiting).ask;
  assert.deepEqual([done.status, done.decision.decisions, done.decision.edits, done.decidedByName], ['decided', { 1: 'approve', 2: 'reject' }, { 1: { body: 'Hi Sam, thanks!' } }, 'Ana Ruiz']);
  assert.equal((await call('POST', `${B()}/asks/${a.id}/decide`, ana.token, { decisions: {} })).status, 409);
  // Missed with "reject": the Reject path.
  const r1 = ok(await call('POST', `${B()}/asks`, adm.token, { pipeline: 'P', rows: [], to: { kind: 'role', id: roles.member.id }, deadlineHours: 1, fallback: 'reject' }), 201).ask;
  assert.ok(ok(await call('GET', '/v1/todo', ben.token)).items.some((i) => i.action?.askId === r1.id), 'every member with the role sees it');
  H.t.now += 61 * MIN;
  const rj = ok(await call('GET', `${B()}/asks/${r1.id}`, adm.token)).ask;
  assert.deepEqual([rj.status, rj.why, rj.decision], ['decided', 'deadline', { all: 'reject' }]);
  // Missed with "pass it on": to the manager, with a new deadline.
  const p1 = ok(await call('POST', `${B()}/asks`, adm.token, { pipeline: 'P', rows: [], to: { kind: 'person', id: ben.id }, deadlineHours: 1, fallback: 'reassign', fallbackTo: { kind: 'person', id: mgr.id } }), 201).ask;
  H.t.now += 61 * MIN;
  const pp = ok(await call('GET', `${B()}/asks/${p1.id}`, adm.token)).ask;
  assert.deepEqual([pp.status, pp.to.name, pp.why, pp.deadlineAt > H.t.now], ['waiting', 'Max Manager', 'reassigned', true]);
  assert.equal((await call('POST', `${B()}/asks/${p1.id}/decide`, ben.token, {})).status, 403);
  ok(await call('POST', `${B()}/asks/${p1.id}/decide`, mgr.token, { approve: true }));
  // Missed with "remind": a reminder, still waiting.
  const m1 = ok(await call('POST', `${B()}/asks`, adm.token, { pipeline: 'P', rows: [], to: { kind: 'person', id: ben.id }, deadlineHours: 1 }), 201).ask;
  H.t.now += 61 * MIN;
  assert.equal(ok(await call('GET', `${B()}/asks/${m1.id}`, adm.token)).ask.status, 'waiting');
  assert.ok(H.hub.h.get("SELECT 1 AS x FROM notifications WHERE account_id = ? AND title LIKE 'Reminder:%'", ben.id));
  ok(await call('POST', `${B()}/asks/${m1.id}/cancel`, adm.token));
  assert.equal(ok(await call('GET', `${B()}/asks/${m1.id}`, adm.token)).ask.status, 'cancelled');
});

test('org events: member joined, role changed, a document added and time off queue for org-event triggers; payroll never', async () => {
  assert.equal((await call('POST', `${B()}/triggers`, adm.token, { kind: 'org_event', config: { events: ['pay.run'] } })).status, 400);
  const t = ok(await call('POST', `${B()}/triggers`, adm.token, { kind: 'org_event', title: 'Welcome', status: 'active', config: { events: ['member.joined', 'role.changed', 'file.added', 'timeoff.requested'] } }), 201);
  assert.equal(t.url, null);
  const cy = await H.person('cy@pool.org', 'Cy Lane');
  const code = ok(await call('POST', `/v1/orgs/${pool.id}/codes`, boss.token, { role: 'member', needsApproval: false }), 201).code.code;
  ok(await call('POST', '/v1/orgs/join', cy.token, { code }, H.ip()));
  ok(await call('POST', `/v1/orgs/${pool.id}/members/${cy.id}/roles`, boss.token, { roleId: roles.manager.id }));
  await put(boss, 'notes/handbook.docx', 'not a pipeline');
  ok(await call('POST', `/v1/orgs/${pool.id}/time-off`, cy.token, { kind: 'vacation', startDate: '2026-12-20', endDate: '2026-12-21', hours: 16 }), 201);
  const ev = ok(await call('GET', `${B()}/next?runner=pc-new-001&max=20&triggers=${t.trigger.id}`, adm.token)).events;
  const by = Object.fromEntries(ev.map((e) => [e.payload.event, e.payload]));
  assert.deepEqual(Object.keys(by).sort(), ['file.added', 'member.joined', 'role.changed', 'timeoff.requested']);
  assert.equal(by['member.joined'].name, 'Cy Lane');
  assert.deepEqual([by['role.changed'].role, by['role.changed'].change], ['Manager', 'given']);
  assert.deepEqual([by['file.added'].folder, by['file.added'].file], ['Automations', 'handbook.docx']);
  assert.equal(by['timeoff.requested'].hours, undefined, 'no hours');
  for (const e of ev) assert.ok(!JSON.stringify(e.payload).match(/ssn|bank|wage|salary|pay rate/i));
  for (const e of ev) ok(await call('POST', `${B()}/events/${e.id}/ack`, adm.token, { runner: 'pc-new-001' }));
  // The filter itself.
  assert.deepEqual(cleanEventData({ name: 'A', payRate: 20, wage: 3, ssn: '1', bankAccount: 'x', note: 'ok' }), { name: 'A', note: 'ok' });
  assert.equal(cleanEventData({ note: '123-45-6789' }), null);
  assert.ok(!Object.keys(ORG_EVENTS).some((k) => /pay|punch|timecard|stub/.test(k)));
});

test('pure pieces: reading a pipeline file, what changed, plain text', () => {
  const a = analyzeFlow(flow([{ id: 'x', type: 'gen-voice', title: 'Voice', config: {} }, { id: 'y', type: 'http', title: 'H', config: { credential: '  K  ' } }, { id: 'z', type: 'set', title: 'S', config: {} }]));
  assert.deepEqual(a.connections, ['K', 'Voice (this PC’s sign-in)']);
  assert.equal(analyzeFlow('not json'), null);
  assert.deepEqual(flowChanges([{ id: '1', sig: 'a', title: 'One' }], [{ id: '1', sig: 'b', title: 'One' }, { id: '2', sig: 'c', title: 'Two' }]).map((c) => c.what), ['changed', 'added']);
  assert.equal(plainText('a<img src=x onerror=1>b\u0000', 100), 'ab');
});
