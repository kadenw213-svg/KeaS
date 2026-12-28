import { useEffect, useMemo, useRef, useState } from 'react';
import { NeedsYou, useNeeds } from '../../../src/core/packs/api/NeedsYou';
import { DatesToCheck } from './DatesToCheck';
import {
  CalendarDays,
  GraduationCap,
  Library,
  Plus,
  Sun,
  ChevronLeft,
  ChevronRight,
  BookOpen,
  ExternalLink,
  CheckCircle2,
  Circle,
  X,
  FileText,
  Globe,
  MoreHorizontal,
  Upload,
  Lock,
  FolderInput,
  ChevronDown,
  Activity,
  Loader2,
  AlertTriangle,
  Bell,
  MapPin,
  Mail,
  Palette,
  Megaphone,
  RefreshCw,
  RotateCcw,
  Clock,
  Award,
  Trash2,
  Archive,
  Monitor,
  ClipboardCheck,
  Reply,
  CalendarClock,
  Link2,
  Users,
  MessageSquare,
  Sparkles
} from 'lucide-react';
import { MakeClass, MakeClassNeeds } from './MakeClass';
import { MadeMap } from './MadeClass';
import { inboxParts, kindOf } from './inboxFormat';
import { api, WithdrawnState, ScholarSite, ScholarCourse, ScholarCourseDetail, ScholarGrades, ScholarInboxItem, ScholarItem, ScholarReading } from '../../../src/core/packs/api/app';
import { useSetting, useSettings, useThemeDark } from '../../../src/core/packs/api/settings';
import { gradeColor } from '../../../src/lib/themes';
import { toast, prompt, ask } from '../../../src/core/packs/api/store';
import { useScholar, reloadScholar, bumpInbox, settleSchool, ScholarView } from './scholarStore';
import { missingSince as sharedMissingSince } from '../../../src/components/home/upNextRules';
import { Picker as HandInPicker } from './HandIn';
import { MenuButton } from '../../../src/components/Popover';
import { LinkClassSite, SetupWizard } from './Setup';
import { ScansView, FromAnotherDevice } from './ScansView';
import { CATEGORIES, Colors, LinkGroups, TODO, categoryOf, isDone, isMissing, openLink, primaryLink, placeKind, assignmentDoc, extendedInfo, setClassColor, setTypeColor, useColors } from './kinds';
import { AssignmentGuide, OriginalWording, useGuides } from './Guide';
import { COUNTS_AS_DUE, breakSpans, isBreak, classSiteTag, gradeLevel, hasGrade, relatedText, handInText, panelLinks, platformLine, platformName, quickVerb, shorten, studyChapters, typeLabel, folderIdOf, chapterBrief, timeLanes } from './itemRules';
import { StudyPlayer } from './Study';
import { ResourcesView } from './Resources';
import { MessagesView } from './Messages';
import { ChangesBox, ItemHistory } from './History';
import { Fold, FoldGroup, useFold, useFoldPlace } from '../../../src/components/Fold';
import { ShareCalendar } from './ShareCalendar';
import { WeekOverview } from './WeekOverview';
import { openClassStudy } from './StudyHub';
import { IdeasBar } from './ConceptBar';
import { openStudyFor, openStudyForItem } from './openStudyFor';
import { openStream } from './StudyStream';
import { testChapters } from './studyReady';
import { studyRoute } from './studyIds';
import { Avatar, VerifiedBadge, useAccount } from '../../../src/core/account/Account';
import { accountScans, openAccount, signInWithGoogle, useHubStatus } from '../../../src/core/account/hubStore';
import { AccountScan } from '../../../src/core/account/HubAccount';
import { HubNav, HubView, HubPractice, useHubClassList } from './HubClasses';
import { usePackOn, PackSlot, usePackSlotFilled } from '../../../src/core/packs/api/pack';
import { goPlace, openAiSetup, usePlaceAsk } from '../../../src/core/packs/api/nav';
import { splitPast, isPastClass } from './pastClasses';
import { bookChapter, comingUp, dueBadge, foldList } from './classPageRules';
import '../../../src/styles/scholar.css';

// ---------- Dates ----------
const pad = (n: number) => String(n).padStart(2, '0');
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = (s: string) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
};
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const today = () => iso(new Date());
/** The local day of a time ("2026-11-07T03:00:00Z" read where the student is). */
const dayOf = (at: string) => iso(new Date(at));
/**
 * How far back missing work is looked for: the start of the term (the earliest class start), so work still missing
 * from five weeks ago never drops off the lists and badges. (Half a year when no class says when it started.)
 */
