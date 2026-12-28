// Studying on the phone (since the rebuild): the study sets and progress come in the phone feed (feed/study/…), what's
// done here is kept on the phone and merged over the computer's copy with the same rules the computer uses
// (packs/school/main/studyMerge.cjs), and it goes back in phone.json's `study`, which the computer merges
// (devices.cjs mergeStudy). Answers are saved like the desktop's Study stream: attempts under `stream-<courseId>`,
// each answer [key, right] (a relearn answer [key, right, 'r']), keyed by the question's wording as study.cjs does.
import mergeCjs from '../../../packs/school/main/studyMerge.cjs';
import { historyFrom, type QueueItem } from '../../../packs/school/lib/studyQueue';
import type { Feed } from './model';
import { saveStudyOut, setStudySource } from './mine';
import { conceptSets, withConcepts } from './concepts';

const { PROGRESS, mergeProgress } = mergeCjs as { PROGRESS: string[]; mergeProgress(a: any, b: any): { files: Record<string, any>; changed: boolean } };
const KEY = 'kea.studyOut';

// ---------- The question's key (study.cjs keyOf: sha1 of its wording, lower case, punctuation as spaces; 12 hex) ----------
function sha1hex(text: string): string {
  const msg = new TextEncoder().encode(text);
  const len = msg.length;
  const words = new Uint32Array((((len + 8) >> 6) + 1) * 16);
  for (let i = 0; i < len; i++) words[i >> 2] |= msg[i] << (24 - (i % 4) * 8);
  words[len >> 2] |= 0x80 << (24 - (len % 4) * 8);
  words[words.length - 1] = len * 8;
  let [a, b, c, d, e] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
  const w = new Uint32Array(80);
  const rol = (x: number, n: number) => (x << n) | (x >>> (32 - n));
  for (let i = 0; i < words.length; i += 16) {
    for (let t = 0; t < 16; t++) w[t] = words[i + t];
    for (let t = 16; t < 80; t++) w[t] = rol(w[t - 3] ^ w[t - 8] ^ w[t - 14] ^ w[t - 16], 1);
    let [A, B, C, D, E] = [a, b, c, d, e];
    for (let t = 0; t < 80; t++) {
      const f = t < 20 ? (B & C) | (~B & D) : t < 40 ? B ^ C ^ D : t < 60 ? (B & C) | (B & D) | (C & D) : B ^ C ^ D;
      const k = t < 20 ? 0x5a827999 : t < 40 ? 0x6ed9eba1 : t < 60 ? 0x8f1bbcdc : 0xca62c1d6;
      const tmp = (rol(A, 5) + f + E + k + w[t]) >>> 0;
      E = D;
      D = C;
      C = rol(B, 30) >>> 0;
      B = A;
      A = tmp;
    }
    a = (a + A) >>> 0;
    b = (b + B) >>> 0;
    c = (c + C) >>> 0;
    d = (d + D) >>> 0;
    e = (e + E) >>> 0;
  }
  return [a, b, c, d, e].map((x) => x.toString(16).padStart(8, '0')).join('');
}
const norm = (s: unknown) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export const keyOf = (it: any): string => it.k || sha1hex(norm(it.q ?? it.front) + (Array.isArray(it.pairs) ? norm(JSON.stringify(it.pairs)) : '')).slice(0, 12);

// ---------- Progress: the computer's copy with this phone's laid over it ----------
type Files = Record<string, any>;
const loadMine = (): Files => {
  try {
    return JSON.parse(localStorage.getItem(KEY) || 'null') || {};
  } catch {
    return {};
  }
};
let mineFiles: Files = loadMine();
setStudySource(() => (Object.keys(mineFiles).length ? mineFiles : null));
export function progressOf(feed: Feed): Files {
  const base = Object.fromEntries(PROGRESS.map((f) => [f, feed.study[f] || {}]));
  return mergeProgress(base, mineFiles).files;
}
function change(fn: (f: Files) => void) {
  const next = JSON.parse(JSON.stringify(mineFiles));
  fn(next);
  mineFiles = next;
  saveStudyOut(mineFiles);
}

