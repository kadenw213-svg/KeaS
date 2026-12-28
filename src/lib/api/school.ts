// School (Kea Scholar): classes, the calendar, studying, lessons, guides, made classes, and sharing the calendar.
import type { HubResult } from './account';

// ---------- Kea Scholar ----------
/** The learning platform a school's class site runs on. */
export type SchoolPlatform = 'd2l' | 'canvas';
export interface SchoolInfo {
  home: string;
  host: string;
  platform: SchoolPlatform;
  /** Kea saved a login to sign in with (the login itself never leaves Kea's main process). */
  remembers: boolean;
  loginHost: string;
}
export interface ClaudeAccount {
  loggedIn: boolean;
  email?: string;
  method?: string;
  plan?: string;
  /** From a sign-in: what to type in a terminal when the sign-in window doesn't open. */
  command?: string;
}
/** A profile's classes shared through a drive by the device that scans them (its primary). */
export interface DeviceShare {
  drive: string;
  label: string;
  account: string;
  root: string;
  profile: string;
  primary: string;
  at: string;
  /** This device is the primary for it. */
  mine: boolean;
  /** Its class database has fully arrived on this device. */
  ready: boolean;
  /** Set only once the student has said yes to using that device's classes here (joining refuses without it). */
  confirmed?: boolean;
}
export interface CloudDrive {
  id: string;
  label: string;
  path: string;
  /** The signed-in account (OneDrive's email), or a drive letter. */
  account: string;
}
export interface DeviceInfo {
  id: string;
  name: string;
  at: string;
  version: string;
  drive: { label: string; account: string } | null;
  primary: boolean;
  me: boolean;
  online: boolean;
}
/** A waiting run, with what it usually takes. */
export interface QueuedRun {
  task?: string;
  arg: string;
  label: string;
  expectedMs: number;
}
/** What a run reports for its progress bar (also sent from the primary to the other devices). */
export interface RunProgress {
  label: string;
  /** Other runs going at the same time. */
  others?: number;
  arg: string;
  start: string;
  phase?: 'check' | 'claude';
  claudeStart?: string | null;
  expectedMs?: number;
  expectedTurns?: number;
  turns?: number;
  percent?: number | null;
  batch?: { done: number; total: number } | null;
  step?: string;
}
export interface WithdrawnState {
  log: Record<string, { on: boolean; at: string; by: 'student' | 'grade'; code: string }>;
  ask: { courseId: string; code: string; reason: 'not listed' | 'no access' }[];
}
export interface DevicesStatus {
  on: boolean;
  me: { id: string; name: string };
  drive: CloudDrive | null;
  drives: CloudDrive[];
  choice: string;
  /** offer: another device shares classes in this profile's folder and this one hasn't joined them (it asks first). */
  role: 'primary' | 'follower' | 'alone' | 'offer';
  offer?: DeviceShare;
  folder?: string;
  primary: { id: string; name: string; at: string; online: boolean } | null;
  devices: DeviceInfo[];
  phone: { at: string } | null;
  /** On a device that isn't the primary: what the primary is running now, and what's waiting. */
  run: RunProgress | null;
  queue: QueuedRun[];
  pending?: ScholarPending | null;
  elsewhere: DeviceShare[];
  /** The primary's classes are still arriving: how much of the database is here. */
  waiting: { since: string; have: number; of: number } | null;
  pulledAt?: string | null;
}
export interface ScholarSetup {
  uv: string | null;
  claude: string | null;
  account: ClaudeAccount;
  engineReady: boolean;
  hasData: boolean;
  /** Kea 0.186: another AI the person connected runs School (no Claude Code needed). */
  ai?: { own: boolean; name?: string; ready?: boolean; why?: string | null };
}
export interface ScholarRun {
  id: string;
  /** Other runs going at the same time (question sets are written several at once). */
  others?: number;
  task: string;
  label: string;
  arg: string;
  why: string;
  start: string;
  end: string | null;
  ok: boolean | null;
  summary: string;
  steps: { at: string; message: string }[];
  /** Set when the run stopped at a Claude usage limit: when Kea continues it. */
  paused?: string;
  phase?: 'check' | 'claude';
  claudeStart?: string | null;
  expectedMs?: number;
  expectedTurns?: number;
  turns?: number;
  percent?: number | null;
  /** Whether Claude was used (false: Kea's own check found nothing to do). */
  claude?: boolean;
  batch?: { id: string; done: number; total: number } | null;
}
export interface ScholarGrades {
  final: { shown: string; percent: number | null } | null;
  items: { id: string; title: string; score: string; percent: number | null; shown: string; comment: string; at: string | null }[];
  url: string;
  checked: string | null;
}
export interface ScholarInboxItem {
  id: string;
  /**
   * One message about one thing. From the class site directly: announcement, grade, feedback, message, update. From a
   * scan: needs_you, attention, missed (and grade/feedback from outside platforms). "news" is an old daily overview.
   */
  kind: 'announcement' | 'grade' | 'feedback' | 'message' | 'update' | 'study' | 'needs_you' | 'attention' | 'missed' | 'news';
  course: string;
  title: string;
  body: string;
  at: string;
  url: string;
  /** Buttons to show (the text itself has no addresses in it). */
  links?: { label: string; url: string }[];
  /** For grades and feedback: the score as shown, and its percent. */
  score?: string;
  percent?: number | null;
  read: boolean;
  updated?: boolean;
}
export interface ScholarPending {
  task: string;
  arg: string;
  label: string;
  until: string;
  /** Why the runs are waiting: the Claude usage limit, a server or connection problem, or Kea closing mid-run. */
  reason?: 'limit' | 'error' | 'closed';
  /** How many more runs wait behind the first. */
  more?: number;
}
/** A class's chapters against its syllabus (Kea's curriculum check). */
export interface ScholarCurriculum {
  course: string;
  textbook: { title?: string; numbering?: 'same' | 'different'; none?: string } | null;
  chapters: { label: string; title: string | null; textbook_ref: string | null; sections: number; objectives: number; missing: string[]; outcomes: string[]; depth?: 'ok' | 'gaps' | null; depth_note?: string | null }[];
  outcomes: { kind: 'course' | 'module' | 'outline' | 'recommended'; ref: string; text: string; chapters: string[]; auto: boolean; not_tested: string | null; source: string | null }[];
  guidelines: { text: string; source: string; chapters: string[] }[];
  problems: { key: string; severity: 'fix' | 'note'; text: string }[];
  ok: boolean;
}
export interface ScholarNews {
  id: string;
  at: string;
  read: boolean;
  course: string;
  title: string;
  body: string;
}
/** A connected class site (each school's own scans and classes; all of them show together). */
export interface ScholarSite {
  id: string;
  name: string;
  /** What it's called beside its classes: its name, or its address. */
  label: string;
  home: string;
  host: string;
  platform: SchoolPlatform;
  hasData: boolean;
  first: boolean;
  lastCheck: { at: string; ok: boolean; label: string } | null;
}
export type StudyKind = 'exam' | 'cards';
export interface HistoryEvent {
  ts: string;
  run: string | null;
  command: string | null;
  reason: string | null;
  op: 'baseline' | 'create' | 'update' | 'supersede' | 'cancel' | 'restore' | 'unsync' | 'dismiss' | 'source';
  table: string;
  id: string | null;
  course_id: string | null;
  changes: Record<string, [unknown, unknown]> | Record<string, unknown> | unknown[] | null;
}
export interface MailDraft {
  course: string;
  to?: string;
  subject?: string;
  body: string;
  /** The Inbox id of the message this replies to. */
  replyTo?: string | null;
}
export interface MailList {
  messages: { id: string; course: string; title: string; from?: string; preview: string; at: string; url: string; canOpen?: boolean; read: boolean; full: string | null; quoted?: string | null }[];
  /** What Kea sent, then the class site's own Sent folder (`fromSite`). */
  sent: { id: string; at: string; course: string; to: string; subject: string; body: string; replyTo: string | null; confirmed: boolean; why: string | null; url?: string; fromSite?: boolean }[];
  drafts: (MailDraft & { key: string; at: string })[];
  /** When Kea last read the class site's mailbox. */
  checked?: string | null;
}
export interface StudySet {
  id: string;
  kind: StudyKind;
  title: string;
  courseId: string;
  courseCode: string;
  chapters: string[];
  itemId: string | null;
  itemTitle: string | null;
  /** The date of the test it is for (YYYY-MM-DD; sets made before 0.109 have none). */
  itemDate?: string;
  count: number;
  createdAt: string;
  status: 'making' | 'ready' | 'failed';
  source: 'claude' | 'saved' | 'library' | 'mine';
  /** A chapter's saved question bank (written by Kea in the background); `pictures`: its identification set. */
  bank?: boolean;
  pictures?: boolean;
  /** Made by Kea by itself, from new material the teacher posted for a test (filed under the class's tests in Study). */
  auto?: boolean;
  editedAt?: string;
  /** How many of its items were reused from saved sets. */
  reused?: number;
  error?: string;
  attempts: number;
  /** Best score as a fraction (0–1), or null before any attempt. */
  best: number | null;
  last: { at: string; score: number; total: number; n: number } | null;
  known: number;
}
/** One saved question and how it has gone (for choosing what to study). */
/** An assignment's step-by-step guide (packs/school/main/guides.cjs, written by Claude ahead of time). */
export interface AssignmentChoice {
  id: string;
  course: string;
  title: string;
  date: string;
  due: string | null;
  points: number | null;
  guide: boolean;
}
export interface GuideFocus {
  research: { question: string; why: string; search: string }[];
  fix: string[];
  /** (Guides written before v0.66 kept the topic and goal here.) */
  topic?: string;
  question?: string;
  goals?: string[];
  builds?: string;
}
/** The class site's rubric for an item, complete: every criterion, with each level's points and wording. */
export interface GuideRubric {
  name: string;
  total: number;
  levels: string[];
  criteria: { name: string; cells: { points: number | null; text: string }[] }[];
}
export interface Guide {
  kind: 'lab' | 'paper' | 'platform-homework' | 'written-homework' | 'discussion' | 'quiz' | 'exam' | 'project' | 'presentation' | 'other';
  title: string;
  /** What it's about (the student's own topic for writing work) and what it must achieve for full marks. */
  topic?: string;
  goal?: string;
  summary: string;
  /** What's easy to miss: announcements, policies, conflicts between sources, what couldn't be found. */
  notes?: string[];
  need: string[];
  /** Labs: the whole procedure (Markdown), and what this lab's notebook pages must hold. */
  procedure?: string;
  notebook?: { item: string; detail: string }[];
  rubric?: GuideRubric | null;
  /** `unlocks`: work the platform wants done before it shows the rest; checking it off asks Kea to read the rest. */
  /** `item`: other work in Kea the step is about (the lab a discussion needs), shown as a button that opens it in Kea. */
  steps: { title: string; text: string; detail?: string; links?: { label: string; url: string }[]; unlocks?: boolean; item?: { id: string; label: string } }[];
  submit: { what: string; where: string; format: string; due: string; url?: string };
  graded: { criterion: string; points: number | null; how: string }[];
  gaps: string[];
  /** What must be done first before the class site shows the instructions (a quiz to take), and where. */
  gate?: { what: string; url: string; label: string } | null;
  sources?: { label: string; url?: string }[];
  /** Writing work: the student's own topic, what this piece must do for it, what to research, what to fix. */
  focus?: GuideFocus | null;
  hash: string;
  at: string;
  model: string;
}
/** One of a lesson's check questions: practice inside the lesson, never saved as an answer. */
export interface TeachCheck {
  q: string;
  choices: string[];
  answer: number;
  why: string;
}
/** Claude's lesson on a question (Teach), with the follow-ups asked in it. */
export interface LessonDrawing {
  caption: string;
  src: string;
}
/** One idea of a chapter (Kea 0.171, packs/school/main/conceptMaps.cjs). `id` never changes and is never reused. */
export interface Concept {
  id: string;
  name: string;
  /** On the teacher's lists or tests (a class Kea made: every concept). Only these count toward "ready for the exam". */
  mustKnow: boolean;
  /** Where the class's own files teach it; empty when it was filled in from general knowledge. */
  sources: { file: string; quote?: string }[];
  /** The ids of concepts to learn first. */
  prereqs: string[];
  subchapter?: string;
  examples?: string[];
}
/** A chapter's concept map: the same shape for a class from a class site and a class Kea made. */
export interface ConceptMap {
  chapter: string;
  label: string;
  concepts: Concept[];
  mustKnow: string[];
  source: 'ai' | 'outline';
  built?: string;
  model?: string;
  /** Must-know lines no concept covers (logged when the map was written). */
  missing?: string[];
}
export interface Lesson {
  id: string;
  /** What was highlighted to be taught ('' for the question as a whole). */
  focus: string;
  model: string;
  at: string;
  session?: string;
  text: string;
  checks: TeachCheck[];
  followups: { ask: string; text: string; checks: TeachCheck[]; at: string; via?: 'shared' | 'kea' | 'key'; drawings?: LessonDrawing[] }[];
  /** Graphs and diagrams the lesson described, drawn by Kea (SVG data URLs), saved with it. */
  drawings?: LessonDrawing[];
  /** Research (Kea 0.120): the lesson's conversation and feature, for its thumbs up or down. */
  conv?: string;
  feature?: string;
  /** How it was asked for: "I don't know", or the answer given (Kea 0.119.1; older lessons don't say). */
  asked?: { dunno: boolean; answer: unknown; right: boolean | null };
  /** Where it was written: Kea's own AI, the person's own key, or the Kea account's worker. */
  via?: 'shared' | 'kea' | 'key';
}
/** A new lesson (the answer in the question's own choice numbers), or a follow-up (lessonId + ask). */
export interface TeachRequest {
  k: string;
  focus?: string;
  answer?: number | number[] | boolean | string | null;
  right?: boolean | null;
  dunno?: boolean;
  question?: StudyQuestion;
  courseCode?: string;
  lessonId?: string;
  ask?: string;
  /** Teach it a different way. */
  again?: boolean;
}
export interface PoolItem {
  k: string;
  chapter: string | null;
  section: string | null;
  topic: string | null;
  type: string;
  level: string | null;
  seen: number;
  right: number;
  lastRight: boolean | null;
  /** Its colour on the chapter's mastery bar (study.cjs marksFrom): mastered, assisted, missed, or not tried. Older Kea: absent. */
  mark?: 'm' | 'a' | 'x' | 'n';
  box: number | null;
  starred: boolean;
  steps: boolean;
  /** A real class's must-know line: the keys of its other versions (this row is the line; `k` is the one it asks next). */
  also?: string[];
}
/**
 * k: the question's key (the same question in two sets has the same key); section: the textbook section that answers
 * it; steps: its worked solution; answerDisputed: the steps writer found the stored answer may be wrong.
 */