// (Kea 0.128: one rule shared with Home's Up next, home/upNextRules.ts, so both show the same missing count.)
const missingSince = (courses: { start: string | null }[], day = today()) => sharedMissingSince(courses, day);
const dayName = (s: string) => {
  const d = parse(s);
  const t = today();
  if (s === t) return 'Today';
  if (s === iso(addDays(new Date(), 1))) return 'Tomorrow';
  if (s === iso(addDays(new Date(), -1))) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
};
const shortDate = (s: string) => parse(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const clock = (t: string | null) => {
  if (!t) return '';
  const [h, m] = t.split(':').map(Number);
  return new Date(2000, 0, 1, h, m).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
};
const minutes = (t: string) => {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
};
const timeAgo = (at: string) => {
  const s = (Date.now() - new Date(at).getTime()) / 1000;
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

// ---------- Kinds of item ----------
// (Their names, and what each offers, are in itemRules.ts, shared with the phone.)
const TEST = new Set(['exam', 'final_exam', 'midterm', 'lab_practical', 'quiz', 'pre_lab_quiz']);
/** A short room for tight spaces: "North Campus, E112" → "E112". */
const shortRoom = (loc: string) => (loc === 'Online' ? 'Online' : loc.split(',').pop()!.trim());

// ---------- The screen ----------
// (School's last view, so School in the navigation rail opens where you were.)
let lastSchoolView: ScholarView | null = null;
/** School's calendar, drawn in the core's Calendar place (the pack's part "calendar.view"). */
export const SchoolCalendar = () => <ScholarScreen place="calendar" />;
/** School's inbox, drawn in the core's Alerts place (the pack's part "alerts.view"). */
export const SchoolAlerts = () => <ScholarScreen place="inbox" />;

/**
 * School's screen. `place`: this one is School's piece of a core place (the Calendar, Alerts) and shows only that,
 * with its own open item; anything it leads to in School (a class, a message, studying) opens School's own tab.
 * Without it, this is School's tab: the classes, and the test or lesson being taken.
 */
export function ScholarScreen({ place }: { place?: 'calendar' | 'inbox' } = {}) {
  const { view: schoolView, version, inboxTick, set, study: studying } = useScholar();
  const view: ScholarView | { name: 'calendar' } | { name: 'inbox' } = place ? { name: place } : schoolView;
  // (A test or lesson is School's: it shows in School's tab only.)
  const study = place ? null : studying;
  const [hasData, setHasData] = useState<boolean | null>(null);
  const [courses, setCourses] = useState<ScholarCourse[]>([]);
  // (Classes that have ended leave the list: pastClasses.ts. They open from "Past classes" at its bottom.)
  const hidePast = useSetting<boolean>('scholar.hidePastClasses') !== false;
  const pastDays = Number(useSetting('scholar.pastClassDays')) || 0;
  const day = useToday();
  const { current, past } = splitPast(courses, day, hidePast ? pastDays : null);
  const [showPast, setShowPast] = useState(false);
  // (A past class opened from elsewhere shows where it is in the list.)
  const viewingPast = view.name === 'class' && past.some((c) => c.id === view.courseId);
  useEffect(() => {
    if (viewingPast) setShowPast(true);
  }, [viewingPast]);
  const [item, setItem] = useState<ScholarItem | null>(null);
  // Home's Up next opens one item (home/homeData.ts openItem): its own panel, on the calendar.
  const focusItem = useScholar((s) => s.focusItem);
  useEffect(() => {
    if (!focusItem || place !== 'calendar') return;
    setItem(focusItem);
    useScholar.setState({ focusItem: null });
  }, [focusItem, place]);
  // The Calendar asked to show one dated item (the briefing's "Due today", an alert's row): its panel, here.
  const asked = usePlaceAsk((s) => s.calendar);
  useEffect(() => {
    const want = place === 'calendar' ? asked?.args : null;
    if (!want?.item) return;
    let live = true;
    const at = /^\d{4}-\d{2}-\d{2}$/.test(want.day || '') ? parse(want.day) : new Date();
    api.scholar
      .items({ from: iso(addDays(at, want.day ? -2 : -120)), to: iso(addDays(at, want.day ? 2 : 240)) })
      .then((list) => {
        const it = list.find((x) => String(x.id) === String(want.item));
        if (live && it) setItem(it);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [asked?.n, place]);
  const [scanning, setScanning] = useState(false);
  const [unread, setUnread] = useState(0);
  const [missing, setMissing] = useState(0);
  const [grades, setGrades] = useState<Record<string, number | null>>({});

  useEffect(() => (place ? undefined : api.scholar.onChanged(() => reloadScholar())), [place]);
  // A new-message notification clicked: its message, open in Messages.
  useEffect(() => (place ? undefined : api.scholar.onOpenMail((id, reply) => useScholar.getState().set({ view: { name: 'messages', id, reply } }))), [place]);
  useEffect(() => {
    const inbox = () =>
      api.scholar
        .inbox()
        .then((n) => setUnread(n.filter((x) => !x.read).length))
        .catch(() => {});
    api.scholar
      .runStatus()
      .then((s) => setScanning(!!s.running))
      .catch(() => {});
    inbox();
    const offs = [api.scholar.onRun((r) => setScanning(r.running)), api.scholar.onNews(inbox)];
    return () => offs.forEach((f) => f());
    // (inboxTick: something was read or deleted in the Inbox or Messages, so the count is read again.)
  }, [version, inboxTick]);
  // The open item, read again after a scan or a change, so its date, hand-in state and Missing banner are current.
  const itemRef = useRef(item);
  itemRef.current = item;
  useEffect(() => {
    const cur = itemRef.current;
    if (!version || !cur) return;
    let live = true;
    // (Its date may have moved: look well around the date it had.)
    const day = parse(cur.date);
    api.scholar
      .items({ from: iso(addDays(day, -120)), to: iso(addDays(day, 120)), courseId: cur.courseId })
      .then((list) => {
        const fresh = list.find((x) => x.id === cur.id);
        if (live && fresh) setItem((now) => (now?.id === fresh.id ? fresh : now));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [version]);
  useEffect(() => {
    let live = true;
    (async () => {
      const [st, cs] = await Promise.all([api.scholar.status(), api.scholar.courses()]);
      if (!live) return;
      setHasData(st.hasData);
      setCourses(cs);
      const g0 = useSettings.getState().values;
      const now = splitPast(cs, today(), g0['scholar.hidePastClasses'] === false ? null : Number(g0['scholar.pastClassDays']) || 0).current;
      const past = await api.scholar.items({ from: missingSince(now.length ? now : cs), to: today() });
      if (live) setMissing(past.filter((i) => isMissing(i) && now.some((c) => c.id === i.courseId)).length);
      const g = await Promise.all(cs.map((c) => api.scholar.grades(c.id, c.code).catch(() => null)));
      if (live) setGrades(Object.fromEntries(cs.map((c, k) => [c.id, g[k]?.final?.percent ?? null])));
    })().catch((err) => toast(`Couldn't load your classes: ${err.message}`, 'error'));
    return () => {
      live = false;
    };
  }, [version]);

  // Kea Hub classes: with School on.
  const hubList = useHubClassList().list;
  const showHub = usePackOn('school');
  // (With classes from more than one class site, each class says which one.)
  const severalSites = new Set(courses.map((c) => c.site || '')).size > 1;
  const hubClasses = showHub ? hubList : [];
  const colors = useColors([...courses.map((c) => c.id), ...hubClasses.map((c) => `hub:${c.id}`)]);
  // (From the Calendar or Alerts, a School view opens School's tab: scholarStore.ts follows the view.)
  const go = (v: ScholarView) => (set({ view: v }), setItem(null));
  // The Calendar and Alerts are the core's places: no School list beside School's piece of them.
  const schoolPlace = !place;
  // School's start: the class (or Kea class) looked at last, else the first one, else Add a class.
  useEffect(() => {
    if (place) return;
    if (schoolView.name !== 'school' && schoolView.name !== 'add') lastSchoolView = schoolView;
    if (view.name !== 'school' || hasData === null) return;
    const last = lastSchoolView;
    const stillThere = last && (last.name !== 'class' || courses.some((c) => c.id === last.courseId));
    settleSchool(stillThere ? last! : current[0] ? { name: 'class', courseId: current[0].id } : hubClasses[0] ? { name: 'hub', classId: hubClasses[0].id } : { name: 'add' });
  }, [view, hasData, courses.length, hubClasses.length]);
  const toggleDone = async (it: ScholarItem) => {
    await api.scholar.setDone(it.id, !it.done);
    if (item?.id === it.id) setItem({ ...it, done: it.done ? null : new Date().toISOString() });
    reloadScholar();
  };
  // (A Kea Hub class session opens its class's page, with the meeting link.)
  // (A personal event opens its own form, to change or delete it.)
  const ctx: Ctx = { colors, open: (it) => (it.hub ? go({ name: 'hub', classId: it.hub.classId }) : it.type === 'personal' ? void goPlace('event', { id: (it as any).personalId }) : setItem(it)), toggleDone, courses, current, go };

  const [account] = useAccount();
  const main =
    hasData === null ? (
      <div className="center-fill">
        <div className="spinner" />
      </div>
    ) : view.name === 'school' ? (
      <div className="center-fill">
        <div className="spinner" />
      </div>
    ) : view.name === 'calendar' ? (
      <CalendarView ctx={ctx} />
    ) : (!hasData && !hubClasses.length && !['scans', 'inbox', 'resources', 'hub'].includes(view.name)) || view.name === 'add' ? (
      <AddClass first={!hasData} />
    ) : view.name === 'hub' && showHub ? (
      <HubView classId={view.classId} />
    ) : view.name === 'messages' ? (
      <MessagesView courses={ctx.courses} openId={view.id} reply={view.reply} />
    ) : view.name === 'inbox' ? (
      <InboxView ctx={ctx} />
    ) : view.name === 'class' ? (
      <ClassView ctx={ctx} courseId={view.courseId} startTab={view.tab} />
    ) : view.name === 'scans' ? (
      <ScansView />
    ) : (
      <ResourcesView courses={courses} />
    );

  return (
    <div className={`scholar ${study ? 'studying' : ''}`}>
      {schoolPlace && (
      <nav className="sch-nav">
        <div className="sch-head" title="From your school’s class site, or made by you">
          Your classes
        </div>
        {[...current, ...(showPast ? past : [])].map((c, k) => (
          <button key={c.id} className={`sch-link sch-course ${k >= current.length ? 'past' : ''} ${view.name === 'class' && view.courseId === c.id ? 'on' : ''}`} onClick={() => go({ name: 'class', courseId: c.id })} title={c.name}>
            <span className="sch-dot" style={{ background: colors.course(c.id) }} />
            <span className="sch-course-text">
              <span className="sch-code">
                {c.code}
                {grades[c.id] != null && <GradeText className="sch-grade" percent={grades[c.id]!} />}
              </span>
              <span className="sch-cname">{c.name}</span>
              {severalSites && c.siteName && <span className="sch-site">{c.siteName}</span>}
              {c.synthetic && c.term === 'Made by you' && <span className="sch-site">Made by you{c.start ? '' : ' · self-paced'}</span>}
            </span>
            {c.withdrawn ? <span className="sch-badge withdrew" title="You withdrew from this class">Withdrew</span> : c.dueThisWeek > 0 && <span className="sch-badge" title={`${c.dueThisWeek} due this week`}>{dueBadge(c.dueThisWeek)}</span>}
          </button>
        ))}
        {past.length > 0 && (
          <button className="sch-link sch-past-toggle" onClick={() => setShowPast(!showPast)} title="Classes that have ended. Their work, grades and files are kept.">
            {showPast ? 'Hide past classes' : `Past classes (${past.length})`}
          </button>
        )}
        <button className={`sch-link sch-add ${view.name === 'add' ? 'on' : ''}`} onClick={() => go({ name: 'add' })}>
          <Plus size={17} /> Add a class
        </button>
        {showHub && <HubNav classId={view.name === 'hub' ? view.classId : undefined} on={view.name === 'hub'} />}
        <div className="sch-spacer" />
        {/* (Every class's chapters, practice tests and saved sets in one place: Resources.tsx. It had no way in.) */}
        <button className={`sch-link ${view.name === 'resources' ? 'on' : ''}`} onClick={() => go({ name: 'resources' })} disabled={!hasData} title="Every class’s practice tests (with their results), practice exams Kea made, and your own sets">
          <ClipboardCheck size={17} /> Practice tests and sets
        </button>
        <button className={`sch-link ${view.name === 'messages' ? 'on' : ''}`} onClick={() => go({ name: 'messages' })} disabled={!hasData}>
          <Mail size={17} /> Messages
        </button>
        <button className={`sch-link ${view.name === 'scans' ? 'on' : ''}`} onClick={() => go({ name: 'scans' })}>
          {scanning ? <Loader2 size={17} className="spin" /> : <Activity size={17} />} {scanning ? 'Checking…' : 'Class checks'}
        </button>
      </nav>
      )}
      <main className="sch-main">
        {main}
      </main>
      {item && <ItemPanel ctx={ctx} item={item} onClose={() => setItem(null)} />}
      {study &&
        (() => {
          // (Routed by studyIds.ts, the one place the prefixes are defined.)
          const r = studyRoute(study);
          const close = () => set({ study: null });
          if (r.kind === 'hubSet') return <HubPractice setId={r.setId} onClose={close} />;
          if (r.kind === 'readings') return <ReadingsPlayer courseId={r.courseId} onClose={close} />;
          return <StudyPlayer id={study} onClose={close} />;
        })()}
    </div>
  );
}

/** A class's textbook index in its own full-window area (like Study), closed with X or Esc. */
function ReadingsPlayer({ courseId, onClose }: { courseId: string; onClose(): void }) {
  const [c, setC] = useState<ScholarCourseDetail | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    api.scholar
      .course(courseId)
      .then((r) => live && setC(r))
      .catch(() => live && setC(null));
    return () => {
      live = false;
    };
  }, [courseId]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  return (
    <div className="st-player">
      <div className="st-player-head">
        <button className="icon-btn" onClick={onClose} title="Close (Esc)">
          <X size={18} />
        </button>
        <div className="st-player-title">{c ? `${c.code} · ${c.synthetic ? 'Chapters' : 'Textbook'}` : 'Textbook'}</div>
      </div>
      <div className="st-player-body">
        <div className="st-main">
          <div className="rd-player">{c === undefined ? <Loading /> : c ? <Textbook c={c} /> : <div className="sch-empty">Kea couldn’t open this class’s textbook.</div>}</div>
        </div>
      </div>
    </div>
  );
}

interface Ctx {
  colors: Colors;
  open(it: ScholarItem): void;
  toggleDone(it: ScholarItem): void;
  courses: ScholarCourse[];
  /** The classes still running (pastClasses.ts): Missing counts only their work. */
  current: ScholarCourse[];
  go(v: ScholarView): void;
}

function useItems(from: string, to: string, courseId?: string) {
  const version = useScholar((s) => s.version);
  const [items, setItems] = useState<ScholarItem[] | null>(null);
  useEffect(() => {
    let live = true;
    api.scholar
      .items({ from, to, courseId })
      .then((r) => live && setItems(r))
      .catch(() => live && setItems([]));
    return () => {
      live = false;
    };
  }, [from, to, courseId, version]);
  return items;
}

/** When an item happens, in words: "Due 11:59 PM", "5:30–7:20 PM". */
const whenOf = (it: ScholarItem) => (it.due ? `Due ${clock(it.due)}` : it.start ? `${clock(it.start)}${it.end ? `–${clock(it.end)}` : ''}` : '');

// ---------- One item, as a row ----------
function ItemRow({ ctx, it, showCourse = true, showDate = false }: { ctx: Ctx; it: ScholarItem; showCourse?: boolean; showDate?: boolean }) {
  const todo = TODO.has(it.type);
  const missing = isMissing(it);
  const quick = primaryLink(it);
  const accent = ctx.colors.item(it);
  return (
    <div className={`sch-row ${isDone(it) ? 'done' : ''} ${missing ? 'missing' : ''}`} style={{ ['--kc' as any]: accent }} onClick={() => ctx.open(it)}>
      {todo ? (
        <button
          className="sch-check"
          title={it.done ? 'Mark as not done' : 'Mark as done'}
          onClick={(e) => {
            e.stopPropagation();
            ctx.toggleDone(it);
          }}
        >
          {isDone(it) ? <CheckCircle2 size={19} /> : <Circle size={19} />}
        </button>
      ) : (
        <span className="sch-check static">
          <span className="sch-dot" style={{ background: accent }} />
        </span>
      )}
      <div className="sch-row-main">
        <div className="sch-row-title">
          {missing && (
            <span className="miss-flag" title="Past due and not checked off">
              <AlertTriangle size={12} /> Missing
            </span>
          )}
          {it.title}
        </div>
        <div className="sch-row-meta">
          {showCourse && (
            <span className="sch-chip" style={{ borderColor: ctx.colors.course(it.courseId), color: ctx.colors.course(it.courseId) }}>
              {it.courseCode}
            </span>
          )}
          <span className="sch-type" style={{ color: ctx.colors.type(it.type) }}>
            {typeLabel(it)}
          </span>
          {showDate && <span>· {dayName(it.date)}</span>}
          {whenOf(it) && <span>· {whenOf(it)}</span>}
          {it.location && it.location !== 'Online' && (
            <span className="sch-room" title={it.locationUsual ? `${it.location} (the class's usual room)` : it.location}>
              <MapPin size={11} /> {shortRoom(it.location)}
            </span>
          )}
          {it.points ? <span>· {it.points} pts</span> : null}
          {it.tentative && <span title="The date isn't confirmed by the class yet">· date to confirm</span>}
          {extendedInfo(it) && (
            <span className="ext-tag" title={extendedInfo(it)!.text}>
              {extendedInfo(it)!.tag}
            </span>
          )}
          {it.opensAt && <span className="opens-tag" title={`Opens on your class site ${opensText(it.opensAt)}`}>Opens {new Date(it.opensAt).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span>}
          {classSiteTag(it) && (
            <span className={`hand-tag ${hasGrade(it) ? `graded ${gradeLevel(it.handScore) || ''}` : ''}`} title="What your class site shows. Kea doesn't check work off for you: check it off once you've seen it and it's really done.">
              {classSiteTag(it)}
            </span>
          )}
        </div>
      </div>
      <div className="sch-row-actions">
        {quick && (
          <button
            className="btn sm sch-quick"
            title={`${quick.label}: opens the page on your class site`}
            onClick={(e) => {
              e.stopPropagation();
              openLink(quick.url);
            }}
          >
            <quick.icon size={14} /> {quick.label}
          </button>
        )}
        {studyChapters(it).length > 0 && (
          <button
            className="btn sm"
            title={`Practice questions on ${studyChapters(it).join(', ')}`}
            onClick={(e) => {
              e.stopPropagation();
              void openStudyForItem(it);
            }}
          >
            <ClipboardCheck size={14} /> Study
          </button>
        )}
      </div>
    </div>
  );
}

/** "Mon, Oct 26, 12:01 AM": when locked work opens. */
const opensText = (at: string) => new Date(at).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });


/**
 * Today's date ("2026-10-24"), which changes at midnight while the screen stays open (a timer to the next midnight,
 * and a look when the window comes back, in case the computer slept through it).
 */
function useToday() {
  const [day, setDay] = useState(today);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const check = () => setDay((d) => (d === today() ? d : today()));
    const arm = () => {
      clearTimeout(t);
      const now = new Date();
      const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
      t = setTimeout(() => (check(), arm()), Math.min(next.getTime() - now.getTime(), 2 ** 31 - 1));
    };
    const onFocus = () => (check(), arm());
    arm();
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      clearTimeout(t);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, []);
  return day;
}

// ---------- Classes dropped (marked by Kea when it can't get into them; Undo on the class) ----------
/** Mark a class withdrawn (after asking), or undo it. */
async function setWithdrawn(c: { id: string; code: string }, on: boolean, asked = false) {
  if (on && !asked) {
    const yes = await ask(`Did you withdraw from ${c.code}?`, `Kea then shows ${c.code} as Withdrew for the rest of its term: no upcoming work, guides, reminders, Missing items or Study from it, and it isn't counted as due. Its past work, grades and files stay under the class. You can undo this.`, [
      { id: 'no', label: 'Cancel' },
      { id: 'yes', label: 'I withdrew', primary: true }
    ]);
    if (yes !== 'yes') return;
  }
  try {
    await api.scholar.setWithdrawn(c.id, on, c.code);
    toast(on ? `${c.code} is marked Withdrew.` : `${c.code} is back on your calendar.`, 'success');
    reloadScholar();
  } catch (err: any) {
    toast(String(err?.message || err), 'error');
  }
}
// ---------- Classes that have ended (pastClasses.ts) ----------
/** Move a class to Past classes (archived.cjs), or back to the class list. */
async function setArchived(c: { id: string; code: string }, on: boolean) {
  try {
    await api.scholar.setArchived(c.id, on);
    toast(on ? `${c.code} is in Past classes. Its work, grades and files are kept.` : `${c.code} is back in your classes.`, 'success');
    reloadScholar();
  } catch (err: any) {
    toast(String(err?.message || err), 'error');
  }
}
/** Delete a class from Kea, after asking: its work, grades, files and study sets leave Kea for good. */
async function deleteClass(c: { id: string; code: string; name?: string; synthetic?: boolean }) {
  const what = c.synthetic
    ? 'its chapters, questions, progress and study sets are gone from your calendar, Study and every list. You can make a new one any time.'
    : 'its work, grades, files and study sets are gone from your calendar, Study and every list, and the class checks never bring it back. Your class site isn’t changed.';
  const yes = await ask(`Delete ${c.code} from Kea?`, `${c.code}${c.name ? ` (${c.name})` : ''} leaves Kea for good: ${what} This can’t be undone.`, [
    { id: 'no', label: 'Cancel' },
    { id: 'yes', label: 'Delete class', danger: true }
  ]);
  if (yes !== 'yes') return;
  try {
    await api.scholar.deleteClass(c.id);
    toast(`${c.code} was deleted from Kea.`, 'success');
    useScholar.getState().set({ view: { name: 'school' } });
    reloadScholar();
  } catch (err: any) {
    toast(String(err?.message || err), 'error');
  }
}
// ---------- Instructor feedback, first on the class page ----------
const SEEN_KEY = 'kea.scholar.feedbackSeen';
const seenFeedback = (): Set<string> => {
  try {
    return new Set(JSON.parse(localStorage.getItem(SEEN_KEY) || '[]'));
  } catch {
    return new Set();
  }
};
const feedbackId = (courseId: string, g: { id: string; comment?: string }) => `${courseId}:${g.id}:${(g.comment || '').length}:${(g.comment || '').slice(0, 24)}`;
/**
 * Graded work with an instructor's comment the student hasn't marked as read, at the top of the class page (newest
 * first). "Got it" moves it back to the Grades tab, where every comment stays.
 */
function FeedbackFirst({ courseId, grades }: { courseId: string; grades: ScholarGrades }) {
  const [seen, setSeen] = useState(seenFeedback);
  // (Kept compact, 2026-12-13 review: two comments, each a few lines, the rest one click away.)
  const [all, setAll] = useState(false);
  const [full, setFull] = useState<string | null>(null);
  const list = grades.items
    .filter((g) => g.comment && !seen.has(feedbackId(courseId, g)))
    .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))
    .slice(0, 6);
  if (!list.length) return null;
  const mark = (ids: string[]) => {
    const next = new Set([...seen, ...ids]);
    try {
      localStorage.setItem(SEEN_KEY, JSON.stringify([...next].slice(-2000)));
    } catch {}
    setSeen(next);
  };
  return (
    <section className="fb-first" aria-label="Feedback from your instructor">
      <div className="fb-first-head">
        <MessageSquare size={15} />
        <b>Feedback to review</b>
        <span className="muted">{list.length}</span>
        <span style={{ flex: 1 }} />
        {list.length > 1 && (
          <button className="link-btn sm" onClick={() => mark(list.map((g) => feedbackId(courseId, g)))}>
            Mark all read
          </button>
        )}
      </div>
      {foldList(list, all, 2).shown.map((g) => (
        <div key={g.id} className="fb-first-row">
          <div className="fb-first-main">
            <div className="fb-first-title">
              {g.title}
              <GradeText as="b" percent={g.percent} text={g.percent != null ? ` · ${g.percent}%` : g.shown ? ` · ${g.shown}` : ''} />
            </div>
            <div
              className="fb-first-text"
              style={full === g.id ? undefined : { display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden', cursor: (g.comment || '').length > 240 ? 'pointer' : undefined }}
              title={full === g.id || (g.comment || '').length <= 240 ? undefined : 'Show the whole comment'}
              onClick={() => (g.comment || '').length > 240 && setFull(full === g.id ? null : g.id)}
            >
              {g.comment}
            </div>
          </div>
          <button className="btn sm" title="Read it: it moves to the Grades tab, where every comment stays" onClick={() => mark([feedbackId(courseId, g)])}>
            Got it
          </button>
        </div>
      ))}
      {foldList(list, all, 2).hidden > 0 && (
        <button className="link-btn sm cls-more" onClick={() => setAll(true)}>
          Show {foldList(list, all, 2).hidden} more <ChevronDown size={13} />
        </button>
      )}
    </section>
  );
}

// ---------- What needs you (above the calendar) ----------
/**
 * Missing work across every class (past due and not checked off), and this week's calendar changes. Each folds to one line
 * (its count stays on it); the first one showing starts open, and each remembers being opened or closed.
 */
function AttentionBar({ ctx }: { ctx: Ctx }) {
  return (
    <FoldGroup screen="attention">
      <AttentionBoxes ctx={ctx} />
    </FoldGroup>
  );
}
/** One of the boxes above the calendar: its place among them, and whether it's open. */
function useAttentionFold(id: string) {
  const place = useFoldPlace(id);
  const [open, setOpen] = useFold('attention', id, place.first ?? true);
  return { ref: place.ref, open, toggle: () => setOpen(!open) };
}
function AttentionBoxes({ ctx }: { ctx: Ctx }) {
  const day = useToday();
  const past = useItems(missingSince(ctx.current.length ? ctx.current : ctx.courses, day), day);
  const miss = useAttentionFold('missing');
  if (!past) return null;
  // (Everything past due and not checked off. Work is checked off only by the student, one item at a time with its own
  // checkbox: there's no "check all off", which would cross off work that isn't done.)
  // (A class that has ended no longer counts: its missing work can't be handed in now.)
  const missing = past.filter((i) => isMissing(i) && (!i.courseId || ctx.current.some((c) => c.id === i.courseId)));
  return (
    <div className="cal-attention">
      {missing.length > 0 && (
        <section className="miss-box" ref={miss.ref}>
          <button className="miss-head" aria-expanded={miss.open} onClick={miss.toggle}>
            <AlertTriangle size={16} />
            <b>{missing.length} missing</b>
            <span className="muted">Past due and not checked off. Hand them in if you still can, or check off each one you already did.</span>
            <ChevronDown size={15} className={miss.open ? 'flip' : ''} />
          </button>
          {miss.open && (
            <div className="sch-list">
              {missing.map((i) => (
                <ItemRow key={i.id} ctx={ctx} it={i} showDate />
              ))}
            </div>
          )}
        </section>
      )}
      <ChangesBox />
    </div>
  );
}

// ---------- Notifications ----------
function InboxView({ ctx }: { ctx: Ctx }) {
  const version = useScholar((s) => s.version);
  const needs = useNeeds();
  const [items, setItems] = useState<ScholarInboxItem[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [filter, setFilter] = useState<string>('all');
  const [checking, setChecking] = useState(false);
  const [confirmRead, setConfirmRead] = useState(false);
  const [loadError, setLoadError] = useState('');
  // (Without School, nothing here comes from a class site: the wording and the check button follow that.)
  const school = usePackOn('school');
  const load = () =>
    api.scholar
      .inbox()
      .then((r) => (setItems(r), setLoadError('')))
      .catch((err) => setLoadError(String(err?.message || err)));
  useEffect(() => {
    load();
    return api.scholar.onNews(() => load());
  }, [version]);
  if (!items && loadError)
    return (
      <div className="sch-page">
        <h1 className="sch-title">Alerts</h1>
        <div className="sch-empty">
          <AlertTriangle size={26} />
          <div>Kea couldn’t read your alerts: {loadError}</div>
          <button className="btn sm" onClick={() => (setLoadError(''), load())}>
            <RefreshCw size={13} /> Try again
          </button>
        </div>
      </div>
    );
  if (!items) return <Loading />;
  const codes = [...new Set(items.map((i) => i.course).filter(Boolean))].sort();
  const shown = items.filter((i) => filter === 'all' || (filter === 'unread' ? !i.read : i.course === filter));
  const color = (code: string) => {
    const c = ctx.courses.find((x) => x.code === code);
    return c ? ctx.colors.course(c.id) : 'var(--text-3)';
  };
  const read = (i: ScholarInboxItem) => {
    if (!i.read) {
      api.scholar
        .markInboxRead([i.id])
        .then(bumpInbox)
        .catch(() => {});
      setItems(items.map((x) => (x.id === i.id ? { ...x, read: true } : x)));
    }
  };
  // Deleted messages stay deleted: Kea remembers them, so the next look at the class site doesn't bring them back.
  const remove = (ids: string[]) => {
    if (!ids.length) return;
    api.scholar
      .deleteInbox(ids)
      .then(bumpInbox)
      .catch((err) => toast(String(err?.message || err), 'error'));
    setItems(items.filter((x) => !ids.includes(x.id)));
    if (open && ids.includes(open)) setOpen(null);
  };
  const readShown = shown.filter((i) => i.read);
  const checkNow = async () => {
    setChecking(true);
    const ok = await api.scholar.checkInbox().catch(() => false);
    setChecking(false);
    if (!ok) toast('Kea isn’t signed in to your class site right now. Sign in under Scans → Class sites.', 'error');
    load();
  };
  return (
    <div className="sch-page">
      <div className="cal-bar">
        <h1 className="sch-title">Alerts</h1>
        <div className="seg-mini wrap">
          {['all', 'unread', ...codes].map((f) => (
            <button key={f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>
              {f === 'all' ? 'All' : f === 'unread' ? `Unread${items.some((i) => !i.read) ? ` (${items.filter((i) => !i.read).length})` : ''}` : f}
            </button>
          ))}
        </div>
        <span className="ml-top-gap" />
        {school && (
          <button className="icon-btn" onClick={checkNow} disabled={checking} title="Check your class site for new messages now">
            {checking ? <Loader2 size={16} className="spin" /> : <RefreshCw size={16} />}
          </button>
        )}
        {confirmRead ? (
          <span className="ib-confirm">
            Delete {readShown.length} read notification{readShown.length === 1 ? '' : 's'}?
            <button className="btn sm danger" onClick={() => (remove(readShown.map((i) => i.id)), setConfirmRead(false))}>
              Delete
            </button>
            <button className="btn sm" onClick={() => setConfirmRead(false)}>
              Cancel
            </button>
          </span>
        ) : (
          (items.some((i) => !i.read) || readShown.length > 0) && (
            <MenuButton
              align="right"
              title="More"
              button={() => (
                <button className="icon-btn">
                  <MoreHorizontal size={16} />
                </button>
              )}
            >
              {(close) => (
                <>
                  {items.some((i) => !i.read) && (
                    <button className="menu-item" onClick={() => (api.scholar.markInboxRead().then(bumpInbox).catch(() => {}), setItems(items.map((x) => ({ ...x, read: true }))), close())}>
                      <CheckCircle2 size={14} /> Mark all read
                    </button>
                  )}
                  {readShown.length > 0 && (
                    <button className="menu-item" onClick={() => (setConfirmRead(true), close())}>
                      <Trash2 size={14} /> Delete read notifications
                    </button>
                  )}
                </>
              )}
            </MenuButton>
          )
        )}
      </div>
      <p className="sch-sub">{school ? 'New messages, replies to your discussion posts, announcements, grades and feedback, as they happen, and anything that needs you.' : 'News from Kea and your account, and anything that needs you, such as a pipeline waiting for your answer.'}</p>
      {/* (What waits for the person in the core: a background job's question, the outbox.) */}
      <NeedsYou needs={needs} />
      {!shown.length && filter === 'all' && (needs.waiting.length > 0 || needs.items.length > 0) ? null : !shown.length ? (
        <div className="sch-empty">
          <Bell size={26} />
          <div>{filter === 'unread' ? 'Nothing unread.' : 'Nothing here yet. New alerts show up here as they arrive.'}</div>
        </div>
      ) : (
        <div className="ib-list">
          {shown.map((i) => {
            const k = kindOf(i);
            const parts = inboxParts(i);
            return (
            <div key={i.id} className={`ib-item ${i.read ? '' : 'unread'} ${open === i.id ? 'open' : ''}`} style={{ '--k': k.color } as React.CSSProperties} onClick={() => (setOpen(open === i.id ? null : i.id), read(i))}>
              <div className="ib-head">
                <span className="ib-icon">{i.kind === 'announcement' ? <Megaphone size={15} /> : i.kind === 'grade' || i.kind === 'feedback' ? <Award size={15} /> : i.kind === 'needs_you' || i.kind === 'attention' || i.kind === 'missed' ? <AlertTriangle size={15} /> : <Mail size={15} />}</span>
                <span className="ib-kind">{k.label}</span>
                {i.course && (
                  <span className="sch-chip" style={{ borderColor: color(i.course), color: color(i.course) }}>
                    {i.course}
                  </span>
                )}
                <b className="ib-title" title={i.title}>{i.title}</b>
                {i.score && (
                  <span className="ib-score">
                    {i.score}
                    {i.percent != null ? <> · <GradeText percent={i.percent} /></> : ''}
                  </span>
                )}
                {i.updated && <span className="ln-tag">Updated</span>}
                <span className="muted ib-at">{i.at ? timeAgo(i.at) : ''}</span>
                <button
                  className="ib-del"
                  title="Delete"
                  aria-label="Delete"
                  onClick={(e) => {
                    e.stopPropagation();
                    remove([i.id]);
                  }}
                >
                  <Trash2 size={14} />
                </button>
              </div>
              {parts.text && <div className="ib-body">{parts.text}</div>}
              {(parts.links.length > 0 || i.kind === 'message') && (
                <div className="ib-links">
                  {i.kind === 'message' && (
                    <button
                      className="ib-link primary"
                      title="Opens the message on your class site with Reply already pressed"
                      onClick={(e) => {
                        e.stopPropagation();
                        read(i);
                        useScholar.getState().set({ view: i.id.startsWith('mail:') ? { name: 'messages', id: i.id, reply: true } : { name: 'messages' } });
                      }}
                    >
                      <Reply size={12} /> Reply
                    </button>
                  )}
                  {(open === i.id ? parts.links : parts.links.slice(0, 3)).map((l) => (
                    <button
                      key={l.url}
                      className="ib-link"
                      title={l.url}
                      onClick={(e) => {
                        e.stopPropagation();
                        read(i);
                        openLink(l.url);
                      }}
                    >
                      <ExternalLink size={12} /> {l.label}
                    </button>
                  ))}
                  {open !== i.id && parts.links.length > 3 && <span className="muted ib-more">+{parts.links.length - 3} more</span>}
                </div>
              )}
            </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ---------- Calendar ----------
function ColorsMenu({ ctx }: { ctx: Ctx }) {
  const by = ctx.colors.by;
  return (
    <MenuButton
      button={() => (
        <button className="btn sm" title="Colors">
          <Palette size={14} /> Colors
        </button>
      )}
    >
      {() => (
        <div className="colors-menu" onClick={(e) => e.stopPropagation()}>
          <div className="seg-mini full">
            <button className={by === 'type' ? 'on' : ''} onClick={() => useSettings.getState().set({ 'scholar.colorBy': 'type' })}>
              By kind
            </button>
            <button className={by === 'class' ? 'on' : ''} onClick={() => useSettings.getState().set({ 'scholar.colorBy': 'class' })}>
              By class
            </button>
          </div>
          {(by === 'type' ? CATEGORIES.map((c) => ({ id: c.id, label: c.label, color: ctx.colors.type(c.types[0]), set: setTypeColor })) : ctx.courses.map((c) => ({ id: c.id, label: c.code, color: ctx.colors.course(c.id), set: setClassColor }))).map((row) => (
            <label key={row.id} className="colors-row">
              <input type="color" value={row.color} onChange={(e) => row.set(row.id, e.target.value)} />
              <span>{row.label}</span>
              <button className="icon-btn sm" title="Back to the default color" onClick={(e) => (e.preventDefault(), row.set(row.id, null))}>
                <RotateCcw size={13} />
              </button>
            </label>
          ))}
        </div>
      )}
    </MenuButton>
  );
}

function CalendarView({ ctx, courseId }: { ctx: Ctx; courseId?: string }) {
  // (null: today, Kea's own choice of week; a date once the student moves to another week.)
  const [picked, setAnchor] = useState<Date | null>(null);
  const anchor = picked || new Date();
  const [mode, setMode] = useState<'week' | 'month' | 'agenda'>(() => (localStorage.getItem('kea.cal.mode') as any) || 'week');
  useEffect(() => {
    try {
      localStorage.setItem('kea.cal.mode', mode);
    } catch {}
  }, [mode]);
  const month = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  // Weeks start on the day chosen in Settings (Sunday unless changed). Month: six weeks from the first week day on or
  // before the 1st.
  const first = Number(useSetting<string>('scholar.weekStart') ?? 0) || 0;
  const back = (d: Date) => (d.getDay() - first + 7) % 7;
  // On the week's last day, the week view starts today: a finished week with only today left would hide everything due
  // next week. (Any week the student moves to starts on the week's first day as usual.)
  const rolling = !picked && back(anchor) === 6;
  const weekStart = rolling ? anchor : addDays(anchor, -back(anchor));
  const start = mode === 'week' ? weekStart : addDays(month, -back(month));
  const end = mode === 'week' ? addDays(weekStart, 6) : addDays(start, 41);
  const items = useItems(iso(start), iso(end), courseId);
  // (The five weeks after, for what each week builds toward.)
  const ahead = useItems(iso(addDays(end, 1)), iso(addDays(end, 35)), courseId);
  const withAhead = useMemo(() => (items && ahead ? [...items, ...ahead] : items || []), [items, ahead]);
  const shift = (n: number) => setAnchor(mode === 'week' ? addDays(anchor, 7 * n) : new Date(anchor.getFullYear(), anchor.getMonth() + n, 1));
  const title = mode === 'week' ? `${shortDate(iso(weekStart))} – ${shortDate(iso(addDays(weekStart, 6)))}, ${weekStart.getFullYear()}` : month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  return (
    <div className={`sch-page wide ${courseId ? 'embedded' : ''}`}>
      <div className="cal-bar">
        {!courseId && <h1 className="sch-title">Calendar</h1>}
        <div className="cal-nav">
          <button className="icon-btn sm" onClick={() => shift(-1)} title="Previous">
            <ChevronLeft size={17} />
          </button>
          <span className="cal-month">{title}</span>
          <button className="icon-btn sm" onClick={() => shift(1)} title="Next">
            <ChevronRight size={17} />
          </button>
          <button className="btn sm" onClick={() => setAnchor(null)}>
            Today
          </button>
        </div>
        <div className="cal-tools">
          {!courseId && <PackSlot name="calendar.add" />}
          {!courseId && <ShareCalendar />}
          <ColorsMenu ctx={ctx} />
          <div className="seg-mini">
            {(
              [
                ['week', 'Week'],
                ['month', 'Month'],
                ['agenda', 'List']
              ] as const
            ).map(([id, label]) => (
              <button key={id} className={mode === id ? 'on' : ''} onClick={() => setMode(id)}>
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>
      {!courseId && <AttentionBar ctx={ctx} />}
      {/* (No classes yet: say how the calendar fills, and no colour key for things that aren't there. 2026-12-13 review.) */}
      {!courseId && !ctx.courses.length && (
        <div className="add-signin cal-empty-hint">
          <div>
            <b>Add your classes to fill this</b>
            <span className="muted">Their due dates, tests, readings and class times show up here by themselves. Your own events go here too (Add event).</span>
          </div>
          <button className="btn primary" onClick={() => ctx.go({ name: 'add' })}>
            <Plus size={14} /> Add your classes
          </button>
        </div>
      )}
      {!items ? (
        <Loading />
      ) : mode === 'week' ? (
        <>
          <WeekOverview ctx={ctx} items={withAhead} from={iso(weekStart)} to={iso(addDays(weekStart, 6))} courseId={courseId} />
          <WeekGrid ctx={ctx} items={items} start={weekStart} showCourse={!courseId} />
        </>
      ) : mode === 'agenda' ? (
        <div>
          {[...new Set(items.filter((i) => i.type !== 'weekly_reading' && i.date >= iso(month) && i.date < iso(new Date(month.getFullYear(), month.getMonth() + 1, 1))).map((i) => i.date))].map((d) => (
            <section key={d}>
              <h2 className="sch-h2">{dayName(d)}</h2>
              <div className="sch-list">
                {items
                  .filter((i) => i.date === d && i.type !== 'weekly_reading')
                  .map((i) => (
                    <ItemRow key={i.id} ctx={ctx} it={i} showCourse={!courseId} />
                  ))}
              </div>
            </section>
          ))}
        </div>
      ) : (
        <MonthGrid ctx={ctx} items={items} plan={withAhead} start={start} month={month} courseId={courseId} />
      )}
      {ctx.courses.length > 0 && <Legend ctx={ctx} />}
    </div>
  );
}

function Legend({ ctx }: { ctx: Ctx }) {
  if (ctx.colors.by === 'class')
    return (
      <div className="cal-legend">
        {ctx.courses.map((c) => (
          <span key={c.id}>
            <span className="sch-dot" style={{ background: ctx.colors.course(c.id) }} /> {c.code}
          </span>
        ))}
      </div>
    );
  return (
    <div className="cal-legend">
      {CATEGORIES.filter((c) => c.id !== 'reading').map((c) => (
        <span key={c.id}>
          <span className="sch-dot" style={{ background: ctx.colors.type(c.types[0]) }} /> {c.label}
        </span>
      ))}
    </div>
  );
}

/** One week with an hour grid: class meetings as blocks at their times, due work at the top of each day. */
function WeekGrid({ ctx, items, start, showCourse }: { ctx: Ctx; items: ScholarItem[]; start: Date; showCourse: boolean }) {
  const days = Array.from({ length: 7 }, (_, d) => iso(addDays(start, d)));
  const t = today();
  const timed = items.filter((i) => i.start && i.type !== 'weekly_reading');
  // The hours shown: 8 am to 6 pm, stretched to fit the week's classes.
  const first = Math.min(8, ...timed.map((i) => Math.floor(minutes(i.start!) / 60)));
  const last = Math.max(18, ...timed.map((i) => Math.ceil(minutes(i.end || i.start!) / 60) + (i.end ? 0 : 1)));
  const HOUR = 48;
  const spans = breakSpans(items).filter((b) => b.from <= days[6] && b.to >= days[0]);
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  return (
    <div className="wk">
      <div className="wk-head">
        <div />
        {days.map((d) => (
          <div key={d} className={`wk-dow ${d === t ? 'is-today' : ''}`}>
            <span>{parse(d).toLocaleDateString(undefined, { weekday: 'short' })}</span>
            <b>{parse(d).getDate()}</b>
          </div>
        ))}
      </div>
      {spans.length > 0 && (
        <div className="wk-spans">
          {spans.map((b) => (
            <BreakBar key={b.id} ctx={ctx} b={b} days={days} col={2} />
          ))}
        </div>
      )}
      <div className="wk-due">
        <div className="wk-gutter">Due</div>
        {days.map((d) => (
          <div key={d} className={`wk-due-day ${d === t ? 'is-today' : ''}`}>
            {items
              .filter((i) => i.date === d && !i.start && i.type !== 'weekly_reading' && !isBreak(i))
              .map((i) => (
                <button key={i.id} className={`wk-chip ${isDone(i) ? 'done' : ''} ${isMissing(i) ? 'missing' : ''}`} style={{ ['--kc' as any]: ctx.colors.item(i) }} onClick={() => ctx.open(i)} title={`${i.courseCode} · ${typeLabel(i)}: ${i.title}${i.due ? ` · due ${clock(i.due)}` : ''}`}>
                  {isMissing(i) && <AlertTriangle size={11} />}
                  {showCourse && <b>{i.courseCode}</b>} {i.title}
                </button>
              ))}
          </div>
        ))}
      </div>
      <div className="wk-body" style={{ height: (last - first) * HOUR }}>
        <div className="wk-hours">
          {Array.from({ length: last - first }, (_, h) => (
            <div key={h} style={{ height: HOUR }}>
              {new Date(2000, 0, 1, first + h).toLocaleTimeString(undefined, { hour: 'numeric' })}
            </div>
          ))}
        </div>
        {days.map((d) => (
          <div key={d} className={`wk-col ${d === t ? 'is-today' : ''}`}>
            {Array.from({ length: last - first }, (_, h) => (
              <div key={h} className="wk-line" style={{ top: h * HOUR }} />
            ))}
            {d === t && nowMin >= first * 60 && nowMin <= last * 60 && <div className="wk-now" style={{ top: ((nowMin - first * 60) / 60) * HOUR }} />}
            {(() => {
              const today = timed.filter((i) => i.date === d);
              const lane = timeLanes(today);
              return today.map((i) => {
                const s = minutes(i.start!);
                const e = i.end ? minutes(i.end) : s + 50;
                const { col, of } = lane.get(i.id)!;
                return (
                  <button
                    key={i.id}
                    className={`wk-block ${i.done ? 'done' : ''} ${of > 1 ? 'shared' : ''}`}
                    style={{ top: ((s - first * 60) / 60) * HOUR, height: Math.max(22, ((e - s) / 60) * HOUR - 2), left: `calc(${(col / of) * 100}% + 3px)`, width: `calc(${100 / of}% - 6px)`, right: 'auto', ['--kc' as any]: ctx.colors.item(i) }}
                    onClick={() => ctx.open(i)}
                    title={`${i.courseCode} · ${typeLabel(i)}: ${i.title}`}
                  >
                    <span className="wk-block-title">
                      {showCourse && <b>{i.courseCode} </b>}
                      {typeLabel(i)}
                    </span>
                    <span className="wk-block-sub">{i.title.replace(/^.*?(Lecture|Lab)\s*[—–-]\s*/, '')}</span>
                    <span className="wk-block-sub">
                      {clock(i.start)}
                      {i.end ? `–${clock(i.end)}` : ''}
                      {i.location && i.location !== 'Online' ? ` · ${shortRoom(i.location)}` : ''}
                    </span>
                  </button>
                );
              });
            })()}
          </div>
        ))}
      </div>
    </div>
  );
}


/** A break across the days it covers in one week's row (`col`: the grid column of the week's first day). */
function BreakBar({ ctx, b, days, col }: { ctx: Ctx; b: ReturnType<typeof breakSpans>[number]; days: string[]; col: number }) {
  const first = Math.max(0, days.indexOf(b.from < days[0] ? days[0] : b.from));
  const last = b.to > days[6] ? 6 : Math.max(first, days.indexOf(b.to));
  const when = b.from === b.to ? shortDate(b.from) : `${shortDate(b.from)} – ${shortDate(b.to)}`;
  return (
    <button className="cal-break" style={{ gridColumn: `${col + first} / ${col + last + 1}` }} onClick={() => ctx.open(b.item)} title={`${b.name} · ${when} · no class${b.codes.length ? ` (${b.codes.join(', ')})` : ''}`}>
      <span className="cal-break-name">{b.name}</span>
      <span className="cal-break-when">{when}</span>
    </button>
  );
}

function MonthGrid({ ctx, items, plan, start, month, courseId }: { ctx: Ctx; items: ScholarItem[]; plan: ScholarItem[]; start: Date; month: Date; courseId?: string }) {
  const t = today();
  const weeks = Array.from({ length: 6 }, (_, w) => Array.from({ length: 7 }, (_, d) => iso(addDays(start, w * 7 + d))));
  return (
    <div className="cal-grid">
      <div className="cal-weekdays">
        {Array.from({ length: 7 }, (_, d) => addDays(start, d).toLocaleDateString(undefined, { weekday: 'short' })).map((d) => (
          <div key={d} className="cal-dow">
            {d}
          </div>
        ))}
      </div>
      {weeks.map((days) => {
        const spans = breakSpans(items).filter((b) => b.from <= days[6] && b.to >= days[0]);
        return (
          <div key={days[0]} className="cal-week">
            <WeekOverview ctx={ctx} items={plan} from={days[0]} to={days[6]} compact courseId={courseId} />
            {spans.length > 0 && (
              <div className="cal-spans">
                {spans.map((b) => (
                  <BreakBar key={b.id} ctx={ctx} b={b} days={days} col={1} />
                ))}
              </div>
            )}
            <div className="cal-days">
              {days.map((d) => {
                const list = items.filter((i) => i.date === d && i.type !== 'weekly_reading' && !isBreak(i));
                return (
                  <div key={d} className={`cal-day ${d === t ? 'is-today' : ''} ${parse(d).getMonth() !== month.getMonth() ? 'other' : ''}`}>
                    <div className="cal-num">{parse(d).getDate()}</div>
                    {list.slice(0, 5).map((i) => (
                      <button
                        key={i.id}
                        className={`cal-item ${isDone(i) ? 'done' : ''} ${TEST.has(i.type) ? 'test' : ''} ${isMissing(i) ? 'missing' : ''}`}
                        onClick={() => ctx.open(i)}
                        title={`${i.courseCode} · ${typeLabel(i)}: ${i.title}`}
                      >
                        <span className="sch-dot" style={{ background: ctx.colors.item(i) }} />
                        {i.start && <span className="cal-item-time">{clock(i.start).replace(':00', '').replace(' ', '').toLowerCase()}</span>}
                        <span className="cal-item-text">{i.title}</span>
                      </button>
                    ))}
                    {list.length > 5 && <div className="cal-more">+{list.length - 5} more</div>}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ---------- One class ----------
/**
 * Every week of the class: what it covers (each chapter's topics, with the textbook and Study), its tests by name, and
 * how much else is due (each item is on the calendar). This week open; the weeks ahead folded; earlier weeks in one fold.
 * Each remembers being opened or closed, and a closed week with missing work still shows how many on its line.
 */
function WeeksView({ ctx, c, madeByYou }: { ctx: Ctx; c: ScholarCourseDetail; madeByYou?: boolean }) {
  const items = useItems(iso(addDays(new Date(), -150)), iso(addDays(new Date(), 200)), c.id);
  const now = today();
  if (!items) return <Loading />;
  const weeks = items.filter((i) => i.type === 'weekly_reading').sort((a, b) => a.date.localeCompare(b.date));
  if (!weeks.length) {
    // (2026-12-13 review: a made class is self-paced and never has weeks, so no panel at all; any other class shows
    // what's coming up in it until its weeks are built, not a big "No weeks are built" panel.)
    if (madeByYou) return null;
    const next = comingUp(items, now, (i) => TODO.has(i.type) || TEST.has(i.type));
    return (
      <section className="cls-upcoming">
        <h2 className="sch-h2">Coming up</h2>
        {next.length ? (
          <div className="sch-list">
            {next.map((i) => (
              <ItemRow key={i.id} ctx={ctx} it={i} showCourse={false} showDate />
            ))}
          </div>
        ) : (
          <p className="muted">Nothing due in this class yet.</p>
        )}
        <p className="muted" style={{ fontSize: 12.5 }}>
          A week-by-week view comes once Kea has read the class schedule.
        </p>
      </section>
    );
  }
  const chapter = new Map(c.chapters.map((ch) => [ch.label, ch]));
  const end = (w: ScholarItem) => w.dateEnd || iso(addDays(new Date(`${w.date}T12:00`), 6));
  const due = (w: ScholarItem) => items.filter((i) => TODO.has(i.type) && i.date >= w.date && i.date <= end(w));
  const current = weeks.filter((w) => end(w) >= now);
  const past = weeks.filter((w) => end(w) < now).reverse();
  const week = (w: ScholarItem) => {
    const list = due(w);
    const tests = list.filter((i) => TEST.has(i.type));
    const work = list.filter((i) => !TEST.has(i.type));
    const isNow = w.date <= now && end(w) >= now;
    const late = list.filter((i) => isMissing(i)).length;
    return (
      <Fold
        key={w.id}
        as="details"
        id={w.id}
        className={`wbw-week ${isNow ? 'now' : ''}`}
        alert={late}
        title={
          <>
            <b>
              {shortDate(w.date)} – {shortDate(end(w))}
            </b>
            {isNow && <span className="wbw-now">This week</span>}
            <span className="muted">{w.readings.map((r) => r.chapter.replace(/^Chapter /, 'Ch ')).join(', ') || w.title}</span>
            {tests.length > 0 && <span className="wbw-test">{tests.length === 1 ? typeLabel(tests[0]) : `${tests.length} tests`}</span>}
          </>
        }
      >
        {w.readings.map((r) => {
          const ch = chapter.get(r.chapter);
          return (
            <div key={r.chapter} className="wbw-ch">
              <div className="wbw-ch-head">
                <span>
                  <b>{r.chapter}</b>
                  {r.title ? `: ${r.title}` : ''}
                </span>
                <span className="sch-chapter-btns">
                  <button className="btn sm" onClick={() => void openStudyFor({ courseId: c.id, code: c.code, title: r.title ? `${r.chapter}: ${r.title}` : r.chapter, chapters: [r.chapter] })}>
                    <ClipboardCheck size={14} /> Study
                  </button>
                </span>
              </div>
              <IdeasBar courseId={c.id} chapters={[r.chapter]} label={r.chapter} size="sm" className="wbw-ch-bar" />
              {ch?.sections?.length ? (
                <ul className="wbw-topics">
                  {ch.sections.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ul>
              ) : ch?.objectives?.length ? (
                <ul className="wbw-topics">
                  {ch.objectives.slice(0, 8).map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ul>
              ) : (
                r.summary && <div className="rd-summary">{r.summary}</div>
              )}
            </div>
          );
        })}
        {(tests.length > 0 || work.length > 0) && (
          <div className="wbw-due">
            {tests.map((i) => (
              <button key={i.id} className="wbw-test-row" onClick={() => ctx.open(i)}>
                <b>{typeLabel(i)}</b>
                <span>{i.title}</span>
                <span className="muted">{dayName(i.date)}</span>
              </button>
            ))}
            {/* The week's other work, each with its day and whether it's checked off (opened in the panel). */}
            {work.map((i) => (
              <button key={i.id} className={`wbw-test-row wbw-work ${isDone(i) ? 'done' : ''}`} onClick={() => ctx.open(i)}>
                {isDone(i) ? <CheckCircle2 size={13} /> : <Circle size={13} />}
                <span>{i.title}</span>
                <span className="muted">{dayName(i.date)}</span>
              </button>
            ))}
          </div>
        )}
      </Fold>
    );
  };
  const pastLate = past.reduce((n, w) => n + due(w).filter((i) => isMissing(i)).length, 0);
  return (
    <FoldGroup screen={`class:${c.id}`}>
      <div className="wbw-weeks">
        {current.map((w) => week(w))}
        {past.length > 0 && (
          <Fold as="details" id="earlier" className="wbw-earlier" alert={pastLate} title={<span className="muted">Earlier weeks ({past.length})</span>}>
            {past.map((w) => week(w))}
          </Fold>
        )}
      </div>
    </FoldGroup>
  );
}

/** The class's next tests, in one line of dates. */
function KeyDates({ ctx, c }: { ctx: Ctx; c: ScholarCourseDetail }) {
  const day = useToday();
  const items = useItems(day, iso(addDays(parse(day), 120)), c.id);
  const tests = (items || []).filter((i) => TEST.has(i.type) && !isDone(i)).slice(0, 4);
  if (!tests.length) return null;
  return (
    <div className="cls-dates">
      <span className="cls-dates-label">Key dates</span>
      {tests.map((i) => (
        <button key={i.id} className="cls-date-chip" onClick={() => ctx.open(i)} title={`${typeLabel(i)}: ${i.title}`}>
          <b>{i.date === day ? 'Today' : shortDate(i.date)}</b> {i.title}
        </button>
      ))}
    </div>
  );
}

/** The class's announcements, newest first: the latest two, the rest behind "more". */
function ClassNews({ code }: { code: string }) {
  const version = useScholar((s) => s.version);
  const [list, setList] = useState<ScholarInboxItem[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  useEffect(() => {
    let live = true;
    api.scholar
      .inbox()
      .then((r) => live && setList(r.filter((i) => i.kind === 'announcement' && i.course === code).sort((a, b) => b.at.localeCompare(a.at))))
      .catch(() => live && setList([]));
    return () => {
      live = false;
    };
  }, [code, version]);
  if (!list || !list.length) return null;
  const shown = all ? list : list.slice(0, 2);
  return (
    <section className="cls-news">
      <h2 className="sch-h2">Announcements</h2>
      <div className="ib-list">
        {shown.map((i) => {
          const parts = inboxParts(i);
          return (
            <div key={i.id} className={`ib-item ${open === i.id ? 'open' : ''}`} onClick={() => setOpen(open === i.id ? null : i.id)}>
              <div className="ib-head">
                <span className="ib-icon">
                  <Megaphone size={15} />
                </span>
                <b className="ib-title" title={i.title}>{i.title}</b>
                <span className="muted ib-at">{i.at ? new Date(i.at).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) : ''}</span>
              </div>
              {parts.text && <div className="ib-body">{parts.text}</div>}
              {open === i.id && parts.links.length > 0 && (
                <div className="ib-links">
                  {parts.links.map((l) => (
                    <button
                      key={l.url}
                      className="ib-link"
                      onClick={(e) => {
                        e.stopPropagation();
                        openLink(l.url);
                      }}
                    >
                      <ExternalLink size={13} /> {l.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {list.length > 2 && (
        <button className="link-btn sm" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `${list.length - 2} older announcement${list.length - 2 === 1 ? '' : 's'}`}
        </button>
      )}
    </section>
  );
}

function ClassView({ ctx, courseId, startTab }: { ctx: Ctx; courseId: string; startTab?: 'weeks' | 'textbook' }) {
  const version = useScholar((s) => s.version);
  // undefined while loading; null when there's no such class (removed).
  const [c, setC] = useState<ScholarCourseDetail | null | undefined>(undefined);
  const [loadError, setLoadError] = useState('');
  // The class page is its weeks; the grade opens in their place. (Readings, like Study, open in their own area.)
  const [tab, setTab] = useState<'weeks' | 'grades'>('weeks');
  const [grades, setGrades] = useState<ScholarGrades | null>(null);
  // (The class's missing list folds after a few rows: classPageRules.ts.)
  const [missingOpen, setMissingOpen] = useState(false);
  useEffect(() => setMissingOpen(false), [courseId]);
  useEffect(() => {
    let live = true;
    api.scholar
      .course(courseId)
      .then((r) => {
        if (!live) return;
        setC(r);
        setLoadError('');
        if (r)
          api.scholar
            .grades(r.id, r.code)
            .then((g) => live && setGrades(g))
            .catch(() => {});
      })
      .catch((err) => {
        if (!live) return;
        setLoadError(String(err?.message || err));
        setC((cur) => (cur === undefined ? null : cur));
      });
    return () => {
      live = false;
    };
  }, [courseId, version]);
  useEffect(() => {
    setTab('weeks');
    if (startTab === 'textbook') useScholar.getState().set({ study: `readings:${courseId}` });
  }, [courseId, startTab]);
  const day = useToday();
  const items = useItems(missingSince(c ? [c] : ctx.courses, day), iso(addDays(parse(day), 20)), courseId);
  const hidePast = useSetting<boolean>('scholar.hidePastClasses') !== false;
  const pastDays = Number(useSetting('scholar.pastClassDays')) || 0;
  const pastClass = !!c && hidePast && isPastClass(c, day, pastDays);
  if (c === undefined) return <Loading />;
  if (!c)
    return (
      <div className="sch-page">
        <div className="sch-empty">
          <AlertTriangle size={26} />
          <div>{loadError ? `Kea couldn’t open this class: ${loadError}` : 'Class not found. It may have been removed.'}</div>
          <button className="btn sm" onClick={() => goPlace('calendar')}>
            Back to the calendar
          </button>
        </div>
      </div>
    );
  const missing = (items || []).filter((i) => isMissing(i));
  const dueToday = (items || []).filter((i) => i.date === day && TODO.has(i.type) && !missing.includes(i));
  const madeByYou = !!c.synthetic && c.term === 'Made by you';
  const canStudy = madeByYou || c.chapters.length > 0 || (c.outcomes ?? 0) > 0 || (c.tests ?? 0) > 0;
  const studyNow = () => (madeByYou && !c.chapters.length ? void openStudyFor({ courseId: c.id, code: c.code, title: 'Study', chapters: [] }) : openClassStudy(c, c.chapters.map((ch) => ch.label)));
  const missingShown = foldList(missing, missingOpen);
  return (
    <div className="sch-page">
      <div className="cls-head">
        <span className="cls-color" style={{ background: ctx.colors.course(c.id) }} />
        <div className="cls-head-text">
          <h1 className="sch-title">
            {c.code} <span className="cls-name">{c.name}</span>
          </h1>
          <div className="cls-facts">
            {c.term && <span>{c.term}</span>}
            {c.delivery && <span>{c.delivery}</span>}
            {c.instructor && (
              <span>
                <GraduationCap size={13} /> {c.instructor}
              </span>
            )}
            {c.contact && (
              <span className="cls-contact" title="Instructor's contact">
                <Mail size={13} /> {c.contact}
              </span>
            )}
          </div>
        </div>
        {grades?.final && (grades.final.percent != null || grades.final.shown) && (
          <button className="grade-big" onClick={() => setTab(tab === 'grades' ? 'weeks' : 'grades')} title="Your grades in this class">
            <GradeText percent={grades.final.percent} text={grades.final.percent != null ? `${grades.final.percent}%` : grades.final.shown} />
            <small>{grades.final.percent != null && grades.final.shown && !grades.final.shown.includes('%') ? grades.final.shown : 'Grade'}</small>
          </button>
        )}
        {/* Study is the class page's main action, so it's in the header (2026-12-13 review: it sat ~3,270 px down). A made
            class goes on along its mastery path (Continue); any other class opens its Study page. */}
        {canStudy && (
          <button className="btn sm primary cls-study" style={{ ['--k' as any]: ctx.colors.course(c.id) }} onClick={studyNow} title="Practice questions by chapter and topic">
            <ClipboardCheck size={14} /> Study
          </button>
        )}
        {c.url && (
          <button className="btn sm" onClick={() => openLink(c.url!)}>
            <ExternalLink size={13} /> Class site
          </button>
        )}
        {/* (Any class can be moved to Past classes or deleted from Kea: a made one that came out wrong, one added by
            mistake, one that's over. They sit in the ⋯ menu; a class that's already past has both in its banner.) */}
        {!pastClass && !c.withdrawn && !c.archived && (
          <MenuButton
            align="right"
            title="More for this class"
            button={() => (
              <button className="icon-btn sm" aria-label="More for this class">
                <MoreHorizontal size={16} />
              </button>
            )}
          >
            {(close) => (
              <>
                <button className="menu-item" title="Its upcoming work, reminders and checks stop; its work, grades and files stay" onClick={() => (close(), void setArchived(c, true))}>
                  <Archive size={16} /> Move to Past classes
                </button>
                <button className="menu-item danger" onClick={() => (close(), void deleteClass(c))}>
                  <Trash2 size={16} /> Delete class…
                </button>
              </>
            )}
          </MenuButton>
        )}
      </div>
      {c.archived && (
        <div className="withdrew-banner past-banner">
          <b>In Past classes</b>
          <span>
            You moved {c.code} to Past classes{c.archived.at ? ` (${shortDate(dayOf(c.archived.at))})` : ''}. Its upcoming work, reminders and class checks are off; its work, grades and files stay here until you delete it.
          </span>
          <button className="btn sm" onClick={() => void setArchived(c, false)}>
            Back to my classes
          </button>
          <button className="btn sm danger" onClick={() => void deleteClass(c)}>
            Delete class
          </button>
        </div>
      )}
      {pastClass && !c.archived && (
        <div className="withdrew-banner past-banner">
          <b>Ended</b>
          <span>
            {c.code} ended {shortDate(String(c.end).slice(0, 10))}, so it’s hidden from your class list (find it under Past classes). Its work, grades and files stay here until you delete it.
          </span>
          <button className="btn sm danger" onClick={() => void deleteClass(c)}>
            Delete class
          </button>
        </div>
      )}
      {c.withdrawn && (
        <div className="withdrew-banner">
          <b>Dropped</b>
          <span>
            {c.withdrawn.by === 'grade' ? 'Your class site shows a withdrawal grade for this class' : (c.withdrawn.by as string) === 'access' ? 'Your class site no longer lets you into this class, so Kea treats it as dropped' : 'You dropped this class'}
            {` (${shortDate(dayOf(c.withdrawn.at))})`}. Its upcoming work, reminders and alerts are off; its past work, grades and files stay here.
          </span>
          <button className="btn sm" onClick={() => setWithdrawn(c, false)}>
            Undo
          </button>
          <button className="btn sm danger" onClick={() => void deleteClass(c)}>
            Delete class
          </button>
        </div>
      )}
      {/* Your instructor's comments come first: the first thing to see and act on in a class. */}
      {grades && <FeedbackFirst courseId={c.id} grades={grades} />}
      {/* What needs doing first, above the fold: missing work and today's. */}
      {tab === 'weeks' && items && (missing.length > 0 || dueToday.length > 0) && (
        <div className="cls-now">
          {missing.length > 0 && (
            <section className="miss-box">
              <div className="miss-head static">
                <AlertTriangle size={16} /> <b>{missing.length} missing</b>
              </div>
              <div className="sch-list">
                {missingShown.shown.map((i) => (
                  <ItemRow key={i.id} ctx={ctx} it={i} showCourse={false} showDate />
                ))}
              </div>
              {missingShown.hidden > 0 && (
                <button className="link-btn sm cls-more" onClick={() => setMissingOpen(true)}>
                  Show all {missing.length} <ChevronDown size={13} />
                </button>
              )}
              {missingOpen && missing.length > 6 && (
                <button className="link-btn sm cls-more" onClick={() => setMissingOpen(false)}>
                  Show fewer
                </button>
              )}
            </section>
          )}
          {dueToday.length > 0 && (
            <section>
              <h2 className="sch-h2">Due today</h2>
              <div className="sch-list">
                {dueToday.map((i) => (
                  <ItemRow key={i.id} ctx={ctx} it={i} showCourse={false} />
                ))}
              </div>
            </section>
          )}
        </div>
      )}
      {/* Study with chapters, or with the syllabus's outcomes or tests to work from (the whole class); the Textbook
          index (the real book's chapters) once there are chapters. (Kea 0.118: Kea no longer writes readings.) */}
      {/* A class made with "Make your own class": while it's being made (or making it stopped), that state (MadeClass.tsx).
          Once ready it has the same Study page as a scanned class (Kea 0.180, owner 2026-12-16). */}
      {madeByYou && <MadeMap c={c} />}
      {(c.chapters.length > 0 || (c.outcomes ?? 0) > 0 || (c.tests ?? 0) > 0) && (
        <div className="cls-go">
          {(c.chapters.length > 0 || (c.outcomes ?? 0) > 0 || (c.tests ?? 0) > 0) && (
            <button className="cls-go-btn" style={{ ['--k' as any]: ctx.colors.course(c.id) }} onClick={() => openClassStudy(c, c.chapters.map((ch) => ch.label))}>
              <ClipboardCheck size={20} />
              <span>
                <b>Study</b>
                <span className="muted">{c.chapters.length ? 'Practice questions by chapter and topic' : 'Practice questions for the whole class'}</span>
                {/* (A real class: its must-know ideas so far, the same bar as on the Study page.) */}
                <IdeasBar courseId={c.id} label={c.code} className="cls-go-bar" words />
              </span>
            </button>
          )}
          {c.chapters.length > 0 && (
            <button className="cls-go-btn" style={{ ['--k' as any]: ctx.colors.course(c.id) }} onClick={() => useScholar.getState().set({ study: `readings:${c.id}` })}>
              <BookOpen size={20} />
              <span>
                <b>{c.synthetic ? 'Chapters' : 'Textbook'}</b>
                <span className="muted">{c.synthetic ? `${c.chapters.length} chapter${c.chapters.length === 1 ? '' : 's'}: what each covers, with open readings` : `${c.chapters.length} chapter${c.chapters.length === 1 ? '' : 's'}: what each covers`}</span>
              </span>
            </button>
          )}
        </div>
      )}
      {tab !== 'weeks' && (
        <button className="link-btn sm cls-back" onClick={() => setTab('weeks')}>
          <ChevronLeft size={14} /> Week by week
        </button>
      )}
      {tab === 'weeks' && (
        <>
          <KeyDates ctx={ctx} c={c} />
          <DatesToCheck code={c.code} />
          <ClassNews code={c.code} />
          <WeeksView ctx={ctx} c={c} madeByYou={madeByYou} />
        </>
      )}
      {tab === 'grades' &&
        (!grades || !grades.items.length ? (
          <div className="sch-empty">No grades yet. They appear after Kea's next check of your class site.</div>
        ) : (
          <div className="gr-list">
            {grades.items.map((g) => (
              <div key={g.id} className="gr-row">
                <div className="gr-main">
                  <div className="gr-title">{g.title}</div>
                  {g.comment && <div className="gr-comment">{g.comment}</div>}
                </div>
                <div className="gr-score">
                  <GradeText as="b" percent={g.percent} text={g.percent != null ? `${g.percent}%` : g.shown} />
                  {g.score && <span className="muted">{g.score}</span>}
                </div>
              </div>
            ))}
            {grades.url && (
              <button className="btn sm" style={{ alignSelf: 'flex-start', marginTop: 8 }} onClick={() => openLink(grades.url)}>
                <ExternalLink size={13} /> Grades on the class site
              </button>
            )}
          </div>
        ))}
    </div>
  );
}

/** The class's textbook as an index of the real book: each chapter, what it covers, and the class's own link to it. */
function Textbook({ c }: { c: ScholarCourseDetail }) {
  if (!c.chapters.length) return <div className="sch-empty">No chapters yet. They appear after the class is scanned.</div>;
  return (
    <div className="tb-list">
      {c.synthetic ? (
        <div className="muted tb-note">Your class’s chapters, in the order they build on each other: what each covers and its open reading. To learn one, study it: anything you don’t know yet is taught beside the question.</div>
      ) : (
        <>
          <div className="muted tb-note">The chapters of your class’s textbook and what each covers. Read them in your own book or on the class site.</div>
          <RealBook courseId={c.id} />
        </>
      )}
      <ul className="tb-brief-list">
        {c.chapters.map((ch) => (
          <TextbookChapter key={ch.label} ch={ch} synthetic={!!c.synthetic} />
        ))}
      </ul>
    </div>
  );
}
/** The class's real textbook, remembered on this device: type its ISBN and Kea checks that the book exists. */
function RealBook({ courseId }: { courseId: string }) {
  const key = `kea.realBook.${courseId}`;
  const read = () => {
    try {
      return JSON.parse(localStorage.getItem(key) || 'null') as { isbn: string; title: string; by: string } | null;
    } catch {
      return null;
    }
  };
  const [book, setBook] = useState(read);
  const [isbn, setIsbn] = useState('');
  const [busy, setBusy] = useState(false);
  const link = async () => {
    const q = isbn.replace(/[\s-]/g, '');
    if (!/^(\d{9}[\dXx]|\d{13})$/.test(q)) return toast('That doesn’t look like an ISBN (10 or 13 digits).', 'error');
    setBusy(true);
    try {
      const r = await api.citeLookup(q);
      const b = { isbn: q, title: r?.title || 'Untitled', by: (r?.authors || []).map((a: any) => [a.first, a.last].filter(Boolean).join(' ')).filter(Boolean).join(', ') };
      try {
        localStorage.setItem(key, JSON.stringify(b));
      } catch {}
      setBook(b);
      setIsbn('');
    } catch (err: any) {
      toast(err?.message || 'Kea couldn’t find a book with that ISBN.', 'error');
    } finally {
      setBusy(false);
    }
  };
  const clear = () => {
    try {
      localStorage.removeItem(key);
    } catch {}
    setBook(null);
  };
  return (
    <div className="tb-real">
      {book ? (
        <>
          <BookOpen size={14} /> <b>{book.title}</b>
          {book.by ? ` · ${book.by}` : ''} · ISBN {book.isbn}
          <button className="btn sm ghost" onClick={clear}>
            Remove
          </button>
        </>
      ) : (
        <>
          <input className="input sm" value={isbn} placeholder="Your real textbook’s ISBN" onChange={(e) => setIsbn(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && link()} />
          <button className="btn sm" onClick={link} disabled={busy || !isbn.trim()}>
            Link textbook
          </button>
        </>
      )}
    </div>
  );
}
/**
 * One chapter in the brief chapter list: its name and one short line of what it covers, with the real readings (the
 * open reading Kea found, the class's own file) as small links. No folds and no full section lists (owner, 2026-12-11).
 */
function TextbookChapter({ ch, synthetic = false }: { ch: ScholarCourseDetail['chapters'][number]; synthetic?: boolean }) {
  const brief = chapterBrief(ch.summary, ch.sections);
  // (A summary longer than its brief opens in place with More / Less, not only as a tooltip.)
  const [more, setMore] = useState(false);
  const longer = !!ch.summary && !!brief && ch.summary.length > brief.length;
  // The class numbers its chapters its own way (often from the instructor's slides), and the eBook may differ: the
  // scan's reading label says where to go in the book ("go to Ch 26: …"). Say so beside the name when the numbers
  // differ (2026-12-13 review: "Kea Ch 25 is book Ch 26").
  const bookCh = bookChapter(ch.readingLabel);
  const ownCh = (/(\d+)/.exec(ch.label) || [])[1];
  const differs = !!bookCh && !!ownCh && bookCh !== ownCh;
  const name = `${ch.label}${ch.title ? `: ${ch.title}` : ''}`;
  return (
    <li className="tb-ch">
      <div className="tb-text">
        <div className="tb-title" title={name}>
          {name}
        </div>
        {differs && (
          <div className="muted" style={{ fontSize: 12.5 }} title="Your textbook numbers this chapter differently from the class">
            In your textbook this is Ch {bookCh}.
          </div>
        )}
        {brief && (
          <div className="tb-brief">
            {more && longer ? ch.summary : brief}
            {longer && (
              <>
                {' '}
                <button className="link-btn sm" onClick={() => setMore(!more)} aria-expanded={more}>
                  {more ? 'Less' : 'More'}
                </button>
              </>
            )}
          </div>
        )}
      </div>
      {ch.readingUrl ? (
        <div className="tb-links">
          <button className="link-btn" onClick={() => openLink(ch.readingUrl!)} title={ch.readingUrl}>
            <ExternalLink size={12} /> {ch.readingLabel || 'Open reading'}
          </button>
        </div>
      ) : (
        synthetic && (
          <div className="tb-links">
            <span className="muted">No open reading for this chapter: you learn it in practice, with a lesson beside any question you don’t know.</span>
          </div>
        )
      )}
    </li>
  );
}

/**
 * The one assignment folder that is this item, or null when there isn't exactly one: the same name first, then the
 * same words with the same numbers ("Lab 1" is "Lab 1 Report", never "Lab 10 Report" or "Lab 11").
 */
function matchFolder<F extends { name: string }>(folders: F[], title: string): F | null {
  const words = (s: string) =>
    s
      .toLowerCase()
      .replace(/([a-z])(\d)/g, '$1 $2')
      .replace(/(\d)([a-z])/g, '$1 $2')
      .split(/[^a-z0-9]+/)
      .filter(Boolean)
      // ("02" is 2.)
      .map((x) => (/^\d+$/.test(x) ? String(Number(x)) : x));
  const norm = (s: string) => words(s).join(' ');
  const exact = folders.filter((f) => norm(f.name) === norm(title));
  if (exact.length) return exact.length === 1 ? exact[0] : null;
  const nums = (w: string[]) => w.filter((x) => /^\d+$/.test(x)).map(Number).join(',');
  const tw = words(title);
  const close = folders.filter((f) => {
    const fw = words(f.name);
    // Every number the same, in the same order.
    if (nums(fw) !== nums(tw)) return false;
    // Every word of the shorter name is a whole word of the longer one (and not only its numbers).
    const [short, long] = fw.length <= tw.length ? [fw, tw] : [tw, fw];
    return short.some((x) => !/^\d+$/.test(x)) && short.every((x) => long.includes(x));
  });
  return close.length === 1 ? close[0] : null;
}

// ---------- The item panel ----------
// Tests whose detail panel has "Study for this" (Kea 0.117.3, the owner's request): the questions Kea made for that
// test, straight into the Study stream. The class's own Study button is unchanged.
const STUDY_FOR = new Set(['quiz', 'exam', 'final_exam', 'midterm', 'pre_lab_quiz', 'lab_practical']);

/**
 * Study for one test: its own practice questions (every practice exam Kea made for it, each question once); with none
 * yet, the chapters it covers; with neither, Kea is asked to make its practice exam.
 */
function StudyForTest({ it }: { it: ScholarItem }) {
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      const p = await api.scholar.testPool({ courseId: it.courseId, itemId: it.id });
      // (The test's own Study page: its chapters ticked, how ready you are, and a practice test. openStudyFor.ts.)
      if (testChapters(it).length) return void openStudyForItem(it);
      // (No chapters known for it: its own practice questions, as before.)
      const title = it.title;
      if (p.keys.length) return openStream({ courseId: it.courseId, code: it.courseCode, chapters: [], keys: p.keys, title });
      await api.scholar.studyMake({ kind: 'exam', courseId: it.courseId, itemId: it.id, count: 25, mode: 'mix' });
      useScholar.getState().set({ version: useScholar.getState().version + 1 });
      toast(`Kea is making practice questions for ${it.title}. They’re usually ready in a few minutes; press Study for this again then.`, 'success');
    } catch (err: any) {
      toast(String(err?.message || err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <button className="btn tonal" disabled={busy} onClick={go} title="Practice the questions Kea made for this test">
      <GraduationCap size={15} /> Study for this
    </button>
  );
}

function ItemPanel({ ctx, item: it, onClose }: { ctx: Ctx; item: ScholarItem; onClose(): void }) {
  // (Some items' only description is their own title: nothing more to say.)
  // (Nor one that only repeats the title and the date: "Saturday, October 24, 2026 11:59 PM: <title> due".)
  const restOf = (t: string) =>
    t
      .replace(it.title, '')
      .replace(/\b(mon|tues|wednes|thurs|fri|satur|sun)day\b|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?|\b\d{1,4}\b|\b(am|pm|due)\b|[,:.\s-]/gi, '')
      .trim();
  const instructions = [it.description, it.sourceWording].find((t) => t && t.trim() !== it.title.trim() && restOf(t).length > 12) || '';
  // What a test is like ("Exam format: essay, multiple choice…"); the rest of its study focus stays internal and goes
  // into practice exams and flashcards instead of a wall of topics here.
  const format = it.studyFocus.find((f) => /^(exam |test |quiz )?format\b/i.test(f));
  // What the instructor said to know for it (besides its format), shown plainly.
  const toKnow = it.studyFocus.filter((f) => f !== format && f.trim());
  // (With a guide, its topic, goal and notes say it; and a stub of the class site's text adds nothing.)
  const guide = useGuides()?.[it.id];
  // Only chapters that are its own, for work Study fits (itemRules.studyChapters): never a week's chapter guessed for a
  // reminder or a handout.
  const practiceChapters = studyChapters(it);
  const practice = practiceChapters.length > 0;
  const missing = isMissing(it);
  // Its main button, the platforms it's done on, its own document and every other link, each once (itemRules.panelLinks:
  // nothing for locked work; a hand-in link that isn't its main button stays under More; never a quiz on a discussion).
  const { quick: q0, platforms, doc, rest } = useMemo(() => panelLinks(it, guide), [it, guide]);
  const quick = q0 ? primaryLink(it) : null;
  const handIn = handInText(it);
  const doneOn = platformLine(it);
  const cat = categoryOf(it.type);
  // Handing in a file from here: pick it, and Kea opens this assignment's folder page with the file attached.
  const handInFile = async () => {
    const files = await api.openDialog({ title: 'Choose the file to hand in', filters: [{ name: 'Documents', extensions: ['pdf', 'docx', 'doc', 'pptx', 'xlsx', 'png', 'jpg', 'jpeg', 'txt'] }] }).catch(() => []);
    const file = files?.[0]?.path;
    if (!file) return;
    try {
      const targets = await api.scholar.handInTargets();
      const course = targets.find((t) => t.code === it.courseCode);
      // The folder Kea already knows from this work's own hand-in link (D2L ?db=, Canvas /assignments/), then by name.
      const known = folderIdOf(quick?.url);
      const folder = course ? course.folders.find((f) => known && String(f.id) === known) || matchFolder(course.folders, it.title) : null;
      // Not one clear folder: the student picks it, from this class's folders.
      if (!course || !folder) return setPickFile(file);
      const r = await api.scholar.handIn(course.ou, folder.id, file);
      toast(r.attached ? 'Your file is attached on the hand-in page. Check it there, then press Submit.' : 'The hand-in page is open. Add your file there, then press Submit.', 'success');
    } catch (err: any) {
      toast(`Kea couldn’t open the hand-in page: ${String(err?.message || err)}`, 'error');
    }
  };
  const [pickFile, setPickFile] = useState<string | null>(null);
  useEffect(() => setPickFile(null), [it.id]);
  // The lab a discussion is built on, or the other half of the discussion: opened in this panel.
  const openRelated = async (id: string, date: string) => {
    const found = (await api.scholar.items({ from: date, to: date }).catch(() => [] as ScholarItem[])).find((x) => x.id === id);
    if (found) ctx.open(found);
  };
  // A guide step's other work ("Finish Lab report #9 first"), by its id: opened in this panel.
  const openItem = async (id: string) => {
    const known = (it.related || []).find((r) => r.id === id);
    if (known) return openRelated(id, known.date);
    const day = parse(it.date);
    const found = (await api.scholar.items({ from: iso(addDays(day, -60)), to: iso(addDays(day, 60)), courseId: it.courseId }).catch(() => [] as ScholarItem[])).find((x) => x.id === id);
    if (found) ctx.open(found);
    else toast('Kea couldn’t find that work on your calendar any more.', 'error');
  };
  return (
    <aside className="sch-panel" style={{ ['--kc' as any]: ctx.colors.item(it) }}>
      {/* (Its folding sections: the guide's steps first and open, the rest closed until opened.) */}
      <FoldGroup screen="item">
      <div className="sch-panel-head">
        <span className="sch-chip" style={{ borderColor: ctx.colors.course(it.courseId), color: ctx.colors.course(it.courseId) }}>
          {it.courseCode}
        </span>
        <span className="sch-type" style={{ color: ctx.colors.type(it.type) }} title={cat.label}>
          {typeLabel(it)}
        </span>
        <button className="icon-btn sm" onClick={onClose} title="Close">
          <X size={16} />
        </button>
      </div>
      <h2 className="sch-panel-title">{it.title}</h2>
      {missing && (
        <div className="miss-banner">
          <AlertTriangle size={15} /> Missing: this was due {/^(Today|Tomorrow|Yesterday)$/.test(dayName(it.date)) ? dayName(it.date).toLowerCase() : `on ${dayName(it.date)}`}
          {it.due ? ` at ${clock(it.due)}` : ''}, and it isn’t checked off.
          {classSiteTag(it) ? ` ${classSiteTag(it)}. Check it off if you’re done.` : ' Check it off if you already did it.'}
        </div>
      )}
      {!it.done && hasGrade(it) && (
        <div className={`grade-banner ${gradeLevel(it.handScore) || ''}`}>
          <CheckCircle2 size={15} /> {classSiteTag(it)}. It stays on your list until you check it off, so you can read your instructor’s feedback first.
        </div>
      )}
      <div className="pn-facts">
        <div>
          <Clock size={14} />
          <span>
            {dayName(it.date)}
            {it.dateEnd && it.dateEnd !== it.date ? ` – ${shortDate(it.dateEnd)}` : ''}
            {it.due ? `, due ${clock(it.due)}` : it.start ? `, ${clock(it.start)}${it.end ? `–${clock(it.end)}` : ''}` : ''}
            {it.points ? ` · ${it.points} points` : ''}
          </span>
        </div>
        {extendedInfo(it) && (
          <div className="pn-ext">
            <CalendarClock size={14} />
            <span>{extendedInfo(it)!.text}</span>
          </div>
        )}
        {it.location && (
          <div>
            <MapPin size={14} />
            <span>
              {it.location}
              {it.locationUsual && <span className="muted"> (usual room)</span>}
            </span>
          </div>
        )}
        {it.module && (
          <div>
            <FolderInput size={14} />
            <span>{it.module}</span>
          </div>
        )}
        {doneOn && (
          <div>
            <Globe size={14} />
            <span>{doneOn}</span>
          </div>
        )}
        {handIn && (
          <div>
            <Upload size={14} />
            <span>{handIn.opens && it.opensAt ? <b>Opens {opensText(it.opensAt)}</b> : handIn.muted ? <span className="muted">{handIn.text}</span> : handIn.text}</span>
          </div>
        )}
      </div>
      <div className="pn-actions">
        {STUDY_FOR.has(it.type) && <StudyForTest it={it} />}
        {TODO.has(it.type) && (
          <button className={`btn ${isDone(it) ? '' : 'tonal'}`} onClick={() => ctx.toggleDone(it)}>
            {isDone(it) ? <CheckCircle2 size={16} /> : <Circle size={16} />} {it.done ? 'Done' : 'Mark as done'}
          </button>
        )}
        {quick && (
          <button className="btn primary" onClick={() => openLink(quick.url)}>
            <quick.icon size={15} /> {quickVerb(quick)}
          </button>
        )}
        {platforms.map((l) => (
            <button key={l.url} className="btn" onClick={() => openLink(l.url)} title="Through your class's own link, so the platform knows which class it is">
              <Globe size={15} /> {platformName(`${l.label} ${l.url}`) ? `Open ${platformName(`${l.label} ${l.url}`)}` : shorten(l.label, 30)}
            </button>
          ))}
        {doc && (
          <button className="btn" onClick={() => openLink(doc.url)} title={doc.label}>
            <FileText size={15} /> Open assignment
          </button>
        )}
        {quick?.kind === 'folder' && (
          <button className="btn" onClick={handInFile} title="Choose a file; Kea attaches it on the hand-in page, and you press Submit there">
            <Upload size={15} /> Hand in a file…
          </button>
        )}
      </div>
      {pickFile && (
        <div className="pn-handin-pick">
          <HandInPicker path={pickFile} dirty={false} only={it.courseCode} title={it.title} close={() => setPickFile(null)} />
          <button className="btn sm" onClick={() => setPickFile(null)}>
            Cancel
          </button>
        </div>
      )}
      {(() => {
        // The same lab's parts in the lab's order (pre-lab, handout, session, report, discussion), then the other half
        // of a discussion and work on the same topic: each opens in this panel.
        const rel = it.related || [];
        const lab = rel.filter((r) => r.why === 'lab' && r.group);
        const other = rel.filter((r) => !(r.why === 'lab' && r.group));
        if (!rel.length) return null;
        return (
          <div className="pn-related">
            {lab.length > 0 && <div className="tb-h">{lab[0].group}: the whole lab</div>}
            {[...lab, ...other].map((r) => {
              const t = relatedText(r);
              return (
                <button key={r.id} className={`pn-rel ${r.done ? 'done' : ''}`} onClick={() => openRelated(r.id, r.date)} title="Open it">
                  {r.done ? <CheckCircle2 size={14} /> : <Link2 size={14} />}
                  <span>
                    {t.prefix}
                    <b>{t.title}</b> · {typeLabel(r)} · {shortDate(r.date)}
                  </span>
                </button>
              );
            })}
          </div>
        );
      })()}
      {format && <p className="pn-format">{format.replace(/^(exam |test |quiz )?format:\s*/i, 'Format: ')}</p>}
      {/* How to do it, step by step (Claude's guide, written ahead of time). */}
      <AssignmentGuide it={it} raw={instructions} onOpen={openLink} onItem={openItem} />
      {it.readings.length > 0 && (
        <section className="pn-readings">
          <div className="tb-h">
            {TEST.has(it.type) ? 'Covers' : it.readings.every((r) => r.inferred) ? 'This week’s chapters' : 'Chapters'}
          </div>
          <ul className="tb-brief-list compact">
            {it.readings.map((r) => {
              const brief = chapterBrief(r.summary);
              const name = `${r.chapter}${r.title ? `: ${r.title}` : ''}`;
              return (
                <li key={r.chapter} className="tb-ch">
                  <div className="tb-text">
                    <div className="tb-title" title={name}>
                      {name}
                    </div>
                    {brief && <div className="tb-brief">{brief}</div>}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {!guide && toKnow.length > 0 && (
        <section>
          <div className="tb-h">What to know</div>
          <ul className="pn-know">
            {toKnow.slice(0, 12).map((f, i) => (
              <li key={i}>{f}</li>
            ))}
          </ul>
        </section>
      )}
      {practice && (
        <section className="st-box">
          <div className="tb-h">Study for this</div>
          <button
            className="btn primary sm"
            onClick={() => void openStudyForItem(it)}
          >
            <ClipboardCheck size={14} /> Study {practiceChapters.map((c) => c.replace(/^Chapter /, 'Ch ')).join(', ')}
          </button>
          <div className="muted st-hint">
            Opens the Study page for {practiceChapters.length === 1 ? 'this chapter' : 'these chapters'}: practice questions by topic, each with a worked walkthrough, and a practice test to see where you stand.
          </div>
        </section>
      )}
      <LinkGroups links={rest} />
      {/* The class site's own wording (and rubric), folded. */}
      {(!guide || instructions.length >= 200) && <OriginalWording text={instructions} />}
      <ItemHistory key={it.id} id={it.id} />
      {(it.instructor || it.contact) && (
        <section>
          <div className="tb-h">Contact</div>
          <div className="pn-contact">
            {it.instructor && <span>{it.instructor}</span>}
            {it.contact && (
              <span className="muted pn-select" title="Select to copy">
                {it.contact}
              </span>
            )}
          </div>
        </section>
      )}
      </FoldGroup>
    </aside>
  );
}

// ---------- Adding a class ----------
function AddClass({ first }: { first: boolean }) {
  const showHub = usePackOn('school');
  // Every class site goes on the same calendar: a school's that's already connected is added beside it.
  const [sites, setSites] = useState<ScholarSite[] | null>(null);
  useEffect(() => {
    api.scholar.sites().then(setSites).catch(() => setSites([]));
  }, []);
  const connected = (sites || []).filter((x) => x.home);
  // Setting up: the first site with no class site yet (the first site, before any), or a new one.
  const [target, setTarget] = useState<string | undefined>(undefined);
  const fromSchool = async (another: boolean) => {
    if (another) {
      try {
        const r = await api.scholar.addSite();
        setSites(r.sites);
        setTarget(r.id);
      } catch (err: any) {
        return toast(err.message, 'error');
      }
    } else setTarget((sites || []).find((x) => !x.home && x.first)?.id);
    setGate(true);
  };
  const [gate, setGate] = useState(false);
  const [other, setOther] = useState(false);
  // Make your own class (MakeClass.tsx): open straight away when a class is already being made.
  const [mine, setMine] = useState(false);
  useEffect(() => {
    api.scholar.ownClass
      .list()
      .then((l) => l.some((b) => b.status !== 'done') && setMine(true))
      .catch(() => {});
  }, []);
  // How a class site is added depends on the AI chosen in Settings → AI:
  //   - a Claude plan or an API key or model of the person's own: the scan's setup (Setup.tsx), on that AI;
  //   - Codex, Gemini or Antigravity, or no AI yet: the class site is linked and the class sync keeps the classes
  //     current with no AI; with no AI yet, one line offers to set one up for what needs it.
  // An account that has scans through the Kea account (the Kea owner's, and the ones the owner marked) is offered
  // that scan as before.
  const engine = useSetting<string>('ai.engine') || 'kea-account';
  const ownPlan = engine === 'claude-code';
  const scansOnOwn = ownPlan || engine === 'api';
  // (The person's own events are another pack's: offered only while something adds them to the Calendar.)
  const ownEvents = usePackSlotFilled('calendar.add');
  // Signed out, one clear first step (2026-12-13 review: all four doors were locked with no word why).
  const hub = useHubStatus();
  const signedOut = !!hub && !hub.signedIn;
  const viaAccount = accountScans(hub);
  const bringIn = async () => {
    const folder = await api.openFolderDialog();
    if (!folder) return;
    try {
      await api.scholar.importExisting(folder, target);
      toast('Classes brought in.', 'success');
      goPlace('calendar');
      reloadScholar();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  };
  return (
    <div className="sch-page">
      <h1 className="sch-title">{first ? 'Add your first class' : 'Add a class'}</h1>
      <p className="sch-sub">
        Each class gets its own calendar, chapters and practice questions.
        {first && ownEvents && (
          <>
            {' '}No classes? You can still keep birthdays, appointments and reminders on your Kea calendar:{' '}
            <button className="link-btn" onClick={() => goPlace('event')}>
              Add an event
            </button>
          </>
        )}
      </p>
      {signedOut && (
        <div className="add-signin">
          <div>
            <b>Sign in (free) to keep your classes on all your devices</b>
            <span className="muted">Your Kea account is free, with Google or Microsoft. It joins a class with a code and keeps your classes on your other computers and your phone.</span>
          </div>
          <button className="btn primary" onClick={() => void signInWithGoogle()}>
            Sign in (free)
          </button>
        </div>
      )}
      <div className="add-cards">
        {showHub && (
          <button className="add-card" onClick={() => useScholar.getState().set({ view: { name: 'hub' } })}>
            <Users size={26} />
            <div className="add-name">With a class code</div>
            <div className="add-desc">Your instructor gave you a code or an invite link for a class on Kea. Its sessions, study sets and leaderboard come with it.</div>
            <div className="add-needs">Needs: a free Kea account.</div>
          </button>
        )}
        {connected.length ? (
          <button className="add-card" onClick={() => fromSchool(true)} disabled={gate}>
            <GraduationCap size={26} />
            <div className="add-name">Add another class site</div>
            <div className="add-desc">Another school or class site. Its classes go on the same calendar and class list, each marked with where it's from.</div>
          </button>
        ) : (
          <button className="add-card" onClick={() => fromSchool(false)}>
            <GraduationCap size={26} />
            <div className="add-name">From your school</div>
            <div className="add-desc">Kea keeps your assignments, tests, readings and announcements up to date from your class site.</div>
          </button>
        )}
        <button className="add-card" onClick={() => setOther(true)}>
          <Monitor size={26} />
          <div className="add-name">From another device</div>
          <div className="add-desc">Already use Kea on another computer? Bring its classes here from where it syncs (Kea cloud, a drive or a folder). Only one device scans, so nothing is scanned twice.</div>
          <div className="add-needs">Needs: the same Kea account, or the same drive, on both computers.</div>
        </button>
        <button className={`add-card ${mine ? 'on' : ''}`} onClick={() => setMine(!mine)} aria-expanded={mine}>
          <Sparkles size={26} />
          <div className="add-name">Make your own class</div>
          <div className="add-desc">Any topic, at your level, self-paced and sized by the hours you want to put in. Your own AI plans the chapters, shows you a map of the class to look over, then writes the practice questions, with real open readings.</div>
          <MakeClassNeeds />
        </button>
      </div>
      {mine && <MakeClass />}
      {other && (
        <div className="gate">
          <h2>Bring in classes from another device</h2>
          <p>Kea looks in Kea cloud and the drives on this computer for the classes your other device shares. Use the same Kea account (or drive account) on both, with Kea open on the other one.</p>
          <FromAnotherDevice onDone={() => goPlace('calendar')} />
        </div>
      )}
      {gate && (
        <div className="gate">
          {viaAccount && ownPlan ? (
            <>
              <h2>Scan your classes with your own Claude plan</h2>
              <p>
                A class's first scan reads its syllabus, modules, assignments and tests once, on your own Claude plan (Settings → AI). After that, Kea checks your classes itself every
                morning and only asks again about classes where something changed. Announcements are checked every half hour by Kea alone.
              </p>
              <SetupWizard target={target} onDone={() => useScholar.getState().set({ view: { name: 'scans' } })} />
              <AccountScan />
            </>
          ) : viaAccount ? (
            <>
              <h2>Add your classes from your school</h2>
              <p>
                Kea reads each class's syllabus, modules, assignments and tests once, through your Kea account, and gets the dates exactly right. After that it checks your classes
                itself every morning, and announcements every half hour. Kea signs in to your class site with the details you save here; it only shows you a window if your school
                asks for a code.
              </p>
              <AccountScan />
              <details className="gate-adv">
                <summary>Use an AI of your own instead (advanced)</summary>
                <p className="muted">Scans then run on your own Claude plan, or on an API key or model of your own. Choose it in Settings → AI.</p>
                <SetupWizard target={target} onDone={() => useScholar.getState().set({ view: { name: 'scans' } })} />
              </details>
            </>
          ) : scansOnOwn ? (
            <>
              <h2>Scan your classes with your own AI</h2>
              <p>
                A class's first scan reads its syllabus, modules, assignments and tests once, on the AI chosen in Settings → AI. After that, Kea checks your classes itself every
                morning and only asks again about classes where something changed. Announcements are checked every half hour by Kea alone.
              </p>
              <SetupWizard target={target} onDone={() => useScholar.getState().set({ view: { name: 'scans' } })} />
            </>
          ) : (
            <>
              <h2>Add your classes from your school</h2>
              <p>
                Link your class site and Kea keeps your classes, assignments, tests and dates up to date by itself, with no AI. Kea signs in to your class site with the details
                you save; it only shows you a window if your school asks for a code.
              </p>
              <LinkClassSite target={target} onDone={() => (goPlace('calendar'), reloadScholar())} />
              {engine === 'kea-account' && (
                <p className="gate-own-ai" data-testid="school-needs-ai">
                  Practice questions, lessons and assignment guides: Kea needs an AI of your own for this. Set one up now?{' '}
                  <button className="btn sm" onClick={() => openAiSetup()} data-testid="school-set-up-ai">
                    Set one up
                  </button>
                </p>
              )}
            </>
          )}
          <details className="gate-adv">
            <summary>Already use the Class Calendar Import skills?</summary>
            <p>Bring in the classes and study material they've already made. Your original folder isn't changed.</p>
            <button className="btn sm" onClick={bringIn}>
              <FolderInput size={14} /> Choose the Class Calendar Import folder…
            </button>
          </details>
        </div>
      )}
    </div>
  );
}

function Loading() {
  return (
    <div className="center-fill" style={{ minHeight: 200 }}>
      <div className="spinner" />
    </div>
  );
}

/** A grade, coloured by its letter: A dark green, B yellow-green, C yellow, D orange, F red. */
function GradeText({ percent, text, className, as = 'span' }: { percent: number | null | undefined; text?: string | null; className?: string; as?: 'span' | 'b' }) {
  const dark = useThemeDark();
  const Tag = as;
  return (
    <Tag className={className} style={{ color: gradeColor(percent, dark) }}>
      {text ?? `${percent}%`}
    </Tag>
  );
}
