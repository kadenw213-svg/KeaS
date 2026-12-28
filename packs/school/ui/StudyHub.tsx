// Studying a class: its chapters, each opening to its topics, and the class's bookmarked questions. Tick what to study
// and Start goes into the Study stream of those questions (StudyStream.tsx), which runs until Exit. Every chapter of
// the class ticked is the class in curriculum order, one chapter at a time. Opened from a class's Study button, a
// chapter, or a test (its chapters ticked already).
// Each chapter (and each of its topics) has a four-colour mastery bar (owner, 2026-12-08; MasteryBar.tsx) over every
// saved question in it: green right last time, yellow right only on the relearn after a miss, red missed last time and
// not recovered, grey never answered (study.cjs marksFrom, from the same answers Study already saves).
//
// A class with no questions at all (round 2 of the review: HIST 201 was a dead end, every chapter "No questions yet",
// Start greyed and the reason folded away) says so plainly at the top, with the way to get them right there: Kea's AI
// writing them (or signing in first, when that's what it needs), or the student's own flashcards.
//
// How ready you are (ux review 2026-12-13): at the top, a card per upcoming test (or, opened for one test, that test's
// card): "62% ready", the share of the test's questions mastered, its weakest topics, its last practice-test scores,
// Study for this test (its page, its chapters ticked) and Practice test (PracticeTest.tsx: a timed or untimed test with
// the score at the end). The rules are in studyReady.ts.
// A real class (Kea 0.173): its chapters, topics and tests show the bar of must-know ideas instead (ConceptBar.tsx:
// Mastered, Learning, Not started, and red only for an idea missed on a real test), from conceptStates.cjs.
// A class with a calendar is studied by week (owner, 2026-12-15): "Week 3 · Jan 20–26" with that week's chapters under
// it, this week first and open, the weeks ahead folded, the ones over in "Earlier weeks", chapters no week names in
// "Other chapters" (the rules: lib/studyWeeks.ts). A class with no weeks (and every made class) keeps the chapter list.
import { useEffect, useMemo, useState } from 'react';
import { Bookmark, Check, ClipboardCheck, GraduationCap, Target, ChevronDown, ChevronRight, Layers, Loader2, Minus, Play, Sparkles } from 'lucide-react';
import { api, ConceptCounts, ConceptMap, ConceptState, ConceptStates, PoolItem, ScholarChapter, ScholarItem } from '../../../src/core/packs/api/app';
import { ConceptBar, StateSwatch } from './ConceptBar';
import { addCounts, countsTotal, readyPct } from '../lib/conceptBar';
import { StudyWeek, WeekIn, groupWeeks, testWords, tickState, tickWeek, weekDates } from '../lib/studyWeeks';
import { useStudySide } from './StudySide';
import './styles/tutor.css';
import { toast } from '../../../src/core/packs/api/store';
import { useSetting } from '../../../src/core/packs/api/settings';
import { useScholar } from './scholarStore';
import { cantMakeWhy, openStudySet, useCanMake, useStudySets } from './Study';
import { openStream } from './StudyStream';
import { countMarks, MasteryBar, progressWords } from './MasteryBar';
import { STUDY_PAGE, studyPageId } from './studyIds';
import { ReviewNotesButton } from './notes/NoteReview';
import { chaptersSoon, testSoon } from '../../../src/lib/studyNotes';
import { HISTORY_KEY, PracticeHistory, SEP, TEST_KINDS, UpcomingTest, chapterRange, historyOf, pctOf, practiceId, preTickKeys, readiness, testChapters, testKeyOf, tickedTitle, topicKey, upcomingTests, weakSpots, whenWords } from './studyReady';
import './styles/studyReady.css';

export interface StudyScope {
  courseId: string;
  code: string;
  title: string;
  chapters: string[];
  /** The test or assignment it's for, when there is one. */
  itemId?: string;
  /** The chapters ticked when it opens (not given: every chapter given, as for a test or a reading). */
  selected?: string[];
  /** A class with no chapters: studied as a whole, its questions grouped by topic. */
  whole?: boolean;
}

/** Open the Study page for a scope (in the full-window player). */
export const openStudyHub = (scope: StudyScope) => useScholar.getState().set({ study: studyPageId(scope) });
/**
 * A class's Study page: every chapter, none ticked yet (or the ones given). `stream`: straight into the Study stream on
 * the chapters given instead (a chapter's own Study button).
 */
export const openClassStudy = (c: { id: string; code: string }, chapters: string[], selected?: string[], stream?: boolean) =>
  stream && selected?.length
    ? openStream({ courseId: c.id, code: c.code, chapters: selected })
    : openStudyHub({ courseId: c.id, code: c.code, title: 'Study', chapters, selected: selected || [], ...(chapters.length ? {} : { whole: true }) });
/** One test's Study page: its chapters ticked, its readiness card at the top. */
export const openTestStudy = (courseId: string, code: string, t: Pick<UpcomingTest, 'id' | 'title' | 'chapters'>) => openStudyHub({ courseId, code, title: t.title, chapters: t.chapters, itemId: t.id });
export const parseScope = (id: string): StudyScope | null => {
  try {
    return JSON.parse(decodeURIComponent(id.slice(STUDY_PAGE.length)));
  } catch {
    return null;
  }
};