/**
 * One step of a worked solution: plain text (older sets), or a walkthrough step with a heading, its explanation, a
 * formula (LaTeX) and what each symbol in it means, the value it takes and where that comes from.
 */
export type StudyStep = string | { title?: string; text?: string; math?: string; terms?: { sym: string; means: string; value?: string; why?: string }[] };
type QuestionBase = { k?: string; explain: string; chapter: string | null; section?: string | null; topic: string | null; source: string | null; steps?: StudyStep[]; /** What the question is asking, in plain words, with what it gives. */ asks?: string; /** The answer at the end of the walkthrough: LaTeX `math` (boxed) and a sentence. */ final?: { math?: string; text?: string }; answerDisputed?: boolean; image?: string; image_credit?: string; /** For each choice, the mistake it stands for ("" for a right one): shown when the student picks it. */ wrong?: string[]; /** A question written for a concept of the class's concept map (Kea 0.173): its concept, its must-know line, other typed answers that count, the checked arithmetic of a number question, and whether it is a variant (another version of its line's question: `v` its number, `use` whether it is kept for tests). Its `tolerance` is relative (0.02: within 2%). `slot`: the place it fills in a round (its line), where the line's versions take turns; `also`: the keys of the line's other versions. */ conceptId?: string; line?: string; accept?: string[]; calc?: string; working?: string[]; spare?: boolean; v?: number; use?: 'practice' | 'test'; slot?: string; also?: string[] };
/** What Study reads for a real class (questions.cjs open): its concept questions, or why there are none. */
export interface ConceptStudy {
  concept: boolean;
  questions?: StudyQuestion[];
  history?: Record<string, StudyHistory>;
  starred?: string[];
  /** More concepts of these chapters have no questions yet: written while the student works (questionsNext). */
  more?: boolean;
  offline?: boolean;
  error?: string;
}
export type StudyQuestion = QuestionBase &
  (
  | { type: 'mc'; q: string; choices: string[]; answer: number; explain: string; chapter: string | null; topic: string | null; source: string | null }
  | { type: 'multi'; q: string; choices: string[]; answer: number[]; explain: string; chapter: string | null; topic: string | null; source: string | null }
  | { type: 'tf'; q: string; answer: boolean; explain: string; chapter: string | null; topic: string | null; source: string | null }
  | { type: 'num'; q: string; answer: number; tolerance: number; unit: string | null; explain: string; chapter: string | null; topic: string | null; source: string | null }
  | { type: 'short'; q: string; answer: string; explain: string; chapter: string | null; topic: string | null; source: string | null }
  /** Fill in the blank ("____" in q): a word or two; `accept` lists other forms that count (a symbol, a synonym). */
  | { type: 'blank'; q: string; answer: string; accept?: string[]; explain: string; chapter: string | null; topic: string | null; source: string | null }
  /** Matching: each [term, what it matches]; the right sides are shown shuffled, one picked for each term. */
  | { type: 'match'; q: string; pairs: [string, string][]; explain: string; chapter: string | null; topic: string | null; source: string | null }
  );