export interface Question extends QueueItem {
  type: 'mc' | 'multi' | 'tf' | 'num' | 'short' | 'blank' | 'match';
  q: string;
  choices?: string[];
  answer: any;
  wrong?: string[];
  explain?: string;
  tolerance?: number;
  unit?: string | null;
  accept?: string[];
  pairs?: [string, string][];
  steps?: any[];
  asks?: string;
  final?: { math?: string; text?: string };
  setId: string;
  /** A question written for a concept of the class (Kea 0.173): its concept and must-know line; `tolerance` is relative. */
  conceptId?: string;
  line?: string;
}
export interface Card {
  k: string;
  front: string;
  back: string;
  chapter?: string | null;
}
export interface SetEntry {
  id: string;
  title: string;
  kind: 'exam' | 'cards' | string;
  course?: { code?: string; id?: string } | string;
  status?: string;
}
const courseCodeOf = (e: SetEntry) => (typeof e.course === 'string' ? e.course : e.course?.code || '');

// A real class's concept questions (Kea 0.173, ./concepts.ts): asked instead of the questions Kea wrote for it before.
export { STUDY_OFFLINE } from './concepts';
/** Whether this class studies concept questions (so: online only, and no old banks). */
export const isConceptClass = (feed: Feed, code: string) => conceptSets(feed.study).has(code);

/** The ready sets, each with its questions or cards keyed. */
export function setsOf(feed: Feed): { entry: SetEntry; code: string; questions: Question[]; cards: Card[] }[] {
  const index: SetEntry[] = Array.isArray(feed.study['index.json']) ? feed.study['index.json'] : [];
  const gone = { ...(feed.study['deleted.json'] || {}), ...(mineFiles['deleted.json'] || {}) };
  const out: { entry: SetEntry; code: string; questions: Question[]; cards: Card[] }[] = [];
  for (const e of index) {
    if (!e?.id || (e.status && e.status !== 'ready') || gone[e.id]) continue;
    const set = feed.study[`sets/${e.id}.json`] || feed.study[`local/${e.id}.json`] || feed.study[`mine/${e.id}.json`];
    if (!set) continue;
    const code = courseCodeOf(e) || String(set.course?.code || '') || String((e as any).courseCode || '');
    const questions: Question[] = (set.questions || []).filter((q: any) => q?.q && q.type).map((q: any) => ({ ...q, k: keyOf(q), setId: e.id }));
    const cards: Card[] = (set.cards || []).filter((c: any) => c?.front && c.back).map((c: any) => ({ ...c, k: keyOf(c) }));
    out.push({ entry: e, code, questions, cards });
  }
  // (A class with concept questions asks those, not the questions Kea wrote for it before.)
  return withConcepts(out, feed.study);
}

/** Each question's history so far (relearn answers left out), from every device. */
export const historyOf = (feed: Feed) => historyFrom(progressOf(feed)['attempts.json'] || {});

/** Save a batch of answers from a Study session as one attempt of the class's stream. */
export function saveAnswers(courseId: string, items: ([string, boolean | null] | [string, boolean | null, 'r'])[]) {
  if (!items.length) return;
  const counted = items.filter((x) => x.length === 2 && x[1] != null);
  change((f) => {
    const a = (f['attempts.json'] ||= {});
    // ("p-": practice. The phone's answers make an idea Learning and never Mastered, which is earned in a quiz on the
    // computer: packs/school/main/conceptStates.cjs, Kea 0.179.)
    const at = new Date().toISOString();
    (a[`stream-${courseId}`] ||= []).push({ at, sid: `p-phone-${at.slice(0, 10)}`, score: counted.filter((x) => x[1]).length, total: counted.length, n: items.length, items });
  });
}

/** Flashcards known in a set (the newer copy of the set's list wins). */
export function knownOf(feed: Feed, setId: string): Set<string> {
  const c = progressOf(feed)['cards.json']?.[setId];
  return new Set(Array.isArray(c?.known) ? c.known.filter((x: unknown) => typeof x === 'string') : []);
}
export function setKnown(feed: Feed, setId: string, keys: string[]) {
  change((f) => {
    (f['cards.json'] ||= {})[setId] = { known: [...new Set(keys)], at: new Date().toISOString() };
  });
  void feed;
}

export function forgetStudy() {
  mineFiles = {};
  localStorage.removeItem(KEY);
}
