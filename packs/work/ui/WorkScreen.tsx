// Kea's Work mode: the organizations I run on this computer and the ones I joined (on their owners' computers,
// reached through my Kea account). The to-do box sits on top; below it, the chosen organization: schedule, time (with
// My pay), availability and certs for everyone, and forms, scheduling, people (with pay codes), training, structure,
// budgets and settings for those whose roles allow them (the abilities the organization sends). An organization whose
// computer is off shows my part of its saved copy (OfflineOrg). Setting one up makes it on this computer (SetUpOrg).
import { useEffect, useState } from 'react';
import { Building2, Clock3, CloudOff, KeyRound, Plus } from 'lucide-react';
import { api } from '../../../src/core/packs/api/api';
import { ask, toast } from '../../../src/core/packs/api/store';
import { accountOf, refreshHub, useHubStatus } from '../../../src/core/packs/api/hubStore';
import { NeedsOnline } from '../../../src/core/packs/api/NeedsOnline';
import { localTz, post, useMyId, useWork, Tab } from './workStore';
import { can, canAny } from './types';
import type { Org } from './types';
import { Advanced, Card, Empty, Field, Loading } from './ui';
import { FoldGroup } from '../../../src/core/packs/api/Fold';
import { OfflineOrg } from './OfflineOrg';
import { TimeTab } from './TimeClock';
import { TodoBox } from './TodoBox';
import { AvailabilityTab } from './Availability';
import { MySchedule } from './MySchedule';
import { MyCerts, Training } from './Certs';
import { FormsTab } from './Forms';
import { SchedulingTab } from './ScheduleBuilder';
import { BudgetsTab, OrgInfo, PeopleTab, SettingsTab, StructureTab, refreshOrgs } from './OrgAdmin';
import './work.css';

/** The tabs, each shown to those whose roles allow it. */
const TABS: { id: Tab; label: string; show(o: Org): boolean }[] = [
  { id: 'schedule', label: 'My schedule', show: () => true },
  { id: 'time', label: 'Time', show: (o) => canAny(o, ['clock.self', 'timecards.view', 'timecards.approve', 'timeoff.decide', 'timeoff.request']) && (!!o.abilities || o.server != null) },
  { id: 'availability', label: 'Availability', show: () => true },
  { id: 'certs', label: 'Certs and classes', show: () => true },
  { id: 'org', label: 'Organization', show: () => true },
  { id: 'forms', label: 'Forms', show: (o) => can(o, 'forms.manage') },
  { id: 'scheduling', label: 'Scheduling', show: (o) => canAny(o, ['schedule.edit', 'schedule.publish']) },
  { id: 'people', label: 'People', show: (o) => canAny(o, ['people.view', 'people.approve', 'people.edit', 'people.remove', 'codes.make', 'roles.assign', 'roles.manage', 'swaps.decide', 'paycodes.manage', 'paycodes.assign']) },
  { id: 'training', label: 'Training', show: (o) => canAny(o, ['certs.manage', 'classes.manage']) },
  { id: 'structure', label: 'Structure', show: (o) => can(o, 'structure.edit', null) },
  { id: 'budgets', label: 'Budgets', show: (o) => canAny(o, ['budgets.view', 'budgets.edit', 'budgets.costs']) },
  { id: 'settings', label: 'Settings', show: (o) => can(o, 'settings.edit', null) || can(o, 'policies.manage') }
];