/** How a question has gone, across every set and device. */
export interface StudyHistory {
  seen: number;
  right: number;
  last: string;
  lastRight: boolean | null;
}
export interface StudyCard {
  k?: string;
  front: string;
  back: string;
  /** A picture on the front (identify what it shows), with its credit. */
  image?: string;
  image_credit?: string;
  chapter: string | null;
  section?: string | null;
  topic?: string | null;
  /** A card made from a question: its answer choices and explanation (read by Listen). */
  choices?: string[];
  /** Select-all question: several choices are right, so they can't serve as wrong answers. */
  multi?: boolean;
  explain?: string;
}
export type StudySetFull = Omit<StudySet, 'known' | 'attempts' | 'best' | 'last'> & {
  questions?: StudyQuestion[];
  cards?: StudyCard[];
  known: string[];
  history?: Record<string, StudyHistory>;
  /** Keys of starred items. */
  starred?: string[];
  /** Learn progress: { [k]: 0 new | 1 familiar | 2 mastered }. */
  learn?: Record<string, number>;
  matchBest?: number | null;
};
/** One card or question waiting for review. */
export interface ReviewItem {
  k: string;
  kind: 'card' | 'question';
  item: StudyCard | StudyQuestion;
  setId: string;
  courseId: string;
  courseCode: string;
  chapter: string | null;
  test: { date: string; title: string } | null;
  starred: boolean;
  box: number | null;
}
export interface ReviewQueue {
  due: ReviewItem[];
  fresh: ReviewItem[];
  counts: Record<string, { due: number; fresh: number; total: number; learning?: number; mastered?: number; code: string; test?: { date: string; title: string } | null }>;
  newToday: number;
}
export interface CalendarShareStatus {
  enabled: boolean;
  /** The private link to subscribe to (kept on this computer so it can be copied again). */
  url: string | null;
  count: number;
  updatedAt: number | null;
  error: string | null;
  signedIn: boolean;
}
export interface ScholarReading {
  chapter: string;
  title: string | null;
  /** A two-or-three-sentence description of the chapter. */
  summary?: string | null;
  /** Guessed from the week it falls in (the week's reading), not named by the item itself: never offered as its Study. */
  inferred?: boolean;
  /** The class has no chapter list (no textbook in Kea yet): a chapter its title names, with nothing to read or study. */
  unlisted?: boolean;
}
export interface ScholarLink {
  label: string;
  url: string;
  kind: string;
  chapter?: string | null;
  /** Where the panel lists it, when that isn't what its kind says (a hand-in link that isn't the item's own: More). */
  group?: 'submit' | 'reading' | 'video' | 'slides' | 'practice' | 'study' | 'platform' | 'other';
}
export interface ScholarItem {
  id: string;
  courseId: string;
  courseCode: string;
  type: string;
  title: string;
  date: string;
  dateEnd: string | null;
  start: string | null;
  end: string | null;
  due: string | null;
  module: string | null;
  /** Room or place ("North Campus, E112", "Online"). */
  location: string | null;
  /** The location is the class's usual room for this kind of meeting, not one this item names itself. */
  locationUsual: boolean;
  instructor: string | null;
  contact: string | null;
  description: string | null;
  sourceWording: string | null;
  links: ScholarLink[];
  weeklyLinks: ScholarLink[];
  covered: string[];
  studyFocus: string[];
  points: number | null;
  optional: boolean;
  tentative: boolean;
  /** On the student's own due date from the class site (an extension): the class's date, and whether theirs is later. */
  extended?: { from: string | null; later: boolean | null };
  /** When it was checked off, or null. */
  done: string | null;
  /** What the class site says: graded or handed in, confirmed not handed in, or null when Kea can't tell. */
  handIn: 'graded' | 'submitted' | 'not_submitted' | null;
  /** The score the class site shows when it says graded: "8/10", or "0/10" for a zero. Null when none is known. */
  handScore?: string | null;
  /** The instructor left a comment on this graded work. */
  handComment?: boolean;
  /** The outside platforms it's done on (Science Interactive, ALEKS…), through the class's own link. */
  platformLinks?: ScholarLink[];
  /** The work it goes with: the lab a discussion is built on, or the other half of a discussion. */
  /** Work it goes with: the other half of a discussion (post), the same lab's parts (lab: its pre-lab, handout, session, report, discussion, in that order), or work on the same topic (topic). */
  related?: { id: string; title: string; type: string; date: string; why: 'lab' | 'post' | 'topic'; done?: boolean; group?: string }[];
  /** Past work of a class the student withdrew from: kept as history, never Missing, never studied or guided. */
  withdrawn?: boolean;
  /** When it opens on the class site, while that's still ahead (its link leads to a locked page until then). */
  opensAt?: string | null;
  readings: ScholarReading[];
  /** A Kea Hub class session (from packs/school/main/hubClasses.cjs): its class, and the meeting link. */
  hub?: { classId: string; sessionId: string; meetingUrl: string | null; startAt: string; endAt: string };
}
export interface ScholarCourse {
  id: string;
  code: string;
  name: string;
  /** The class site it's from, and what that site is called. */
  site?: string;
  siteName?: string;
  term: string;
  instructor: string | null;
  url: string | null;
  synthetic: boolean;
  start: string | null;
  end: string | null;
  next: { id: string; title: string; type: string; date: string; due: string | null } | null;
  dueThisWeek: number;
  /** The student withdrew from it (for the rest of its term): when, and whether they said so or the class site showed a W. */
  withdrawn?: { at: string; by: 'student' | 'grade' } | null;
  /** Moved to Past classes by the student (archived.cjs, 0.166). */
  archived?: { at: string } | null;
  /** The class's picture from the class site (a small JPEG data address), when it has one. */
  image?: string | null;
}
export interface ScholarChapter {
  label: string;
  title: string | null;
  summary: string | null;
  sections: string[];
  objectives: string[];
  vocabulary: string;
  readingUrl: string | null;
  readingLabel: string | null;
  /** What the reading was built from, in plain words (the class's own objectives, sections, tests...). */
  builtFrom?: string[];
}
/** Make your own class: whether the person's own AI can build one here, and if not why. */
export interface OwnClassReady {
  /** Claude of their own is ready. */
  ok: boolean;
  route: 'kea' | 'api' | 'plan' | 'own';
  /** Why Claude of their own isn't ready. own: AI runs on Kea's own AI; nokey: no API key; noclaude / signedout: the Claude plan isn't ready. */
  why?: 'own' | 'nokey' | 'noclaude' | 'signedout';
  /** (Kea 0.155) Claude of their own is ready (their plan, or their Anthropic key in Settings → AI). */
  claude?: boolean;
}
export interface OwnClassRequest {
  topic: string;
  notes?: string;
  level?: string;
  /** Total study hours (5–300, 40 when left out). Every made class is self-paced; the AI decides the chapters. */
  hours?: number;
  advanced?: { readings?: boolean; model?: string; itemsModel?: string; mastery?: { typesPerKeyword?: number; spares?: number; testSize?: number; passMark?: number; spacing?: string | [number, number]; reviewEvery?: number; reviewSize?: number; reviewPassMark?: number } };
}
/** Made-by-you classes, studied by mastery: concept × question kind items, chapter tests that open the next chapter. */
export type MasteryVariant = StudyQuestion & { k: string; item: string; kw: string };
/** An item's colour on the bar: mastered, assisted, missed, not tried. */
export type MasteryMark = 'm' | 'a' | 'x' | 'n';
/** A must-know idea's state on the bar: mastered (in a quiz), learning, missed on a real test, not started. */
export type ConceptState = 'm' | 'l' | 'x' | 'n';
/** A made class's path (madeStudy.cjs map). */
export interface MadeSub {
  id: string;
  title: string;
  implicit: boolean;
  concepts: number;
  minutes: number | null;
  counts: Record<ConceptState, number>;
  open: boolean;
  done: boolean;
  probe: 'todo' | 'done' | 'skipped';
}
export interface MadeChapter {
  label: string;
  title: string;
  summary: string;
  minutes: number | null;
  counts: Record<ConceptState, number>;
  total: number;
  done: boolean;
  test: { size: number; passMark: number; passed: string | null; best: number | null; tries: number; last: { pct: number; at: string; missed: string[] } | null };
  subchapters: MadeSub[];
}
export interface MadeMap {
  courseId: string;
  making?: boolean;
  build?: { id: string; status: string; error: string | null };
  code?: string;
  buildId?: string;
  title: string;
  about?: string;
  settings?: { testSize: number; passMark: number; reviewSize?: number; reviewPassMark?: number };
  chapters: MadeChapter[];
  next?: { kind: 'learn'; label: string; sub: string } | { kind: 'done' };
}
export interface MadeLearn {
  courseId: string;
  code: string;
  label: string;
  chapter: string;
  title: string;
  sub: { id: string; title: string; implicit: boolean };
  /** Not open yet: the screen offers Skip ahead. */
  locked: boolean;
  /** 'none': every concept is already started, so there is nothing to probe. */
  probe: 'todo' | 'done' | 'skipped' | 'none';
  concepts: { id: string; name: string; outlineId: string; state: ConceptState; /** What the bar shows (red: last answer wrong). */ shown?: ConceptState; lesson: boolean; probe: number | null }[];
  explained: boolean;
  done: boolean;
  next: { label: string; sub: string; title: string; sameChapter: boolean } | null;
}
export interface MadeAnswer {
  k: string;
  conceptId: string;
  right: boolean;
}
export interface MadeOutcome {
  id: string;
  name: string;
  right: number;
  state: ConceptState;
  lesson: 'skip' | 'offer' | 'first';
}
export interface MadeTestResult {
  passed: boolean;
  score: number;
  total: number;
  pct: number;
  passMark: number;
  missed: { id: string; name: string; outlineId: string; chapter?: string }[];
}
export type ConceptCounts = Record<ConceptState, number>;
export interface ConceptStates {
  /** false: the class studies from saved sets (a class the student made, or study.legacyBanks). */
  concept: boolean;
  chapters: Record<string, { counts: ConceptCounts; total: number; concepts: { id: string; name: string; state: ConceptState; /** What the bar shows (red: last answer wrong). */ shown?: ConceptState; test?: boolean }[] }>;
  /** Questions due for the one re-check of an idea known cold. */
  recheck: string[];
}
/** The four counts on a mastery bar (MasteryBar.tsx). */
export interface Marks4 {
  m: number;
  a: number;
  x: number;
  n: number;
}
export interface MasteryProgress {
  mastered: number;
  total: number;
  /** 0..1 */
  pct: number;
}
export interface MasterySub extends MasteryProgress {
  id: string;
  title: string;
  /** A chapter without subchapters has one, not shown as such. */
  implicit: boolean;
  /** How many concepts it has. */
  keywords?: number;
  /** Open to learn: every subchapter before it is mastered (linear order). Older Kea: absent (open). */
  open?: boolean;
  marks?: Marks4;
}
export interface MasterySettings {
  typesPerKeyword: number;
  spares: number;
  testSize: number;
  passMark: number;
  spacing: [number, number];
  /** A cumulative review after every this many chapters (0: off). */
  reviewEvery?: number;
  reviewSize?: number;
  reviewPassMark?: number;
}
/** A cumulative review on the path, after the chapter it follows. */
export interface MasteryReviewInfo {
  id: string;
  title: string;
  chapters: string[];
  size: number;
  passMark: number;
  ready: boolean;
  passed: string | null;
  best: number | null;
  tries: number;
  last: { pct: number; at: string } | null;
  /** Items a failed try sent back, still to master again. */
  back: number;
  target: string | null;
}
export interface MasteryChapter extends MasteryProgress {
  label: string;
  title: string;
  summary: string;
  unlocked: boolean;
  /** Its questions are written (they're written as the person gets close). */
  written: boolean;
  /** YYYY-MM-DD: the target for its test, from the set time (null when self-paced). */
  target: string | null;
  test: { ready: boolean; passed: string | null; best: number | null; tries: number; last: { pct: number; at: string } | null };
  subchapters: MasterySub[];
  marks?: Marks4;
  /** The cumulative review that follows this chapter, when one does. */
  review?: MasteryReviewInfo;
}
export type MasteryNext = { kind: 'learn'; label: string; sub: string | null; /** Re-mastering what this review's last try missed. */ review?: string } | { kind: 'test'; label: string } | { kind: 'review'; id: string } | { kind: 'done' } | null;
/** Whether new questions can be written for a made class on this PC (mastery.cjs writeState). */
export type MasteryWrite =
  | { can: true; writing?: boolean; error?: string; why?: undefined }
  | { can: false; why: 'otherPc'; madeOn: string | null; ask: boolean; online: boolean }
  | { can: false; why: 'noAi'; /** What's missing, when it's an own connection (Kea 0.155). */ text?: string }
  | { can: false; why: 'stopped'; buildId: string; error: string | null };
