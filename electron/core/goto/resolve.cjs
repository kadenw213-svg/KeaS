// "Take me to …" (Stage 18): what the person said, matched against the things Kea can open, with no AI.
//
//   parse(text, now)        what was asked: the words that name the thing, the kind of thing ("exam", "document",
//                           "chat"), and when ("tonight", "tomorrow", "this week")
//   rank(asked, candidates) every candidate with a score, best first
//   decide(ranked)          { pick, sure, list }: `sure` when one candidate fits everything asked and nothing else
//                           comes close; otherwise `list` is the few that might be meant (for the one small AI call,
//                           or for the person to pick from)
//
// A candidate: { id, type, title, also?, hint?, kind?, date?, dateEnd?, done?, at?, target }
//   type    place | setting | workspace | file | tab | chat | date | note | site | link
//   also    other words it answers to (a class's name, a site's address, a folder)
//   kind    a dated item's kind (exam, due, shift, event…), a file's extension
//   at      when it was last used (ms), for a small nudge toward what is fresh
//   target  what the window opens (src/core/goto/go.ts openTarget)
// No Electron and no files in here.
'use strict';

const GO = /^(?:(?:hey |ok |okay )?kea[, ]+)?(?:please |can you |could you |let'?s )?(?:take me (?:back )?to|bring (?:me )?(?:up|to|back to)|bring up|go (?:back )?to|open up|open|show me|show|pull up|jump to|navigate to|get me to|launch|where is|where'?s|where are|find)\b[\s:,]*/i;
/** The same asking anywhere in what was said, for speech and longer messages ("um, okay, so can you pull up the budget"). */
const GO_ANYWHERE = /\b(?:take me (?:back )?to|bring (?:me )?(?:up|to|back to)|bring up|go (?:back )?to|open(?: up)?|show(?: me)?|pull up|jump to|navigate to|get me to|launch|where is|where'?s|where are|find)\b/i;
const asksToGo = (text) => GO_ANYWHERE.test(String(text || ''));
/** Words that say two things are wanted, or that something is to be made or changed: that is work for the chat's AI. */
const WORK = /\b(?:and then|then|after that|write|draft|make|create|build|change|fix|edit|add|delete|remove|send|email|reply|summari[sz]e|explain|rename|move|copy|compare|translate|schedule|remind)\b/i;

const STOP = new Set(['my', 'the', 'a', 'an', 'to', 'for', 'of', 'in', 'on', 'at', 'i', 'me', 'we', 'us', 'where', 'that', 'is', 'it', 'its', 'up', 'please', 'kea', 'with', 'about', 'from', 'and', 'our', 'do', 'can', 'you', 'go', 'one', 'thing', 'stuff', 'page', 'place', 'screen', 'tab', 'have', 'has', 'was', 'are', 'be', 'which', 'what', 'need', 'want', 'into', 'by', 'so', 'just', 's']);

/** Kinds of thing a word can stand for: [the hint, the words that mean it]. */
const KINDS = [
  ['exam', ['exam', 'exams', 'test', 'tests', 'quiz', 'quizzes', 'midterm', 'midterms', 'final', 'finals']],
  ['work', ['assignment', 'assignments', 'homework', 'hw', 'paper', 'essay', 'lab', 'discussion', 'worksheet']],
  ['shift', ['shift', 'shifts']],
  ['event', ['event', 'events', 'appointment', 'meeting']],
  ['file', ['document', 'documents', 'doc', 'docs', 'file', 'files', 'spreadsheet', 'sheet', 'presentation', 'slides', 'deck', 'pdf']],
  ['chat', ['chat', 'chats', 'conversation', 'thread']],
  ['note', ['note', 'notes']],
  ['site', ['site', 'website', 'portal', 'link', 'login']],
  ['setting', ['setting', 'settings', 'preferences', 'options']],
  ['workspace', ['workspace', 'workspaces']]
];
const KIND_OF = new Map(KINDS.flatMap(([k, words]) => words.map((w) => [w, k])));
/** A file's extension → the word people call it by. */
const FILE_WORDS = { docx: ['document', 'doc'], doc: ['document', 'doc'], md: ['document', 'doc'], txt: ['document', 'doc'], kea: ['document', 'doc'], xlsx: ['spreadsheet', 'sheet'], xls: ['spreadsheet', 'sheet'], csv: ['spreadsheet', 'sheet'], pptx: ['presentation', 'slides', 'deck'], ppt: ['presentation', 'slides', 'deck'], pdf: ['pdf'] };

const DAY = 864e5;
const pad = (n) => String(n).padStart(2, '0');
/** YYYY-MM-DD on this PC's clock. */
const dayOf = (t) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/** A word as it is compared: lower case, without a plural or an -ing. */
function stem(w) {
  let s = String(w).toLowerCase().replace(/[’']s$/, '');
  if (s.length > 4 && s.endsWith('ies')) return `${s.slice(0, -3)}y`;
  if (s.length > 5 && s.endsWith('ing')) s = s.slice(0, -3);
  else if (s.length > 4 && /(?:ches|shes|sses|xes|zes)$/.test(s)) s = s.slice(0, -2);
  else if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss')) s = s.slice(0, -1);
  return s;
}
const tokens = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9]+/).filter(Boolean);
const stems = (s) => tokens(s).map(stem);

/** The time words in `text`: { from, to, left } (days, both included) or null. `left` is the text without them. */
function timeIn(text, now) {
  const today = new Date(now);
  today.setHours(12, 0, 0, 0);
  const t0 = today.getTime();
  const range = (a, b) => ({ from: dayOf(t0 + a * DAY), to: dayOf(t0 + b * DAY) });
  const dow = today.getDay();
  const tries = [
    [/\b(?:tonight|today|this (?:morning|afternoon|evening))\b/i, () => range(0, 0)],
    [/\btomorrow(?: (?:morning|afternoon|evening|night))?\b/i, () => range(1, 1)],
    [/\byesterday\b/i, () => range(-1, -1)],
    [/\bthis weekend\b/i, () => range((6 - dow + 7) % 7, (6 - dow + 7) % 7 + 1)],
    [/\bthis week\b/i, () => range(0, 6 - dow + 1)],
    [/\bnext week\b/i, () => range(7 - dow + 1, 14 - dow)],
    [/\b(?:overdue|late|missing)\b/i, () => range(-60, -1)],
    [new RegExp(`\\b(?:(next|this|on) )?(${WEEKDAYS.join('|')})\\b`, 'i'), (m) => {
      const want = WEEKDAYS.indexOf(m[2].toLowerCase());
      let ahead = (want - dow + 7) % 7;
      if (/next/i.test(m[1] || '') && ahead < 7 - dow) ahead += 7;
      return range(ahead, ahead);
    }]
  ];
  for (const [re, fn] of tries) {
    const m = re.exec(text);
    if (m) return { ...fn(m), left: `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}` };
  }
  return null;
}

/**
 * What was asked. → { text, go, work, natural, words, kinds, time, due, next }
 *   go       it starts the way people ask to be taken somewhere ("take me to", "open", "bring up"…)
 *   work     it also asks for something to be made or changed, so it is the chat AI's, not a place to go
 *   natural  a sentence, not a search word: the bar shows where it leads
 *   words    the words that name the thing (stems); kinds: the kinds of thing it named
 */
function parse(text, now = Date.now()) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  const m = GO.exec(raw);
  let rest = (m ? raw.slice(m[0].length) : raw).replace(/[?!.]+$/, '');
  const work = WORK.test(rest) || rest.split(' ').length > 14;
  const due = /\b(?:due|upcoming|coming up)\b/i.test(rest);
  const next = /\b(?:next|upcoming|soonest)\b/i.test(rest) && !/\bnext (?:week|sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i.test(rest);
  const time = timeIn(rest, now);
  if (time) rest = time.left;
  rest = rest.replace(/\b(?:due|upcoming|coming up|soonest)\b/gi, ' ');
  if (next) rest = rest.replace(/\bnext\b/gi, ' ');
  const words = [];
  const kinds = [];
  for (const w of tokens(rest)) {
    if (STOP.has(w)) continue;
    const k = KIND_OF.get(w);
    if (k) kinds.push({ kind: k, word: stem(w) });
    else words.push(stem(w));
  }
  const uniq = [...new Set(words)];
  return {
    text: raw,
    go: !!m,
    work,
    natural: !!m || !!time || due || uniq.length + kinds.length >= 3,
    words: uniq,
    kinds: kinds.filter((k, i) => kinds.findIndex((x) => x.word === k.word) === i),
    time: time ? { from: time.from, to: time.to } : null,
    due,
    next
  };
}

/** How well one asked word matches one of a candidate's words: 1 the same, 0.8 one starts the other, else 0. */
function wordMatch(w, t) {
  if (w === t) return 1;
  if (w.length >= 3 && t.length >= 3 && (t.startsWith(w) || w.startsWith(t))) return 0.8;
  return 0;
}
const best = (w, list) => {
  let b = 0;
  for (const t of list) {
    const s = wordMatch(w, t);
    if (s > b) b = s;
    if (b === 1) break;
  }
  return b;
};

/** Whether a candidate is the kind of thing a kind word means. */
function isKind(c, kind) {
  switch (kind) {
    case 'exam':
      return c.type === 'date' && /exam|test|quiz|midterm|final/i.test(`${c.kind || ''}`);
    case 'work':
      return c.type === 'date' && /due|assignment|work|homework/i.test(`${c.kind || ''}`);
    case 'shift':
      return c.type === 'date' && c.kind === 'shift';
    case 'event':
      return c.type === 'date' && /event|class|session/i.test(`${c.kind || ''}`);
    case 'file':
      return c.type === 'file' || c.type === 'tab';
    case 'chat':
      return c.type === 'chat';
    case 'note':
      return c.type === 'note';
    case 'site':
      return c.type === 'site' || c.type === 'link';
    case 'setting':
      return c.type === 'setting';
    case 'workspace':
      return c.type === 'workspace';
    default:
      return false;
  }
}

/** A candidate's words, worked out once and kept on it. */
function wordsOf(c) {
  if (c._w) return c._w;
  const title = stems(c.title);
  const also = stems(c.also);
  if (c.type === 'file' || c.type === 'tab') {
    const ext = /\.([a-z0-9]{1,8})$/i.exec(String(c.title || ''))?.[1]?.toLowerCase();
    if (ext) also.push(...(FILE_WORDS[ext] || []).map(stem));
  }
  Object.defineProperty(c, '_w', { value: { title, also }, enumerable: false });
  return c._w;
}

/** One candidate's score for what was asked, with what it was made of. 0: it doesn't fit at all. */
function score(asked, c, now = Date.now()) {
  const w = wordsOf(c);
  let got = 0;
  let inTitle = 0;
  for (const word of asked.words) {
    const t = best(word, w.title);
    const a = t >= 0.8 ? 0 : best(word, w.also) * 0.6;
    got += Math.max(t, a);
    if (t) inTitle++;
  }
  // (Being the right kind of thing is not enough: "the secret document" is not every document. At least half of
  // the words that name it have to be there.)
  if (asked.words.length && got / asked.words.length < 0.5) return { score: 0, cover: 0 };
  for (const k of asked.kinds) {
    // (The kind of thing it is, or the word itself in its name: "notes" finds a note and a file called "Lecture notes".)
    const named = Math.max(best(k.word, w.title), best(k.word, w.also) * 0.6);
    const fits = isKind(c, k.kind) ? 1 : 0;
    got += Math.max(named, fits);
    if (named >= 0.8) inTitle++;
  }
  const terms = asked.words.length + asked.kinds.length;
  const dated = c.type === 'date' && !!c.date;
  const inTime = asked.time && dated ? !((c.dateEnd || c.date) < asked.time.from || c.date > asked.time.to) : false;
  // (Nothing but a time was asked, "what's due tonight": only dated things can answer.)
  if (!terms) {
    if (!(asked.time || asked.due || asked.next) || !dated) return { score: 0, cover: 0 };
    if (asked.time && !inTime) return { score: 0, cover: 0 };
  }
  const cover = terms ? got / terms : 1;
  if (terms && cover <= 0) return { score: 0, cover: 0 };
  let s = cover;
  // (A name that is all of what was asked beats a longer name that merely contains it.)
  if (w.title.length) s += 0.15 * Math.min(1, inTitle / w.title.length);
  if (asked.time) {
    if (inTime) s += 0.5;
    else if (dated) s *= 0.3;
    else s *= 0.85;
  }
  if ((asked.due || asked.next) && dated) {
    // (What is coming, soonest first; what is already done or long past drops.)
    const days = (new Date(`${c.date}T12:00:00`).getTime() - now) / DAY;
    if (days >= -1) s += 0.25 * (1 - Math.min(1, Math.max(0, days) / 30));
    else if (!asked.time) s *= 0.5;
  } else if ((asked.due || asked.next) && !dated) s *= 0.7;
  else if (dated && !asked.time) {
    // (One of several with the same name, a class that meets every week: the nearest one, what is coming first.)
    const days = (new Date(`${c.date}T12:00:00`).getTime() - now) / DAY;
    s += 0.05 * (days >= -0.5 ? 1 - Math.min(1, days / 30) : 0.5 * (1 - Math.min(1, -days / 30)));
  }
  if (c.done) s *= 0.8;
  // (A small nudge toward what was used lately, never enough to beat a better name.)
  if (c.at) s += 0.06 * Math.max(0, 1 - (now - c.at) / (30 * DAY));
  if (c.type === 'place') s += 0.04;
  if (c.type === 'tab') s += 0.03;
  return { score: s, cover };
}

/** Every candidate that fits at all, best first: [{ c, score, cover }]. */
function rank(asked, candidates, now = Date.now()) {
  const out = [];
  for (const c of candidates) {
    const r = score(asked, c, now);
    if (r.score > 0) out.push({ c, score: r.score, cover: r.cover });
  }
  return out.sort((a, b) => b.score - a.score || String(a.c.title).localeCompare(String(b.c.title)));
}

const sameTarget = (a, b) => JSON.stringify(a.target) === JSON.stringify(b.target);
const LIST = 6;

/**
 * What to do with the ranking. → { pick, sure, list }
 *   sure: the first fits everything asked and the next one is clearly behind → go there, no AI.
 *   otherwise `list` holds the ones that could be meant (at most 6); empty: nothing fits.
 */
function decide(ranked) {
  // (The same thing found two ways, a file that is also open in a tab, is one choice.)
  const list = [];
  for (const r of ranked) {
    if (r.cover < 0.5) continue;
    // (So is something that repeats under one name: the best of them stands for all.)
    if (!list.some((x) => sameTarget(x.c, r.c) || (r.c.same && x.c.same === r.c.same))) list.push(r);
    if (list.length >= LIST + 1) break;
  }
  if (!list.length) return { pick: null, sure: false, list: [] };
  const [first, second] = list;
  const near = list.filter((r) => r.score >= first.score - 0.35).slice(0, LIST);
  const sure = first.cover >= 0.99 && (!second || first.score - second.score >= 0.12);
  return { pick: first.c, sure, list: near.map((r) => r.c) };
}

/** The one small question for the AI when it isn't sure: what was said and the few candidates, nothing else. */
function pickPrompt(text, list) {
  return {
    system: 'A person told an app where they want to go. Pick the one place they mean from the numbered list. Answer with its number only. Answer 0 if none of them is what they asked for.',
    prompt: `They said: "${String(text).slice(0, 200)}"\n\n${list.map((c, i) => `${i + 1}. ${String(c.title).slice(0, 80)} (${c.label || c.type}${c.hint ? `, ${String(c.hint).slice(0, 60)}` : ''})`).join('\n')}`
  };
}
/** The AI's answer → the index it picked (0-based), -1 for none or anything that isn't one of the numbers. */
function pickAnswer(answer, n) {
  const m = /\d+/.exec(String(answer || ''));
  const i = m ? Number(m[0]) : 0;
  return i >= 1 && i <= n ? i - 1 : -1;
}

module.exports = { parse, rank, decide, score, stem, pickPrompt, pickAnswer, dayOf, GO, asksToGo };