const short = (label: string) => label.replace(/^Chapter /, 'Ch ');
/** The Bookmarked row's tick, kept with the topics'. */
const BOOKMARKS = `${SEP}bookmarks`;
/** The Weak spots row's tick. */
const WEAK = `${SEP}weak`;
const localDay = (d = new Date()) => d.toLocaleDateString('en-CA');
const dayShort = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** The class's tests (from the term's start, so a test page opened after its date finds its test, and each week shows its own). */
function useClassTests(courseId: string) {
  const version = useScholar((s) => s.version);
  const [items, setItems] = useState<ScholarItem[] | null>(null);
  useEffect(() => {
    let live = true;
    const from = new Date(Date.now() - 150 * 864e5);
    const to = new Date(Date.now() + 200 * 864e5);
    Promise.resolve()
      .then(() => api.scholar.items({ from: localDay(from), to: localDay(to), courseId }))
      .then((l) => live && setItems(l || []))
      .catch(() => live && setItems([]));
    return () => {
      live = false;
    };
  }, [courseId, version]);
  return items;
}

/**
 * One test's readiness card. `focused`: the test's own page (its chapters are ticked below already, so no Study for
 * this test button).
 */
function ReadyCard({ test, pool, courseId, code, focused, ideas }: { test: UpcomingTest; pool: PoolItem[]; courseId: string; code: string; focused?: boolean; /** A real class: the test's must-know ideas by state (null: none listed yet). */ ideas?: ConceptCounts | null }) {
  const r = useMemo(() => readiness(pool, test.chapters), [pool, test.chapters.join('|')]);
  const history = useSetting<PracticeHistory>(HISTORY_KEY);
  const sets = useStudySets();
  const mine = historyOf(history, courseId, testKeyOf({ itemId: test.id, chapters: test.chapters }));
  // Practice exams taken before practice tests (a set Kea made for this test, scored when it was taken).
  const older = (sets || []).filter((s) => s.itemId === test.id && s.kind === 'exam' && s.attempts > 0 && s.last);
  const scores = [...mine.map((e) => ({ at: e.at, pct: pctOf(e) })), ...older.map((s) => ({ at: s.last!.at, pct: pctOf({ right: s.last!.score, total: s.last!.total }) }))].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 3);
  const marks = { m: r.mastered, a: r.assisted, x: r.missed, n: r.notTried };
  const when = test.date ? whenWords(test.date) : '';
  const practice = () => openStudySet(practiceId({ courseId, code, title: test.title, itemId: test.id, chapters: test.chapters }));
  return (
    <div className={`ready-card ${focused ? 'focused' : ''}`}>
      {!focused && (
        <div className="ready-top">
          <GraduationCap size={14} />
          <b className="ready-title">{test.title}</b>
          <span className="muted">
            {chapterRange(test.chapters)}
            {when ? ` · ${when}` : ''}
          </span>
        </div>
      )}
      {ideas !== undefined ? (
        ideas && countsTotal(ideas) ? (
          <>
            <div className="ready-main" title="Ready = the share of this test’s must-know ideas you’ve mastered: right in a Practice test">
              <span className="ready-pct">{readyPct(ideas)}%</span>
              <span className="ready-word">ready</span>
            </div>
            <ConceptBar className="ready-cbar" counts={ideas} label={test.title} words />
            {focused && when && <div className="ready-why">The test {/ago$|^yesterday$/.test(when) ? 'was' : 'is'} {when}.</div>}
          </>
        ) : (
          null
        )
      ) : r.total ? (
        <>
          <div className="ready-main" title="Ready = the share of this test’s questions you’ve mastered: got right on your last try, without help">
            <span className="ready-pct">{r.pct}%</span>
            <span className="ready-word">ready</span>
            <MasteryBar className="ready-bar" marks={marks} label={test.title} />
          </div>
          <div className="ready-why muted">
            {r.mastered} of {r.total} questions on {chapterRange(test.chapters)} mastered (right on your last try, without help){focused && when ? ` · the test ${/ago$|^yesterday$/.test(when) ? 'was' : 'is'} ${when}` : ''}.
          </div>
          <div className="ready-weak">
            {r.weakest.length ? (
              <>
                <span className="muted">Practise first:</span> {r.weakest.slice(0, 3).join(' · ')}
              </>
            ) : r.mastered < r.total ? (
              <span className="muted">No weak topics yet: {r.notTried} question{r.notTried === 1 ? '' : 's'} not tried. A practice test shows where you stand.</span>
            ) : (
              <span className="muted">Every question mastered.</span>
            )}
          </div>
        </>
      ) : (
        null
      )}
      <div className="ready-acts">
        {!focused && (
          <button className="btn sm primary" onClick={() => openTestStudy(courseId, code, test)}>
            <Play size={13} /> Study for this test
          </button>
        )}
        <button className={`btn sm ${focused ? 'primary' : ''}`} disabled={!r.total} onClick={practice} title={r.total ? 'Questions from this test’s chapters, your score at the end, like the real test' : 'A practice test draws on this test’s practice questions: study its chapters first'}>
          <ClipboardCheck size={13} /> Practice test
        </button>
        {/* (Cover and recall on the student's own notes, once the test is at most 14 days away.) */}
        {test.date && testSoon(test.date, localDay()) && <ReviewNotesButton code={code} chapters={test.chapters} />}
        {scores.length > 0 && (
          <span className="muted ready-last">
            Last practice test{scores.length === 1 ? '' : 's'}: {scores.map((s) => `${s.pct}% (${dayShort(s.at)})`).join(', ')}
          </span>
        )}
      </div>
    </div>
  );
}

/**
 * A chapter's ideas (its concept map), each with "Teach me this": Kea's lesson on that idea, in the pane beside the
 * page (Tutor.tsx). Folded until asked for. A chapter with no map yet gets one written first (internet needed).
 */