export interface MasteryMap {
  courseId: string;
  buildId?: string;
  /** Still being made: what the build is doing (a stopped or failed one says so). */
  build?: { id: string; status: OwnClassBuild['status']; error: string | null };
  write?: MasteryWrite;
  title: string;
  /** The class's description (with the AI's note on what it's for), where the build is. */
  about?: string;
  /** The class is still being made. */
  making?: boolean;
  migrated?: boolean;
  settings?: MasterySettings;
  writing?: boolean;
  /** The person's own AI is set up (new questions can be written). */
  ai?: boolean;
  chapters: MasteryChapter[];
  next?: MasteryNext;
  pace?: { status: 'ahead' | 'on-track' | 'behind'; done: number; expected: number; next: { label: string; title: string; date: string; review?: boolean } | null } | null;
}
export interface MasteryItem {
  id: string;
  sub: string;
  subTitle: string;
  kw: { id: string; term: string; teach: string };
  type: string;
  typeLabel: string;
  state: 'm' | 'f' | 'n';
  mark?: MasteryMark;
  /** Concepts in this batch it builds on, asked first (building order). */
  needs?: string[];
  /** Nothing on its concept tried yet: its first question offers "Learn it first". */
  newConcept?: boolean;
  variants: MasteryVariant[];
}
export interface MasteryLearn {
  label: string;
  title: string;
  summary: string;
  items: MasteryItem[];
  settings: MasterySettings;
  writing: boolean;
  progress: MasterySub[];
  /** The chapter's test is open (everything mastered, not passed yet). */
  testReady: boolean;
  /** The class's code (for Teach). */
  code?: string;
  /** The subchapter this batch is (the first unfinished one when none was asked for). */
  sub?: string | null;
  next?: MasteryNext;
  write?: MasteryWrite;
}
export interface MasteryTest {
  label: string;
  title: string;
  code?: string;
  passMark: number;
  questions: MasteryTestQuestion[];
}
export interface MasteryTestQuestion {
  item: string;
  q: MasteryVariant;
  kw: string;
  /** The concept's id and teaching note, and the subchapter (to open the concept's lesson from the results). */
  kwId?: string;
  teach?: string;
  sub?: string;
  typeLabel: string;
  subTitle: string;
  label?: string;
  chapterTitle?: string;
}
export interface MasteryReview {
  id: string;
  title: string;
  code?: string;
  chapters: string[];
  passMark: number;
  questions: MasteryTestQuestion[];
}
export interface MasteryReviewResult {
  id: string;
  title: string;
  chapters: string[];
  score: number;
  total: number;
  pct: number;
  passed: boolean;
  passMark: number;
  /** The concepts of the questions missed. */
  missed: string[];
  /** Chapters with items sent back to master again (a fail), each with how many and where to start. */
  back: { label: string; title: string; count: number; sub: string | null }[];
  next: string | null;
}
export interface MasteryResult {
  label: string;
  score: number;
  total: number;
  pct: number;
  passed: boolean;
  passMark: number;
  /** The concepts of the questions missed. */
  missed: string[];
  /** Subchapters with something missed (practised again on a fail), and the ones with nothing missed. */
  reset: { id: string; title: string }[];
  kept: { id: string; title: string }[];
  /** A fail: the items missed, each back to practice (everything else keeps its progress). */
  back?: { item: string; term: string; sub: string }[];
  implicit: boolean;
  next: string | null;
  /** Passed into a cumulative review that must be passed before the next chapter. */
  review?: { id: string; title: string; chapters: string[]; size: number; passMark: number };
}
/** A proposed class, as its map shows it (ownClass.cjs mapOf). */
export interface OwnClassMap {
  title: string;
  level: string;
  description: string;
  /** What a longer course would add, when the length couldn't hold the whole subject. */
  beyond: string;
  hours: number;
  chapters: { label: string; title: string; summary: string; hours: number | null; parts: { title: string; topics: string[] }[] }[];
}
export interface OwnClassBuild {
  id: string;
  topic: string;
  title: string;
  code: string | null;
  courseId: string | null;
  status: 'outline' | 'map' | 'questions' | 'done' | 'stopped' | 'failed' | 'needs-ai' | 'removed';
  error: string | null;
  selfPaced: boolean;
  /** Classes made before 0.164 only (since then every made class is self-paced). */
  weeks?: number;
  chapters: number;
  /** Course length in hours (0.164 on). */
  hours?: number | null;
  /** The proposed curriculum, while the build waits on its class map ('map'). */
  map?: OwnClassMap;
  /** Studied by mastery (every class made from Kea 0.145 on). */
  mastery?: boolean;
  createdAt: string;
}
export interface ScholarCourseDetail {
  /** The student withdrew from it (withdrawn.cjs). */
  withdrawn?: { at: string; by: 'student' | 'grade' } | null;
  /** Moved to Past classes by the student (archived.cjs, 0.166). */
  archived?: { at: string } | null;
  id: string;
  code: string;
  name: string;
  /** Made with "Make your own class" (or a library class): no class site, no instructor. */
  synthetic?: boolean;
  term: string;
  instructor: string | null;
  contact: string | null;
  campus: string | null;
  delivery: string | null;
  url: string | null;
  start: string | null;
  end: string | null;
  chapters: ScholarChapter[];
  weeks: ScholarItem[];
  portal: { kind: string; label: string; url: string }[];
  /** How many syllabus outcomes the scan saved for it (not counting ones marked not tested). */
  outcomes?: number;
  /** How many tests and quizzes it has. */
  tests?: number;
}