export function WorkScreen() {
  const status = useHubStatus();
  const orgs = useWork((s) => s.orgs);
  const orgId = useWork((s) => s.orgId);
  const tab = useWork((s) => s.tab);
  const go = useWork((s) => s.go);
  const [adding, setAdding] = useState<'join' | 'create' | null>(null);
  const joinLink = useWork((s) => s.joinLink);
  useEffect(() => {
    if (joinLink) setAdding('join');
  }, [joinLink]);
  const me = accountOf(status);
  useEffect(() => {
    if (!status) refreshHub();
  }, []);
  // (A different account, or signed out: what the last one had open goes. An organization on this computer shows
  // whether or not an account is signed in.)
  useEffect(() => {
    setAdding(null);
    refreshOrgs();
  }, [status?.signedIn, me?.id]);

  if (!status || (!orgs && status.signedIn)) return <Loading />;
  if (!status.signedIn && !orgs?.length)
    return (
      <div className="work">
        <div className="work-inner wk-narrow">
          <NeedsOnline what="Work shows your organizations: schedules, availability, certs and classes" />
        </div>
      </div>
    );
  const org = orgs?.find((o) => o.id === orgId) ?? null;
  const tabs = org && org.memberStatus === 'active' && !org.offline ? TABS.filter((t) => t.show(org)) : [];
  const current = tabs.some((t) => t.id === tab) ? tab : tabs[0]?.id ?? 'schedule';
  const hasOrgs = !!orgs?.length;
  // (An organization is set up on this computer, as the Kea account signed in here.)
  const canCreate = status.signedIn;

  return (
    <div className="work">
      <div className="work-inner">
        <header className="work-head">
          <div className="work-orgs">
            {(orgs ?? []).map((o) => (
              <button key={o.id} className={`wk-pick ${o.id === orgId ? 'on' : ''}`} title={o.offline ? 'Its computer is offline' : undefined} onClick={() => go(o.id)}>
                {o.name}
                {o.offline ? <CloudOff size={12} /> : o.memberStatus === 'pending' || o.status !== 'active' ? <Clock3 size={12} /> : null}
              </button>
            ))}
          </div>
          <span className="wk-spacer" />
          {/* (With no organization yet, the empty state below has these.) */}
          {hasOrgs && (
            <>
              <button className="btn sm" onClick={() => setAdding(adding === 'join' ? null : 'join')}>
                <KeyRound size={14} /> Join
              </button>
              {canCreate && (
                <button className="btn sm" onClick={() => setAdding(adding === 'create' ? null : 'create')}>
                  <Plus size={14} /> Set up an organization
                </button>
              )}
            </>
          )}
        </header>
        {adding === 'join' && <JoinOrg onDone={() => setAdding(null)} />}
        {adding === 'create' && canCreate && <SetUpOrg onDone={() => setAdding(null)} />}

        {hasOrgs && <TodoBox orgId={orgId} />}

        {!orgs ? (
          <Loading />
        ) : !orgs.length ? (
          adding ? null : (
            <Empty title="You’re not in an organization yet">
              <p className="muted">Join yours with the code it gave you. Or set one up on this computer: its schedules, time clock and payroll run here, and your staff reach it from Kea or their phone.</p>
              <div className="wk-actions center">
                <button className="btn primary" onClick={() => setAdding('join')}>
                  <KeyRound size={15} /> Join an organization
                </button>
                {canCreate && (
                  <button className="btn" onClick={() => setAdding('create')}>
                    <Building2 size={15} /> Set up an organization
                  </button>
                )}
              </div>
            </Empty>
          )
        ) : org ? (
          <OrgBody org={org} tabs={tabs} current={current} />
        ) : null}
      </div>
    </div>
  );
}

function OrgBody({ org, tabs, current }: { org: Org; tabs: typeof TABS; current: Tab }) {
  const go = useWork((s) => s.go);
  const me = useMyId();
  if (org.memberStatus === 'pending')
    return (
      <Card title={org.name}>
        <p>
          <Clock3 size={14} /> Request sent. Your manager approves it.
        </p>
        <div className="wk-actions">
          <LeaveButton org={org} label="Cancel request" />
        </div>
      </Card>
    );
  if (org.removed)
    return (
      <Card title={org.name}>
        <p>You’re not in this organization any more, or its owner removed it.</p>
        <div className="wk-actions">
          <LeaveButton org={org} label="Take it off my list" />
        </div>
      </Card>
    );
  if (org.offline) return <OfflineOrg org={org} />;
  if (org.status === 'suspended')
    return (
      <Card title={org.name}>
        <p>This organization is paused for now. Your account and everything else in Kea are fine. Ask its owner if you need to know more.</p>
      </Card>
    );
  return (
    <>
      <nav className="work-tabs">
        {tabs.map((t) => (
          <button key={t.id} className={current === t.id ? 'on' : ''} onClick={() => go(org.id, t.id)}>
            {t.label}
          </button>
        ))}
      </nav>
      {/* (Each tab's cards fold: the first open, the rest closed until opened, each remembered.) */}
      <FoldGroup key={`${org.id}:${current}`} screen={`work:${current}`}>
      <div className="work-body">
        {current === 'schedule' && <MySchedule org={org} />}
        {current === 'time' && <TimeTab org={org} />}
        {current === 'availability' && <AvailabilityTab org={org} />}
        {current === 'certs' && <MyCerts org={org} me={me} />}
        {current === 'org' && <OrgInfo org={org} />}
        {current === 'forms' && <FormsTab org={org} />}
        {current === 'scheduling' && <SchedulingTab org={org} />}
        {current === 'people' && <PeopleTab org={org} />}
        {current === 'training' && <Training org={org} />}
        {current === 'structure' && <StructureTab org={org} />}
        {current === 'budgets' && <BudgetsTab org={org} />}
        {current === 'settings' && <SettingsTab key={org.id} org={org} />}
      </div>
      </FoldGroup>
    </>
  );
}

function LeaveButton({ org, label = 'Leave' }: { org: Org; label?: string }) {
  const pending = org.memberStatus === 'pending';
  const gone = !!org.removed;
  return (
    <button
      className="btn danger"
      onClick={async () => {
        if (!gone && (await ask(pending ? `Cancel your request to join ${org.name}?` : `Leave ${org.name}?`, pending ? 'You’d need the join code again to ask later.' : 'Your upcoming shifts open up again, and you’ll need a new code to come back.', [{ id: 'no', label: 'Keep it' }, { id: 'yes', label, danger: true, primary: true }])) !== 'yes') return;
        try {
          await post(`/v1/orgs/${org.id}/leave`);
          await refreshOrgs();
          useWork.getState().go(useWork.getState().orgs?.[0]?.id ?? null);
        } catch (e: any) {
          toast(e.message, 'error');
        }
      }}
    >
      {label}
    </button>
  );
}