function ChapterConcepts({ code, chapter, courseId, states }: { code: string; chapter: string; courseId: string; /** Each must-know idea's state on the bar, by concept id. */ states?: Map<string, ConceptState> }) {
  const side = useStudySide();
  const [open, setOpen] = useState(false);
  const [map, setMap] = useState<ConceptMap | null | undefined>(undefined);
  const [saved, setSaved] = useState<Record<string, boolean>>({});
  const [building, setBuilding] = useState(false);
  const [why, setWhy] = useState('');
  useEffect(() => {
    if (!open || !api.scholar.conceptMap) return;
    let live = true;
    api.scholar.conceptMap(code, chapter).then((r) => live && setMap(r?.map || null)).catch(() => live && setMap(null));
    api.scholar.lessonSaved?.(code, chapter).then((s) => live && setSaved(s || {})).catch(() => {});
    return () => {
      live = false;
    };
  }, [open, code, chapter, side?.tutoring?.conceptId]);
  if (!api.scholar.conceptMap || !api.scholar.lessonOpen || !side?.tutor || !code) return null;
  const build = async () => {
    setBuilding(true);
    setWhy('');
    const r = await api.scholar.conceptMap!(code, chapter, true).catch(() => null);
    setBuilding(false);
    setMap(r?.map || null);
    if (!r?.map) setWhy(r?.skipped === 'offline' ? 'Lessons need internet.' : r?.skipped === 'nothing' ? 'Kea has no files or study guide for this chapter yet.' : r?.error || 'Kea couldn’t list this chapter’s ideas just now.');
  };
  // (What the teacher's lists say is on the test comes first.)
  const concepts = map ? [...map.concepts].sort((a, b) => Number(b.mustKnow) - Number(a.mustKnow)) : [];
  return (
    <div className="hub-concepts">
      <button className="link-btn hub-concepts-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />} Ideas in this chapter
      </button>
      {open && map === undefined && <Loader2 size={14} className="spin" />}
      {open && map === null && (
        <div className="hub-concept">
          <span className="hub-concept-name muted">{why || 'Kea hasn’t listed this chapter’s ideas yet.'}</span>
          <button className="btn sm" disabled={building} onClick={build} title="Kea reads the chapter’s study guides and files and lists its ideas (needs internet)">
            {building ? <Loader2 size={13} className="spin" /> : <GraduationCap size={13} />} List its ideas
          </button>
        </div>
      )}
      {open &&
        concepts.map((c) => (
          <div key={c.id} className="hub-concept">
            <button className={`hub-concept-name hub-concept-open ${side.tutoring?.conceptId === c.id ? 'on' : ''}`} onClick={() => side.tutor!({ code, chapter, courseId, conceptId: c.id, name: c.name })} title={`Teach me this: ${c.name}${saved[c.id] ? ' (picks up where you left off)' : ''}`}>
              {c.name}
              {!c.mustKnow && <span className="muted"> · background</span>}
            </button>
            {c.mustKnow && states?.get(c.id) && <StateSwatch className="hub-concept-state" state={states.get(c.id)!} />}
          </div>
        ))}
    </div>
  );
}