/** A date Kea read from a class page and did not put on the calendar by itself, with why. */
export interface ReadingFlag {
  id: string;
  code: string;
  why: string;
  /** The page's own words. */
  wording: string;
  title: string;
  kind: string;
  dates: string[];
  document: string;
  /** Whether one click can put it on the calendar. */
  confirm: boolean;
}

/** This module’s part of window.api. */
export interface SchoolPart {
  scholar: {
    status(): Promise<{ hasData: boolean; paths: { dir: string; workspace: string; db: string; textbooks: string } }>;
    courses(): Promise<ScholarCourse[]>;
    courseImages(): Promise<number>;
    items(q: { from: string; to: string; courseId?: string }): Promise<ScholarItem[]>;
    course(id: string): Promise<ScholarCourseDetail | null>;
    setDone(id: string, done: boolean): Promise<boolean>;
    /** The connected class sites, each with its status. */
    sites(): Promise<ScholarSite[]>;
    /** Another class site (another school): its own folder, set up with `site` passed to the calls below. */
    addSite(name?: string): Promise<{ id: string; sites: ScholarSite[] }>;
    renameSite(id: string, name: string): Promise<ScholarSite[]>;
    // (`site`: which class site; the first one when left out.)
    importExisting(folder: string, site?: string): Promise<unknown>;
    /** Make your own class: a whole class built by the person's own AI (packs/school/main/ownClass.cjs). */
    ownClass: {
      ready(): Promise<OwnClassReady>;
      list(): Promise<OwnClassBuild[]>;
      start(req: OwnClassRequest): Promise<OwnClassBuild>;
      continue(id: string): Promise<boolean>;
      remove(id: string): Promise<boolean>;
      /** Build the class as its map shows it. */
      approve(id: string): Promise<boolean>;
      /** Draw the class map again with these changes (in words). */
      redo(id: string, note: string): Promise<boolean>;
    };
    /** A made class on the same engine as a real class (packs/school/main/madeStudy.cjs, Kea 0.174). Older Kea: absent. */
    made?: {
      map(courseId: string): Promise<MadeMap | null>;
      learn(courseId: string, label: string, sub?: string | null): Promise<MadeLearn | null>;
      skipAhead(courseId: string, sub: string): Promise<{ ok: boolean }>;
      /** "What do you already know?": two questions on each concept not started yet (stages through onStage). */
      probe(id: string, courseId: string, label: string, sub: string): Promise<{ concepts: { id: string; name: string; questions: StudyQuestion[] }[]; error?: string; offline?: boolean }>;
      probeDone(courseId: string, label: string, sub: string, r: { results?: MadeAnswer[]; skipped?: boolean; sid?: string }): Promise<{ outcomes: MadeOutcome[] }>;
      /** Two misses on the same check of a lesson: the concept is Learning. */
      lessonDone(courseId: string, conceptId: string): Promise<{ ok: boolean }>;
      practice(id: string, courseId: string, label: string, sub: string): Promise<{ questions: StudyQuestion[]; error?: string; offline?: boolean }>;
      /** Explain it back: saved in the class's notebook under the subchapter. */
      explain(courseId: string, label: string, sub: string, r: { text?: string; skipped?: boolean }): Promise<{ ok: boolean; notebook?: string; error?: string }>;
      test(id: string, courseId: string, label: string): Promise<{ label?: string; title?: string; review?: boolean; size?: number; passMark?: number; questions: StudyQuestion[]; error?: string; offline?: boolean }>;
      testDone(courseId: string, label: string, r: { results: MadeAnswer[]; sid?: string }): Promise<MadeTestResult | null>;
      onStage(cb: (m: { id: string; done: number; total: number }) => void): () => void;
    };
    /** Studying a made class by mastery (packs/school/main/mastery.cjs). */
    mastery: {
      map(courseId: string): Promise<MasteryMap | null>;
      learn(courseId: string, label: string, sub?: string | null, review?: boolean): Promise<MasteryLearn | { locked: true } | null>;
      more(courseId: string, ids: string[]): Promise<Record<string, MasteryVariant[]>>;
      answer(courseId: string, item: string, k: string, outcome: 'right' | 'missed' | 'retry'): Promise<{ state: 'm' | 'f' | 'n'; mark?: MasteryMark; chapter: MasteryProgress; marks?: Marks4; progress: MasterySub[]; testReady: boolean; next?: MasteryNext } | null>;
      test(courseId: string, label: string): Promise<MasteryTest | { locked: true } | { short: number; writing: true } | null>;
      testDone(courseId: string, label: string, results: { item: string; k: string; right: boolean }[]): Promise<MasteryResult | null>;
      /** A cumulative review (every few chapters): its questions, or why it can't open yet. Older Kea: absent. */
      review?(courseId: string, id: string): Promise<MasteryReview | { locked: true; passed?: boolean } | { short: number; writing: true } | null>;
      reviewDone?(courseId: string, id: string, results: { item: string; k: string; right: boolean }[]): Promise<MasteryReviewResult | null>;
      /** Whether new questions can be written on this PC, and if not why. Older Kea: absent. */
      write?(courseId: string): Promise<MasteryWrite>;
      /** Ask the PC that made the class (when it's the primary) to write these chapters' questions. Older Kea: absent. */
      ask?(courseId: string, labels: string[]): Promise<MasteryWrite & { asked: boolean }>;
    };
    school(site?: string): Promise<SchoolInfo>;
    setSchoolHome(home: string, platform?: SchoolPlatform, site?: string): Promise<SchoolInfo>;
    signIn(remember: boolean, site?: string): Promise<SchoolInfo & { signedIn: boolean }>;
    forgetLogin(site?: string): Promise<SchoolInfo>;
    /** Forget the addresses class scans learned (every class site). */
    forgetAddresses?(): Promise<boolean>;
    siteStatus(site?: string): Promise<{ setUp: boolean; signedIn: boolean; home?: string }>;
    check(site?: string): Promise<ScholarSetup>;
    installUv(): Promise<{ code: number; out: string }>;
    setupEngine(site?: string): Promise<boolean>;
    /** On a device that isn't the primary, the primary is asked instead: `relayed` names it. Without `site`, a check of everything runs on every class site. */
    run(task: 'daily' | 'import' | 'sync' | 'probe' | 'curriculum' | 'steps', arg?: string, site?: string): Promise<boolean | { relayed: string; online: boolean }>;
    /** Your devices: the drive they sync through, which one is the primary, and what it's running. */
    devices(): Promise<DevicesStatus>;
    /** Classes other devices share, found in every drive on this one, and what's missing when there are none. */
    devicesFind(): Promise<{ found: DeviceShare[]; notes: string[]; me: string }>;
    /** Use one of those here (this device follows the primary). */
    devicesJoin(choice: DeviceShare): Promise<{ ok: boolean; primary?: boolean; from?: string; waiting?: string }>;
    /** Classes withdrawn from (the log), and the ones Kea suspects and asks about. */
    withdrawn(): Promise<WithdrawnState>;
    /** The student withdrew from a class (on), or undoes it / says they're still in it (off). */
    setWithdrawn(courseId: string, on: boolean, code?: string): Promise<WithdrawnState>;
    /** Delete a class from Kea for good (archived by the engine; its study sets go too). */
    deleteClass(courseId: string): Promise<boolean>;
    /** Move a class to Past classes (archived), or back. */
    setArchived(courseId: string, on: boolean): Promise<boolean>;
    /** "No, I'm still in it" for a suspicion. */
    withdrawDismiss(courseId: string): Promise<WithdrawnState>;
    /** Make a device (by id) the one that scans. */
    makePrimary(id: string): Promise<DevicesStatus>;
    /** Sync through this drive: 'auto', 'onedrive', 'google', another drive's id, 'custom' or 'off'. */
    setDrive(choice: string): Promise<DevicesStatus>;
    /** Practice exams and flashcard decks, newest first. */
    studyList(): Promise<StudySet[]>;
    /** One set with its questions or cards. */
    studyGet(id: string): Promise<StudySetFull | null>;
    /** Class reading beside the scan (Advanced): how many dates need a look, by class code. Empty when it is off. */
    readingStatus(): Promise<Record<string, { look: number; site: string }>>;
    /** A class's dates that need a look. */
    readingFlags(code: string): Promise<ReadingFlag[]>;
    /** The person's answer to one: put it on the calendar (`pick` when the page gives two dates) or it isn't work. */
    readingSettle(code: string, flag: string, action: 'confirm' | 'dismiss', pick?: string): Promise<{ ok: boolean; error?: string }>;
    /** One item's history: created, each change (old → new), replaced or cancelled, with the scan and the reason. */
    itemHistory(id: string): Promise<{ id: string; title: string; sources: { title: string; source_type: string; url: string | null; retrieved_at: string }[]; events: HistoryEvent[] }>;
    curriculum(code: string, fresh?: boolean): Promise<ScholarCurriculum | null>;
    /** What changed on the calendar since a date (default a week ago). */
    changes(opts: { since?: string; course?: string }): Promise<{ since: string; events: (HistoryEvent & { title: string | null; course: string | null })[] }>;
    mailList(): Promise<MailList>;
    mailSync(): Promise<{ inbox: number; sent: number; unreadable?: boolean } | null>;
    /** A message to open in Messages (from its notification); `reply`: with the reply box open. */
    onOpenMail(cb: (id: string, reply: boolean) => void): () => void;
    /** A message in full, read from the class site (cached after the first time). */
    mailRead(id: string, refresh?: boolean): Promise<{ text: string; quoted?: string; at: string | null; noLink?: boolean }>;
    mailDraft(key: string, draft: MailDraft | null): Promise<boolean>;
    /** Send through the class site. sent: confirmed by the class site; otherwise the page was opened to finish there. */
    mailSend(msg: MailDraft & { draftKey?: string }): Promise<{ sent: boolean; shown?: boolean; why?: string }>;
    /** Create or replace a set the student made or imported. Returns its id. */
    studySaveMine(set: { id?: string; title: string; courseId: string; cards: { front: string; back: string; chapter?: string | null }[] }): Promise<string>;
    studyStar(k: string, on: boolean): Promise<boolean>;
    /** Save Learn progress for a set ({ [k]: 0 | 1 | 2 }); null resets it. */
    studyLearn(id: string, levels: Record<string, number> | null): Promise<boolean>;
    /** Record a Match time; returns the best. */
    studyMatch(id: string, ms: number): Promise<number | null>;
    studyReview(opts?: { courseId?: string; chapters?: string[]; sections?: string[]; limit?: number; newPerDay?: number }): Promise<ReviewQueue>;
    studyReviewMark(k: string, grade: 'again' | 'good' | 'easy', ctx: { courseId: string; chapter: string | null }): Promise<{ box: number; due: string }>;
    /** Ask Claude for a new set (for a test or assignment, or for chapters). Resolves with its id once queued. */
    /** mode: 'mix' reuses up to 60% saved questions and has Claude write the rest; 'saved' uses saved ones only (ready at once); 'new' writes them all. */
    studyMake(req: { id?: string; kind: StudyKind; courseId: string; chapters?: string[]; itemId?: string | null; count?: number; mode?: 'mix' | 'saved' | 'new'; /** Exactly these saved questions (keys). */ pick?: string[]; /** An identification set: pictures. */ pictures?: boolean }): Promise<string>;
    /** How many saved questions (or cards) a set on these chapters, or for this test, could reuse. */
    studySaved(req: { kind: StudyKind; courseId: string; chapters?: string[]; itemId?: string | null }): Promise<{ count: number }>;
    studyPool(req: { courseId: string; chapters: string[] }): Promise<PoolItem[]>;
    /** The questions Kea made for one test (its practice exams), by key. */
    testPool(req: { courseId: string; itemId: string }): Promise<{ courseId: string | null; keys: string[]; sets: number }>;
    studyImage(rel: string): Promise<string | null>;
    studyStepsFor(k: string): Promise<{ queued: boolean; courseCode: string; chapter: string }>;
    /** Teach: a new lesson on an answered question, or a follow-up to one (`lessonId` + `ask`). The text streams to onTeach. On the phone: asked of the PC ({ queued }). */
    teach(id: string, req: TeachRequest): Promise<{ lesson?: Lesson; error?: string; stopped?: boolean; queued?: boolean; /** A note that came with the lesson (Kea's backup wrote it). */ note?: string }>;
    teachStop(id: string): Promise<boolean>;
    /** Claude marks a typed answer against the model answer (PC only; none on the phone: the student marks it). */
    markShort?(id: string, req: { question: StudyQuestion; answer: string }): Promise<{ right?: boolean; why?: string; error?: string }>;
    /** Where a lesson is written now: an AI of the person's own, through the Kea account, or neither. (PC only.) */
    makeRoute?(): Promise<{ ok: boolean; way: 'kea' | 'key' | 'plan' | 'own'; why?: string; label?: string }>;
    teachRoute?(): Promise<{ via: 'kea' | 'key' | 'own' | 'shared' | 'ai' | 'none'; model?: string; error: string | null; label?: string; /** No AI of their own yet: asking offers to set one up. */ setup?: boolean }>;
    /**
     * One chapter's concept map (Kea 0.171), or null when it isn't written yet. `build`: write it now when it is missing
     * or out of date (online only; `skipped` says why not: offline, nothing to map, off, error). (PC only.)
     */
    conceptMap?(code: string, chapter: string, build?: boolean): Promise<{ map: ConceptMap | null; skipped: string | null; error: string | null }>;
    /** The chapters of a class that have a concept map. (PC only.) */
    conceptMaps?(code: string): Promise<{ chapter: string; label: string; concepts: number; mustKnow: number; built: string | null; source: 'ai' | 'outline'; missing: number }[]>;
    /**
     * "Teach me this": the lesson for a concept of a chapter, opened from a concept or from a question (Kea finds its
     * concept). It opens with the messages the student already got and where they are; the rest is written live,
     * a message at a time (chunkAt; internet needed). Its stage comes through onLesson. `fallback`: not a concept Kea can teach this way. (PC only.)
     */
    lessonOpen?(id: string, target: Record<string, unknown>): Promise<import('../../../packs/school/ui/Tutor').TutorResult>;
    /** A note on one idea, kept in the class notebook under the idea's chapter and name (packs/school/main/notes.cjs). (PC only.) */
    noteGet?(target: import('../studyNotes').NoteTarget): Promise<import('../studyNotes').NoteInfo>;
    noteSave?(target: import('../studyNotes').NoteTarget, note: { text?: string; peek?: boolean; drawing?: { png: string; strokes: import('../studyNotes').InkStroke[]; size: [number, number] }; keepDrawing?: string }): Promise<{ ok: boolean; error?: string; notebook?: string; heading?: string; note?: import('../studyNotes').StudyNote | null }>;
    /** "Review your notes": the ideas of a class (in `chapters`, when given) that have a note. */
    noteReviewList?(code: string, chapters?: string[] | null): Promise<import('../studyNotes').NoteListItem[]>;
    /** One note reviewed: "Got it" or "Not quite" (counts on the idea's place on the bar). */
    noteReview?(target: import('../studyNotes').NoteTarget, r: { got: boolean }): Promise<{ ok: boolean }>;
    /** Which concepts of a chapter have a lesson the student has started. Nothing is written. (PC only.) */
    lessonSaved?(code: string, chapter: string): Promise<Record<string, boolean>>;
    /** A lesson being opened: its stage; `chunk`: a message while it is written; `ask`: the chat box's answer so far. */
    onLesson?(cb: (m: { id: string; stage?: string; chunk?: import('../../../packs/school/lib/teachChat').TeachEvent; ask?: { n: number; text: string } }) => void): () => void;
    /**
     * The lesson chat, taught live (Kea 0.179): the student is on message `n`. It is written now when it isn't saved
     * (its reading comes through onLesson as `chunk` while it is written); nothing is written ahead. `skipped`: it
     * couldn't be written to Kea's checks, twice, and the lesson goes on to the next point. (PC only.)
     */
    chunkAt?(id: string, target: import('../../../packs/school/lib/teachChat').TeachTarget, n: number): Promise<{ chunk?: import('../../../packs/school/lib/teachChat').TeachSection; held?: string[]; skipped?: boolean; error?: string; offline?: boolean }>;
    /** Where the student is in a lesson: message `n`'s tries and whether it is passed, or `{ finished: true }`. Kept so the lesson opens there next time. */
    chunkPlace?(target: import('../../../packs/school/lib/teachChat').TeachTarget, n: number, st: import('../../../packs/school/lib/teachChat').TeachPlaceSave): Promise<{ ok: boolean }>;
    /** "Start over": the lesson's place and the student's own questions are cleared. */
    chunkStartOver?(target: import('../../../packs/school/lib/teachChat').TeachTarget): Promise<{ ok: boolean }>;
    /** The chat box under a lesson, on section `n`; `current`: 0 while the section's question is still open, else null. The answer streams through onLesson as `ask`. */
    chunkAsk?(id: string, target: import('../../../packs/school/lib/teachChat').TeachTarget, n: number, question: string, current: 0 | null): Promise<{ answer?: string; withheld?: boolean; error?: string }>;
    /**
     * Practice questions written on demand (Kea 0.173): a real class studies the questions written for the must-know
     * ideas of its chapters, one concept at a time. `concept: false`: this class studies its saved sets (a class the
     * student made). (PC only.)
     */
    /** `variants`: who makes new versions of the class's questions: 'ai', or 'code' (Kea alone: new numbers, sides swapped). */
    questionsMode?(courseId: string): Promise<{ concept: boolean; variants?: 'ai' | 'code' }>;
    /**
     * A real class's questions, one for each must-know line: what a Practice test draws from (`use: 'test'`: a version
     * written for tests first, never the one the line's last test asked), or the questions a past test asked (`keys`).
     */
    questionsFor?(req: { courseId: string; use?: 'practice' | 'test'; keys?: string[] }): Promise<{ concept: boolean; questions?: StudyQuestion[]; history?: Record<string, StudyHistory>; starred?: string[] }>;
    /** Opening Study on some chapters: the saved questions; with none yet, the first concepts' are written first (stages through onQuestions). */
    questionsOpen?(id: string, req: { courseId: string; chapters: string[]; topics?: string[] | null }): Promise<ConceptStudy>;
    /** The next concept's questions, written while the student works. */
    questionsNext?(req: { courseId: string; chapters: string[]; topics?: string[] | null }): Promise<{ questions: StudyQuestion[]; more: boolean; offline?: boolean }>;
    /** After a miss: one more question on the same must-know line (`k`: the question missed). */
    /**
     * After an answer to question `k`: the question its must-know line asks next (another version of it), which takes
     * that line's place in the round. `seen`: this session's answers, oldest first. `more`: a new version is being
     * written; ask again with `wait` to get it once it is there.
     */
    questionSpare?(req: { courseId: string; chapter: string; conceptId: string; k: string; seen?: string[]; wait?: boolean }): Promise<{ question?: StudyQuestion; none?: boolean; more?: boolean }>;
    /** "Count it as right": the student's wording joins the question's accept list. */
    questionCountRight?(req: { courseId: string; conceptId: string; k: string; wording: string }): Promise<{ ok: boolean; accept?: string[] }>;
    /** The bar (Kea 0.173): each chapter's must-know ideas by state, for a class that studies by concept. */
    conceptStates?(req: { courseId: string; chapters?: string[] | null }): Promise<ConceptStates>;
    onQuestions?(cb: (m: { id: string; stage?: string; question?: StudyQuestion }) => void): () => void;
    /** The saved lessons on a question, oldest first. */
    lessons(k: string): Promise<Lesson[]>;
    onTeach(cb: (m: { id: string; text: string }) => void): () => void;
    /** Every assignment's step-by-step guide, by item id (written ahead of time by the guides run). */
    guides(): Promise<Record<string, Guide>>;
    /** The Claude tab's class tools (packs/school/main/lookups.cjs). */
    classSearch(q: string, course?: string): Promise<{ ref: string; kind: string; course: string; title: string; snippet: string }[]>;
    classRead(ref: string): Promise<string>;
    lookup(req: { question: string; course?: string; context?: string }): Promise<string>;
    lookupWait(id: string, ms?: number): Promise<{ done: boolean; ok?: boolean; text?: string; summary?: string; progress?: string }>;
    /** Graded work for the Claude tab's assignment picker, soonest due first. */
    assignments(): Promise<AssignmentChoice[]>;
    /** One assignment written out whole for Claude: guide, the class site's instructions and rubric, its files' text. */
    assignmentBrief(id: string): Promise<(AssignmentChoice & { text: string; courseName?: string; instructor?: string; format?: { style?: 'mla' | 'apa' | 'chicago'; font?: string; sizePt?: number; lineHeight?: number; margins?: number; text: string } | null }) | null>;
    /** Write one assignment's guide again now (after the student unlocks its instructions). */
    guideRescan(id: string, code: string): Promise<{ queued: boolean }>;
    /** Write question banks for chapters that have none (on the primary); false when Claude isn't connected. */
    studyBanks(): Promise<boolean>;
    studyDelete(id: string): Promise<boolean>;
    /**
     * Study notebooks (.md files) and the folder they're in, newest change first. `synced`: the folder goes to the other
     * computers and the phone (the default one). `readOnly`: the phone, which only shows them.
     */
    notebookList(): Promise<{ dir: string; list: { name: string; file: string; modified: string; size: number }[]; synced?: boolean; readOnly?: boolean }>;
    notebookRead(name: string): Promise<string>;
    /** `base`: the text this save started from; when the file changed meanwhile, that text is kept too (`kept` names it). */
    notebookWrite(name: string, text: string, base?: string): Promise<{ name: string; file: string; modified: string; kept?: string | null }>;
    notebookCreate(name: string): Promise<{ name: string; file: string }>;
    notebookRename(from: string, to: string): Promise<{ name: string; file: string }>;
    /** items: how each question went, [key, right] (right null for an unmarked written answer). */
    studyAttempt(id: string, a: { score: number; total: number; n: number; items?: ([string, boolean | null] | [string, boolean | null, 'r' | 't'])[]; /** The study session the answers were given in. */ sid?: string }): Promise<boolean>;
    studyKnown(id: string, known: string[]): Promise<boolean>;
    stop(): Promise<boolean>;
    runStatus(): Promise<{ running: ScholarRun | null; queued: QueuedRun[] }>;
    activity(): Promise<ScholarRun[]>;
    news(): Promise<ScholarNews[]>;
    /** Announcements (straight from the class site) and what scans found, newest first. */
    inbox(): Promise<ScholarInboxItem[]>;
    markInboxRead(ids?: string[]): Promise<boolean>;
    deleteInbox(ids: string[]): Promise<boolean>;
    /** Look for new announcements now (no Claude). False when Kea isn't signed in. */
    checkInbox(): Promise<boolean>;
    /** Update the phone's copy now. */
    syncNow(): Promise<{ dir: string; hash: string } | null>;
    /** Every class's assignment folders a file can be handed in to (`peek`: only what is known already, no class-site look). */
    handInTargets(opts?: { peek?: boolean }): Promise<{ code: string; ou: string; folders: { id: number; name: string; due: string | null; closed: boolean; submitted: boolean }[] }[]>;
    /** Open the assignment's hand-in page on the class site with the file in its upload box. The student presses Submit there. */
    handIn(ou: string, folderId: number, file: string): Promise<{ attached: boolean }>;
    /** A class's overall grade and graded items, or null before anything is known. */
    grades(courseId: string, code: string): Promise<ScholarGrades | null>;
    /** Open a link: class-site pages in Kea's signed-in window, anything else in the web browser. */
    openLink(url: string): Promise<boolean>;
    /** A run paused by a Claude usage limit, waiting to continue. */
    pending(): Promise<ScholarPending | null>;
    /** Continue the paused run now, or the last stopped run of a task. */
    resume(task?: string): Promise<boolean>;
    onResume(cb: (p: ScholarPending | null) => void): () => void;
    onRun(cb: (r: ScholarRun & { running: boolean }) => void): () => void;
    onNews(cb: (n: ScholarNews) => void): () => void;
    onSetupLine(cb: (line: string) => void): () => void;
    onChanged(cb: () => void): () => void;
  };
  /** Share the Calendar to Google Calendar (or Apple, Outlook) through a private link (packs/school/main/calendarShare.cjs). */
  calendarShare: {
    status(): Promise<CalendarShareStatus>;
    on(): Promise<CalendarShareStatus>;
    off(): Promise<CalendarShareStatus>;
    now(): Promise<CalendarShareStatus>;
  };
  /** Kea Hub classes, study sets and leaderboards (typed in lib/hubClasses.ts). */
  hubClasses: { call(name: string, arg?: object): Promise<HubResult<any>>; onChanged(cb: () => void): () => void; onOpen(cb: (classId: string) => void): () => void };
}