/** A link from the days organizations ran on KeaS servers (kea://join?s=<server address>&c=<code>). */
const isOldLink = (t: string) => /^kea:/i.test(t.trim());
function JoinOrg({ onDone }: { onDone(): void }) {
  const [code, setCode] = useState(() => {
    const l = useWork.getState().joinLink;
    if (l) useWork.setState({ joinLink: null });
    return l ?? '';
  });
  const [busy, setBusy] = useState(false);
  const old = isOldLink(code);
  const ready = !old && code.replace(/[^A-Za-z0-9]/g, '').length >= 20;
  const join = async () => {
    setBusy(true);
    try {
      const r = await post<{ org: Org; alreadyMember: boolean; pending?: boolean }>('/v1/orgs/join', { code });
      toast(r.alreadyMember ? (r.org.memberStatus === 'pending' ? `You already asked to join ${r.org.name}. Your manager approves it.` : `You’re already in ${r.org.name}.`) : r.pending ? 'Request sent. Your manager approves it.' : `Welcome to ${r.org.name}.`);
      await refreshOrgs();
      useWork.getState().go(r.org.id, 'schedule');
      onDone();
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="Join an organization" className="wk-narrow">
      <Field label="Join code" hint={old ? 'That link is for a KeaS server. Organizations run in Kea now: ask yours for its new join code.' : 'From your organization. Dashes and spaces don’t matter.'}>
        <input className="input wk-codein" autoFocus value={code} placeholder="ABCD-EFGH-JKMN-PQRS-TUVW" onChange={(e) => setCode(isOldLink(e.target.value) ? e.target.value : e.target.value.toUpperCase())} onKeyDown={(e) => e.key === 'Enter' && ready && !busy && join()} />
      </Field>
      <div className="wk-actions">
        <button className="btn" onClick={onDone}>
          Cancel
        </button>
        <button className="btn primary" disabled={busy || !ready} title={!ready ? 'Enter the whole code' : undefined} onClick={join}>
          Join
        </button>
      </div>
    </Card>
  );
}

/**
 * Setting up an organization: it is made on this computer, with the person here as its owner. Schedules, the time
 * clock and payroll run here; staff reach it from Kea (a join code) or their phone (a personal link).
 */
function SetUpOrg({ onDone }: { onDone(): void }) {
  const [name, setName] = useState('');
  const [state, setState] = useState('');
  const [tz, setTz] = useState(localTz());
  const [ws, setWs] = useState(0);
  const [busy, setBusy] = useState(false);
  const opened = async (id: string) => {
    await refreshOrgs();
    useWork.getState().go(id, 'settings');
    onDone();
  };
  const make = async () => {
    setBusy(true);
    try {
      const r = await post<{ org: Org }>('/v1/orgs', { name: name.trim(), state: state || null, tz: tz.trim() || localTz(), workweekStart: ws });
      toast(`${r.org.name} is set up on this computer.`);
      await opened(r.org.id);
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const bringIn = async () => {
    const r = await api.work.importOrg();
    if (!r.ok) return toast(r.error, 'error');
    if (!r.value) return;
    toast(`${r.value.name} now runs on this computer.`);
    await opened(r.value.orgId);
  };
  return (
    <Card title="Set up an organization" className="wk-narrow">
      <p className="muted af-small">It lives in Kea on this computer: schedules, the time clock, pay codes, forms, training and payroll. Your staff reach it from Kea or their phone while Kea is running here.</p>
      <div className="wk-form-grid">
        <Field label="Name">
          <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="For example Main Street Cafe" maxLength={120} />
        </Field>
        <Field label="State" hint="Two letters. Picks the labor rules on top of federal ones.">
          <input className="input" value={state} maxLength={2} onChange={(e) => setState(e.target.value.toUpperCase().replace(/[^A-Z]/g, ''))} placeholder="CA" />
        </Field>
      </div>
      <Advanced>
        <div className="wk-form-grid">
          <Field label="Time zone">
            <input className="input" value={tz} onChange={(e) => setTz(e.target.value)} placeholder={localTz()} />
          </Field>
          <Field label="Week starts on">
            <select className="input" value={ws} onChange={(e) => setWs(Number(e.target.value))}>
              {['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((d, i) => (
                <option key={d} value={i}>
                  {d}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label="Moving one from another computer" hint="Choose the file Kea saved there (Settings → This computer → Move to another computer).">
          <button className="btn sm" onClick={bringIn}>
            Import
          </button>
        </Field>
      </Advanced>
      <div className="wk-actions">
        <button className="btn" onClick={onDone}>
          Cancel
        </button>
        <button className="btn primary" disabled={busy || name.trim().length < 2} title={name.trim().length < 2 ? 'Give it a name' : undefined} onClick={make}>
          Set up
        </button>
      </div>
    </Card>
  );
}

export default WorkScreen;