export function StudyHub({ scope }: { scope: StudyScope }) {
  // (A class with no chapters: one group, the whole class, its questions by topic. Its key is the empty chapter.)
  const whole = !!scope.whole && !scope.chapters.length && !scope.itemId;
  const groups = whole ? [''] : scope.chapters;
  const keyOf = (p: PoolItem) => (whole ? `${SEP}${p.section || 'Other'}` : topicKey(p));
  const sets = useStudySets();
  const canMake = useCanMake();
  const items = useClassTests(scope.courseId);
  const [pool, setPool] = useState<PoolItem[] | null>(null);
  const [titles, setTitles] = useState<Map<string, string>>(new Map());
  // The class's chapters in curriculum order.
  const [curriculum, setCurriculum] = useState<string[] | null>(null);
  // The class calendar's weeks, each with the chapters taught in it.
  const [calendar, setCalendar] = useState<WeekIn[]>([]);
  // The weeks unfolded (null: as the page opens, this week and any week with a chapter ticked for it).
  const [openWeeks, setOpenWeeks] = useState<string[] | null>(null);
  const [earlier, setEarlier] = useState<boolean | null>(null);
  const [busy, setBusy] = useState('');
  const [open, setOpen] = useState<string[]>(() => (whole ? [''] : scope.chapters.length === 1 ? scope.chapters : []));
  // What's ticked: topics, as "chapter \0 section" (and BOOKMARKS). Filled in once the questions are read.
  const [ticked, setTicked] = useState<Set<string> | null>(null);
  const scopeKey = `${scope.courseId}|${scope.itemId || ''}|${scope.chapters.join('|')}|${(scope.selected || []).join('|')}`;
  // A real class (Kea 0.173): its questions are written for the must-know ideas of a chapter when it is studied
  // (questions.cjs), so a chapter with none yet can still be ticked and started. null: not known yet.
  const [mode, setMode] = useState<boolean | null>(null);
  // (No AI here writes new versions of this class's questions: Kea makes the ones it can by itself, and says so.)
  const [ownVersions, setOwnVersions] = useState(false);
  useEffect(() => {
    let live = true;
    setMode(null);
    setOwnVersions(false);
    if (!api.scholar.questionsMode) return setMode(false);
    api.scholar
      .questionsMode(scope.courseId)
      .then((r) => live && (setOwnVersions(!!r?.concept && r.variants === 'code'), setMode(!!r?.concept)))
      .catch(() => live && setMode(false));
    return () => {
      live = false;
    };
  }, [scope.courseId]);
  const onDemand = mode === true && !whole;
  // A real class: each chapter's must-know ideas by state, for the bar (conceptStates.cjs). null: none to show.
  const [states, setStates] = useState<ConceptStates | null>(null);
  const version = useScholar((s) => s.version);
  useEffect(() => {
    let live = true;
    setStates(null);
    if (mode !== true || !api.scholar.conceptStates) return;
    api.scholar
      .conceptStates({ courseId: scope.courseId })
      .then((r) => live && setStates(r?.concept ? r : null))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [mode, scope.courseId, version, sets?.length]);
  const ideasOf = (chapters: string[]): ConceptCounts | null => {
    if (!states) return null;
    const sum = addCounts(chapters.map((ch) => states.chapters[ch]?.counts));
    return countsTotal(sum) ? sum : null;
  };

  useEffect(() => {
    // (Another scope in the same player: its own ticks, against its own questions. A new set being written or finished
    // in the same scope reads the questions again below but keeps what's ticked.)
    setTicked(null);
    setPool(null);
    setOpenWeeks(null);
    setEarlier(null);
  }, [scopeKey]);
  useEffect(() => {
    api.scholar
      .studyPool({ courseId: scope.courseId, chapters: scope.chapters })
      .then(setPool)
      .catch(() => setPool([]));
  }, [scopeKey, sets?.length]);
  useEffect(() => {
    api.scholar
      .course(scope.courseId)
      .then((c) => {
        setTitles(new Map((c?.chapters || []).map((ch: ScholarChapter) => [ch.label, ch.title || ''])));
        setCurriculum((c?.chapters || []).map((ch: ScholarChapter) => ch.label));
        setCalendar((c?.weeks || []).map((w: ScholarItem) => ({ id: w.id, title: w.title, date: w.date, dateEnd: w.dateEnd, chapters: (w.readings || []).map((r) => r.chapter) })));
      })
      .catch(() => {
        setCurriculum([]);
        setCalendar([]);
      });
  }, [scope.courseId, scope.chapters.join('|')]);

  // Each chapter's topics (textbook sections) and their questions.
  const tree = useMemo(() => {
    const by = new Map<string, Map<string, PoolItem[]>>(groups.map((ch) => [ch, new Map()]));
    for (const p of pool || []) {
      const ch = whole ? '' : p.chapter || scope.chapters[0];
      if (!by.has(ch)) by.set(ch, new Map());
      const t = p.section || 'Other';
      by.get(ch)!.set(t, [...(by.get(ch)!.get(t) || []), p]);
    }
    for (const [ch, topics] of by) by.set(ch, new Map([...topics].sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))));
    return by;
  }, [pool, scope.chapters.join('|')]);
  // Ticked when it opens: the chapters given (a test's, a reading's), unless the opener said which (a class's own Study
  // button: none). Chapters match however they're spelled (studyReady.preTickKeys).
  useEffect(() => {
    if (!pool || ticked || mode === null) return;
    if (whole) return setTicked(new Set(pool.map(keyOf)));
    const keys = preTickKeys(pool, scope.selected ?? scope.chapters, scope.chapters);
    // (Written on demand: a chapter with no questions yet is ticked as a whole.)
    if (onDemand) for (const ch of scope.selected ?? scope.chapters) if (scope.chapters.includes(ch) && !pool.some((p) => (p.chapter || scope.chapters[0]) === ch)) keys.add(`${ch}${SEP}*`);
    setTicked(keys);
  }, [pool, ticked, mode]);

  const weak = useMemo(() => weakSpots(pool || []), [pool]);
  const weakKeys = useMemo(() => new Set(weak.keys), [weak]);
  const sel = ticked || new Set<string>();
  const inPick = (pool || []).filter((p) => sel.has(keyOf(p)) || (sel.has(BOOKMARKS) && p.starred) || (sel.has(WEAK) && weakKeys.has(p.k)));
  const bookmarked = (pool || []).filter((p) => p.starred).length;
  // The tests at the top: this page's own test, or the class's coming ones (soonest three).
  const tests = useMemo<UpcomingTest[]>(() => {
    if (whole) return [];
    if (scope.itemId) {
      const it = (items || []).find((x) => x.id === scope.itemId);
      return [{ id: scope.itemId, title: it?.title || scope.title, date: it?.date || '', chapters: (it && testChapters(it).length ? testChapters(it) : scope.chapters).filter((ch) => scope.chapters.includes(ch)) }];
    }
    return upcomingTests(items || [], localDay())
      .map((t) => ({ ...t, chapters: t.chapters.filter((ch) => (curriculum || scope.chapters).includes(ch)) }))
      .filter((t) => t.chapters.length)
      .slice(0, 3);
  }, [items, curriculum, scopeKey]);
  // (Chapters of a test at most 14 days away: "Review your notes" shows on them.)
  const soonChapters = useMemo(() => chaptersSoon(tests, localDay()), [tests]);
  // The chapters ticked (by any of their topics, or the chapter itself when it has no questions yet).
  const tickedChapters = groups.filter((ch) => [...sel].some((k) => k.startsWith(`${ch}${SEP}`) && k !== BOOKMARKS && k !== WEAK));
  // A chapter being written now (a set still being made for it alone; for the whole class, one on no chapter).
  const writing = (ch: string) =>
    (sets || []).some((st) => st.courseId === scope.courseId && st.status === 'making' && st.kind === 'exam' && (ch ? st.chapters.length === 1 && st.chapters[0] === ch : !st.chapters.length && !st.itemId));
  const toWrite = whole ? (writing('') ? [] : ['']) : tickedChapters.filter((ch) => !writing(ch));
  // 25 new questions for each ticked chapter (one set each, written one after another on your Claude plan).
  const writeTicked = async () => {
    setBusy('write');
    try {
      for (const ch of toWrite) await api.scholar.studyMake({ kind: 'exam', courseId: scope.courseId, chapters: ch ? [ch] : [], count: 25, mode: 'new' });
      useScholar.getState().set({ version: useScholar.getState().version + 1 });
      toast(whole ? 'Writing 25 questions for this class, each with its walkthrough. It takes a few minutes.' : `Writing 25 questions for ${toWrite.length === 1 ? short(toWrite[0]) : `each of ${toWrite.length} chapters`}, each with its walkthrough. A chapter takes a few minutes.`, 'success');
    } catch (err: any) {
      toast(err?.message || 'Kea couldn’t start writing the questions. Try again in a moment.', 'error');
    } finally {
      setBusy('');
    }
  };
  // No questions in the whole class (or test): said plainly, not as a list of empty chapters and a greyed Start.
  const empty = !!pool && pool.length === 0 && !(onDemand && groups.length > 0) && mode !== null;
  const anyWriting = (sets || []).some((st) => st.courseId === scope.courseId && st.status === 'making');
  // (Written for every chapter at once here: nothing to tick first.)
  const writeAll = async () => {
    setBusy('write');
    try {
      const chs = whole ? [''] : groups.filter((ch) => !writing(ch));
      for (const ch of chs) await api.scholar.studyMake({ kind: 'exam', courseId: scope.courseId, chapters: ch ? [ch] : [], count: 25, mode: 'new' });
      useScholar.getState().set({ version: useScholar.getState().version + 1 });
      toast(`Writing 25 questions for ${whole ? 'this class' : chs.length === 1 ? short(chs[0]) : `each of ${chs.length} chapters`}, each with its walkthrough. A chapter takes a few minutes.`, 'success');
    } catch (err: any) {
      toast(err?.message || 'Kea couldn’t start writing the questions. Try again in a moment.', 'error');
    } finally {
      setBusy('');
    }
  };
  const chapterList = (chs: string[]) => (chs.length <= 4 ? chs.map(short).join(', ') : `${chs.slice(0, 3).map(short).join(', ')} and ${chs.length - 3} more`);

  const toggle = (keys: string[], on: boolean) => {
    const next = new Set(sel);
    keys.forEach((k) => (on ? next.add(k) : next.delete(k)));
    setTicked(next);
  };
  const chapterTitle = (ch: string) => titles.get(ch) || '';
  const keysOf = (ch: string, topics: Map<string, PoolItem[]>) => (topics.size ? [...topics.keys()].map((t) => `${ch}${SEP}${t}`) : [`${ch}${SEP}*`]);
  const allKeys = [...tree].flatMap(([ch, topics]) => keysOf(ch, topics));
  const chapterKeys = [...sel].filter((k) => k !== BOOKMARKS && k !== WEAK);
  const ordered = (chs: string[]) => (curriculum?.length ? [...curriculum.filter((ch) => chs.includes(ch)), ...chs.filter((ch) => !curriculum.includes(ch))] : chs);
  // By week: a class's own Study page (not one test's or one chapter's), when its calendar has weeks naming its chapters.
  const treeChapters = [...tree.keys()].join(SEP);
  const weeks = useMemo(() => {
    if (whole || scope.itemId || scope.chapters.length < 2) return null;
    const classTests = (items || []).filter((it) => TEST_KINDS.has(it.type) && !it.withdrawn).map((it) => ({ id: it.id, title: it.title, date: it.date }));
    return groupWeeks(calendar, treeChapters ? treeChapters.split(SEP) : [], classTests, localDay());
  }, [calendar, items, treeChapters, scopeKey]);
  const weekKeys = (w: StudyWeek) => w.study.flatMap((ch) => keysOf(ch, tree.get(ch) || new Map()));
  const startsOpen = (w: StudyWeek) => w.id === weeks?.open || w.study.some((ch) => (scope.selected || []).includes(ch));
  const weekOpen = (w: StudyWeek) => (openWeeks ? openWeeks.includes(w.id) : startsOpen(w));
  const foldWeek = (w: StudyWeek) => {
    const now = openWeeks || [...(weeks?.current || []), ...(weeks?.past || [])].filter(startsOpen).map((x) => x.id);
    setOpenWeeks(now.includes(w.id) ? now.filter((x) => x !== w.id) : [...now, w.id]);
  };
  const earlierOpen = earlier ?? !!weeks?.past.some(startsOpen);

  // Start: the stream on what's ticked. Every chapter of the class ticked (Select all, or one by one): the class in
  // curriculum order, one chapter at a time, the next once this one is learned.
  const start = () => {
    if (whole) {
      const all = allKeys.every((k) => sel.has(k));
      openStream({
        courseId: scope.courseId,
        code: scope.code,
        chapters: [],
        whole: true,
        ...(all ? {} : { topics: chapterKeys }),
        ...(sel.has(BOOKMARKS) ? { bookmarks: true } : {}),
        ...(sel.has(WEAK) && weak.keys.length ? { weak: weak.keys } : {})
      });
      return;
    }
    const order = ordered(tickedChapters);
    const allTopics = tickedChapters.every((ch) => keysOf(ch, tree.get(ch) || new Map()).every((k) => sel.has(k)));
    // (The Study page of a test shows only its chapters: that isn't the whole class.)
    const everyChapter = !scope.itemId && allKeys.length > 0 && allKeys.every((k) => sel.has(k)) && (curriculum || []).every((ch) => scope.chapters.includes(ch));
    // (Some topics ticked: the header names them, "CHEM101 · 7.2 Reaction rates", not the chapter.)
    // (A test's own page with all its chapters ticked: the test's name, "Midterm 2", rather than "Ch 3, Ch 4 and 1 more".)
    const wholeTest = !!scope.itemId && !!scope.title && allTopics && !sel.has(BOOKMARKS) && !sel.has(WEAK) && scope.chapters.every((ch) => tickedChapters.includes(ch));
    const title = wholeTest ? scope.title : allTopics || sel.has(BOOKMARKS) || sel.has(WEAK) ? '' : tickedTitle('', chapterKeys, (ch) => keysOf(ch, tree.get(ch) || new Map()));
    openStream({
      courseId: scope.courseId,
      code: scope.code,
      chapters: order,
      ...(allTopics ? {} : { topics: chapterKeys }),
      ...(sel.has(BOOKMARKS) ? { bookmarks: true } : {}),
      ...(sel.has(WEAK) && weak.keys.length ? { weak: weak.keys } : {}),
      ...(everyChapter ? { progression: true } : {}),
      ...(title ? { title } : {})
    });
  };
  // A practice test on the ticked chapters (on a test's page with all its chapters ticked: that test's, with its scores).
  const practiceTicked = () => {
    const chs = ordered(tickedChapters);
    const isTest = !!scope.itemId && scope.chapters.every((ch) => chs.includes(ch));
    openStudySet(practiceId({ courseId: scope.courseId, code: scope.code, title: isTest ? scope.title : chapterRange(chs), chapters: chs, ...(isTest ? { itemId: scope.itemId } : {}) }));
  };

  // One chapter's row: its tick, its bar, Ideas in this chapter and its topics.
  const chapterRow = (ch: string) => {
    const topics = tree.get(ch) || new Map<string, PoolItem[]>();
    const keys = keysOf(ch, topics);
    const count = [...topics.values()].reduce((a, l) => a + l.length, 0);
    const marks = countMarks([...topics.values()].flat().map((p) => p.mark));
    const on = keys.filter((k) => sel.has(k)).length;
    const state = !on ? 'none' : on === keys.length ? 'all' : 'some';
    const isOpen = open.includes(ch);
    const label = ch ? short(ch) : 'Whole class';
    // (A real class: the chapter's must-know ideas, not its questions.)
    const ideas = mode === true && ch ? states?.chapters[ch] || null : null;
    const stateOf = new Map((ideas?.concepts || []).map((c) => [c.name, c.shown || c.state]));
    return (
      <div key={ch} className={`hub-ch ${state !== 'none' ? 'on' : ''} ${count ? '' : 'empty'}`}>
        <div className="hub-ch-row">
          <button className={`hub-tick ${state}`} onClick={() => toggle(keys, state !== 'all')} aria-label={`Tick ${label} to study it`} title={state === 'all' ? `Untick ${label}` : `Tick ${label} to study it`}>
            {state === 'all' ? <Check size={14} /> : state === 'some' ? <Minus size={14} /> : null}
          </button>
          <button
            className="hub-ch-main"
            onClick={() => (topics.size > 1 ? setOpen(isOpen ? open.filter((x) => x !== ch) : [...open, ch]) : toggle(keys, state !== 'all'))}
            title={topics.size > 1 ? (isOpen ? 'Hide its topics' : 'Show its topics') : undefined}
            aria-expanded={topics.size > 1 ? isOpen : undefined}
          >
            <span className="hub-ch-title">
              <b>{label}</b> {chapterTitle(ch)}
            </span>
            {ideas && ideas.total > 0 ? (
              <ConceptBar className="hub-ch-bar" label={label} counts={ideas.counts} />
            ) : (
              <>
                {(writing(ch) || !(mode === true && ch)) && <span className="hub-ch-sub muted">{writing(ch) ? 'Being written…' : count ? `${progressWords(marks)}${topics.size > 1 ? ` · ${topics.size} topics` : ''}` : onDemand ? 'Kea writes its questions when you start' : 'No questions yet'}</span>}
                {count > 0 && mode !== true && <MasteryBar className="hub-ch-bar" label={label} marks={marks} />}
              </>
            )}
            {topics.size > 1 && (
              <span className="hub-ch-open">
                Topics {isOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              </span>
            )}
          </button>
        </div>
        {ch && <ChapterConcepts code={scope.code} chapter={ch} courseId={scope.courseId} states={ideas ? new Map(ideas.concepts.map((c) => [c.id, c.shown || c.state])) : undefined} />}
        {ch && soonChapters.includes(ch) && (
          <div className="hub-ch-notes">
            <ReviewNotesButton code={scope.code} chapters={[ch]} className="link-btn" />
          </div>
        )}
        {isOpen && topics.size > 1 && (
          <div className="hub-topics">
            {[...topics].map(([t, list]) => {
              const k = `${ch}${SEP}${t}`;
              const tm = countMarks(list.map((p) => p.mark));
              return (
                <button key={k} className={`hub-topic ${sel.has(k) ? 'on' : ''}`} onClick={() => toggle([k], !sel.has(k))} title={sel.has(k) ? 'Untick this topic' : 'Tick to study just this topic'}>
                  <span className={`hub-tick ${sel.has(k) ? 'all' : 'none'}`}>{sel.has(k) && <Check size={12} />}</span>
                  <span className="hub-topic-name">{t}</span>
                  {stateOf.has(t) ? (
                    <StateSwatch className="hub-topic-state" state={stateOf.get(t)!} />
                  ) : (
                    <>
                      <MasteryBar size="sm" className="hub-topic-bar" label={t} marks={tm} />
                      <span className="hub-n">{progressWords(tm)}</span>
                    </>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  };
  // One week: its tick (its chapters together), its dates, its chapters' ideas in one bar, any test that week.
  const weekRow = (w: StudyWeek) => {
    const keys = weekKeys(w);
    const state = tickState(keys, sel);
    const isOpen = weekOpen(w);
    const ideas = mode === true ? ideasOf(w.study) : null;
    const marks = countMarks((pool || []).filter((p) => w.study.includes(p.chapter || scope.chapters[0])).map((p) => p.mark));
    const asked = marks.m + marks.a + marks.x + marks.n;
    return (
      <div key={w.id} className={`hub-wk ${w.when} ${isOpen ? 'open' : ''} ${state !== 'none' ? 'on' : ''}`}>
        <div className="hub-ch-row hub-wk-row">
          <button className={`hub-tick ${state}`} disabled={!keys.length} onClick={() => setTicked(tickWeek(w, sel, (ch) => keysOf(ch, tree.get(ch) || new Map())))} aria-label={`Tick ${w.name || 'Week'} to study its chapters together`} title={!keys.length ? 'No chapters this week' : state === 'all' ? `Untick ${w.name || 'Week'}` : `Tick ${w.name || 'Week'}: its chapters are studied together`}>
            {state === 'all' ? <Check size={14} /> : state === 'some' ? <Minus size={14} /> : null}
          </button>
          <button className="hub-ch-main hub-wk-main" onClick={() => foldWeek(w)} aria-expanded={isOpen} title={isOpen ? 'Hide this week’s chapters' : 'Show this week’s chapters'}>
            <span className="hub-ch-title">
              <b>{w.name || 'Week'}</b> · {weekDates(w.date, w.end)}
            </span>
            <span className="hub-ch-sub hub-wk-sub">
              {w.chapters.length ? chapterList(w.chapters) : w.continued.length ? `${chapterList(w.continued.map((c) => c.chapter))} continued` : 'No new chapters'}
              {w.tests.map((t) => (
                <span key={t.id} className="hub-wk-test">
                  {' · '}
                  <b>{testWords(t)}</b>
                </span>
              ))}
            </span>
            {ideas ? <ConceptBar className="hub-ch-bar" label={`${w.name || 'Week'}`} counts={ideas} /> : mode !== true && asked > 0 ? <MasteryBar className="hub-ch-bar" label={`${w.name || 'Week'}`} marks={marks} /> : null}
            <span className="hub-ch-open">{isOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}</span>
          </button>
        </div>
        {isOpen && w.chapters.length > 0 && <div className="hub-wk-body">{w.chapters.map(chapterRow)}</div>}
      </div>
    );
  };

  return (
    <div className="hub">
      <div className="hub-head">
        <span className="hub-code">{scope.code}</span>
        <h2>{scope.title}</h2>
        <div className="muted">
          {empty
            ? scope.itemId
              ? chapterRange(scope.chapters)
              : ''
            : whole
            ? 'The whole class, by topic'
            : scope.itemId
              ? `${chapterRange(scope.chapters)}: its chapters are ticked below`
              : scope.chapters.length === 1
                ? `${short(scope.chapters[0])}${chapterTitle(scope.chapters[0]) && scope.title !== `${scope.chapters[0]}: ${chapterTitle(scope.chapters[0])}` ? `: ${chapterTitle(scope.chapters[0])}` : ''}`
                : ''}
        </div>
      </div>

      {/* No questions yet: the reason and the way to get them, first. */}
      {empty && (
        <section className="hub-empty" aria-label="No practice questions yet">
          <b className="hub-empty-title">{scope.itemId ? `No practice questions for ${chapterRange(scope.chapters) || 'this test'} yet` : 'This class has no practice questions yet'}</b>
          {anyWriting ? (
            <p className="muted">Kea is writing them now, each with a worked walkthrough. They show here as each chapter finishes (a few minutes a chapter).</p>
          ) : canMake ? (
            <>
              <p className="muted">Your AI can write 25 for {whole ? 'this class' : groups.length === 1 ? short(groups[0]) : `each of its ${groups.length} ${/^Unit/.test(groups[0] || '') ? 'units' : 'chapters'}`}, each with a worked walkthrough. A chapter takes a few minutes.</p>
              <div className="hub-empty-acts">
                <button className="btn primary" disabled={!!busy || !groups.length} onClick={writeAll}>
                  {busy === 'write' ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />} Write practice questions
                </button>
                <button className="btn" onClick={() => openStudySet('edit:new')}>
                  <Layers size={14} /> Make your own flashcards
                </button>
              </div>
            </>
          ) : canMake === false ? (
            <>
              <p className="muted">
                {`Your AI writes them, 25 a chapter with a worked walkthrough each. ${cantMakeWhy()}`}{' '}
                Or make your own flashcards for this class now.
              </p>
              <div className="hub-empty-acts">
                <button className="btn" onClick={() => openStudySet('edit:new')}>
                  <Layers size={14} /> Make your own flashcards
                </button>
              </div>
            </>
          ) : (
            <Loader2 size={15} className="spin" />
          )}
        </section>
      )}

      {/* How ready you are: this test, or the class's coming tests. */}
      {pool && !empty && tests.length > 0 && (
        <section className="ready" aria-label="How ready you are">
          {!scope.itemId && <div className="tb-h">Coming tests</div>}
          {tests.map((t) => (
            <ReadyCard key={t.id} test={t} pool={pool} courseId={scope.courseId} code={scope.code} focused={!!scope.itemId} {...(mode === true ? { ideas: ideasOf(t.chapters) } : {})} />
          ))}
        </section>
      )}

      {!empty && (
      <div className="hub-tree">
        <div className="hub-tree-head">
          <span className="tb-h">{whole ? 'Topics' : weeks ? 'Weeks' : 'Chapters'}</span>
          {allKeys.length > 0 && (
            <button className="link-btn" onClick={() => toggle(allKeys, chapterKeys.length < allKeys.length)}>
              {chapterKeys.length < allKeys.length ? 'Tick all' : 'Untick all'}
            </button>
          )}
        </div>
        {!pool ? (
          <div className="hub-tree-loading">
            <Loader2 size={16} className="spin" />
          </div>
        ) : (
          <>
            {/* The class's bookmarked questions, ticked like a chapter. */}
            {bookmarked > 0 && (
            <div className={`hub-ch ${sel.has(BOOKMARKS) ? 'on' : ''}`}>
              <div className="hub-ch-row">
                <button className={`hub-tick ${sel.has(BOOKMARKS) ? 'all' : 'none'}`} disabled={!bookmarked} onClick={() => toggle([BOOKMARKS], !sel.has(BOOKMARKS))} aria-label="Tick bookmarked questions" title="Tick to study these">
                  {sel.has(BOOKMARKS) ? <Check size={14} /> : null}
                </button>
                <button className="hub-ch-main" disabled={!bookmarked} onClick={() => toggle([BOOKMARKS], !sel.has(BOOKMARKS))}>
                  <span className="hub-ch-title">
                    <Bookmark size={13} /> <b>Bookmarked</b> <span className="muted">· {bookmarked} question{bookmarked === 1 ? '' : 's'}</span>
                  </span>
                </button>
              </div>
            </div>
            )}
            {/* The questions you missed or got right only after help: fewer as you master them. Hidden when there are none. */}
            {weak.keys.length > 0 && (
            <div className={`hub-ch ${sel.has(WEAK) ? 'on' : ''}`}>
              <div className="hub-ch-row">
                <button className={`hub-tick ${sel.has(WEAK) ? 'all' : 'none'}`} disabled={!weak.keys.length} onClick={() => toggle([WEAK], !sel.has(WEAK))} aria-label="Tick your weak spots" title="Tick to study these">
                  {sel.has(WEAK) ? <Check size={14} /> : null}
                </button>
                <button className="hub-ch-main" disabled={!weak.keys.length} onClick={() => toggle([WEAK], !sel.has(WEAK))}>
                  <span className="hub-ch-title">
                    <Target size={13} /> <b>Weak spots</b> <span className="muted">· {weak.keys.length ? `${weak.keys.length} to practise again` : 'none'}</span>
                  </span>
                </button>
              </div>
            </div>
            )}
            {weeks ? (
              <>
                {weeks.current.map(weekRow)}
                {weeks.past.length > 0 && (
                  <details className="hub-earlier" open={earlierOpen} onToggle={(e) => setEarlier((e.target as HTMLDetailsElement).open)}>
                    <summary>Earlier weeks ({weeks.past.length})</summary>
                    {weeks.past.map(weekRow)}
                  </details>
                )}
                {weeks.other.length > 0 && (
                  <div className="hub-wk-otherwrap">
                    <div className="hub-wk-other" title="Chapters the class calendar doesn’t place in a week">Other chapters</div>
                    {weeks.other.map(chapterRow)}
                  </div>
                )}
              </>
            ) : (
              [...tree.keys()].map(chapterRow)
            )}
          </>
        )}
      </div>

      )}

      {/* Start (kept on screen at the bottom), and a practice test on the same ticks. */}
      {!empty && (
      <div className="hub-practice">
        <span className="muted hub-pick-note">{inPick.length ? `${inPick.length} question${inPick.length === 1 ? '' : 's'} ticked` : onDemand && tickedChapters.length ? 'Kea writes the questions from your class when you start' : weeks ? 'Tick a week or a chapter above to start' : 'Tick chapters or topics above to start'}</span>
        {!whole && (
          <button className="btn hub-ptest" disabled={!tickedChapters.length || !inPick.length || curriculum === null} onClick={practiceTicked} title="Questions from the ticked chapters, answers and your score at the end, like a real test">
            <ClipboardCheck size={15} /> Practice test
          </button>
        )}
        <button className="btn primary hub-start" disabled={(!inPick.length && !(onDemand && tickedChapters.length > 0)) || curriculum === null} onClick={start} title="Questions one after another with the answer after each, until you exit">
          <Play size={15} /> Start
        </button>
      </div>
      )}
      {!empty && ownVersions && <p className="muted hub-versions-note">New versions of questions are made by Kea itself here (new numbers, sides swapped). Connect an AI of your own in Settings → AI and Kea writes new ones.</p>}

      {/* Writing more questions needs Kea's AI: said plainly, and only offered where it can run. */}
      {!scope.itemId && !empty && !onDemand && mode !== null && (
        <details className="hub-write-more">
          <summary>Need more questions?</summary>
          <p className="muted">Your AI can write 25 new questions for each ticked chapter, each with a worked walkthrough. A chapter takes a few minutes; the new questions join that chapter here.</p>
          {canMake === false ? (
            <p className="muted hub-write-why">{cantMakeWhy()}</p>
          ) : (
            <div className="hub-write-row">
              <button className="btn sm tonal" disabled={!!busy || !toWrite.length} onClick={writeTicked}>
                {busy === 'write' ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />}{' '}
                {whole ? (toWrite.length ? 'Write 25 questions for this class' : 'Being written…') : toWrite.length ? `Write 25 questions for ${toWrite.length === 1 ? short(toWrite[0]) : `each of ${toWrite.length} chapters`}` : 'Tick chapters first'}
              </button>
              {toWrite.length > 1 && <span className="muted hub-write-which">{chapterList(toWrite)}</span>}
            </div>
          )}
        </details>
      )}
    </div>
  );
}
