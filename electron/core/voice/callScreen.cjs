// A voice call's screen (call.cjs): Claude Code's own `/voice call` runs in a terminal nobody sees, and this reads
// what that terminal shows. Claude Code redraws only the characters that changed ("thinking" becomes "speaking" by
// writing "spea" over "thin"), so the bytes it sends can't be read as text: they are drawn on a terminal of our own
// (@xterm/headless) and the lines are read from that.
//
// What is read:
//   - the call's line at the bottom ("✔ Call · listening · ctrl+x m to mute · ctrl+x h to hang up"): what the call
//     is doing, and whether the microphone is muted;
//   - what was said ("User (voice): …", "Claude (voice): …"), in order;
//   - a question with answers to pick from (Claude Code's "Trust this folder?", a permission prompt): its words,
//     its answers, and which one the arrow is on;
//   - what a command answered ("⎿  Started a call with Claude.", "⎿  Ended the call.", or why it couldn't).
// No Electron in here, and nothing of Claude Code's is started here: the tests write a screen and read it back.
'use strict';

const COLS = 400; // (wide, so a line that was said is one line of the screen)
const ROWS = 50;

/** What the call's line says the call is doing, as Kea's own word; '' for a word Kea doesn't know. */
function statusOf(word) {
  const w = String(word || '').toLowerCase();
  if (/connect/.test(w)) return 'connecting';
  if (/listen/.test(w)) return 'listening';
  if (/think|work/.test(w)) return 'thinking';
  if (/speak|talk/.test(w)) return 'speaking';
  if (/^muted/.test(w)) return 'listening';
  return '';
}

const CALL_LINE = /Call\s+·\s+([^·]+?)\s+·\s+ctrl\+x m to (mute|unmute)/i;
const SAID = /^\s*(User|Claude) \(voice\):\s*(.*\S)\s*$/;
const POINTER = /^(\s*)([❯›]\s+)(\S.*?)\s*$/;
const ANSWERED = /^\s*⎿\s+(.*\S)\s*$/;
const BOX = /^[\s│|╭╮╰╯─━]*$/;
const strip = (l) => String(l).replace(/^[\s│|]+/, '').replace(/[\s│|]+$/, '');

/**
 * Read a screen's lines. `lines`: every line there is, oldest first; `from`: where the part that shows now starts.
 * → { status, muted, said: [{ who: 'user' | 'claude', text }], menu: { text, options: [{ label, picked }] } | null,
 *     answers: [text] }
 */
function read(lines, from = 0) {
  const shown = lines.slice(from);
  let status = '';
  let word = '';
  let muted = false;
  let onCall = false;
  for (let i = shown.length - 1; i >= 0; i--) {
    const m = CALL_LINE.exec(shown[i]);
    if (!m) continue;
    onCall = true;
    word = m[1].trim();
    status = statusOf(word);
    muted = /^unmute$/i.test(m[2]) || /^muted/i.test(word);
    break;
  }
  const said = [];
  const answers = [];
  for (const l of lines) {
    const s = SAID.exec(l);
    if (s) said.push({ who: s[1] === 'User' ? 'user' : 'claude', text: s[2] });
    const a = ANSWERED.exec(l);
    if (a && !/^Tip:/i.test(a[1])) answers.push(a[1]);
  }
  // A question with answers to pick from: the line the arrow is on, the lines above and below it that start in the
  // same column (the other answers), and the words above them. (The message box has an arrow too, but stands alone
  // between two rules; a command's echo has its answer under it, marked ⎿.)
  let menu = null;
  for (let i = shown.length - 1; i >= 0 && !menu; i--) {
    const at = POINTER.exec(shown[i]);
    if (!at) continue;
    const col = at[1].length + at[2].length;
    const option = (l) => {
      const m = /^(\s*)(\S.*?)\s*$/.exec(l);
      return m && m[1].length === col && !/^[⎿─━│|╭╮╰╯]/.test(m[2]) ? m[2] : null;
    };
    let start = i;
    while (start > 0 && option(shown[start - 1]) !== null) start--;
    let end = i;
    while (end < shown.length - 1 && option(shown[end + 1]) !== null) end++;
    if (end === start) continue;
    const label = (l) => l.replace(/^\d+\.\s+/, '').trim();
    const options = [];
    for (let y = start; y <= end; y++) options.push({ label: label(y === i ? at[3] : option(shown[y])), picked: y === i });
    const above = [];
    for (let y = start - 1; y >= 0 && above.length < 8; y--) {
      if (BOX.test(shown[y])) {
        if (above.length) break;
        continue;
      }
      above.unshift(strip(shown[y]));
    }
    menu = { text: above.join('\n'), options };
  }
  return { status, word, muted, onCall, said, menu, answers };
}

/** A terminal nobody sees: write what Claude Code sends, read what it shows. */
function createScreen({ cols = COLS, rows = ROWS } = {}) {
  const { Terminal } = require('@xterm/headless');
  const term = new Terminal({ cols, rows, scrollback: 4000, allowProposedApi: true });
  return {
    cols,
    rows,
    /** Draw what the program sent. → a promise, done when it is on the screen. */
    write: (data) => new Promise((resolve) => term.write(data, resolve)),
    /** Every line (oldest first; a line the terminal wrapped is one line again), and where the showing part starts. */
    lines() {
      const b = term.buffer.active;
      const out = [];
      let from = 0;
      for (let y = 0; y < b.length; y++) {
        const line = b.getLine(y);
        if (!line) continue;
        if (y === b.baseY) from = out.length;
        const text = line.translateToString(true);
        if (line.isWrapped && out.length) out[out.length - 1] += text;
        else out.push(text);
      }
      return { lines: out, from: Math.min(from, out.length) };
    },
    read() {
      const { lines, from } = this.lines();
      return read(lines, from);
    },
    dispose: () => term.dispose()
  };
}

/** The keys that pick answer `index` of a menu (0 for the first): the arrows from the one picked now, then Enter. */
function keysFor(menu, index) {
  const at = Math.max(0, menu.options.findIndex((o) => o.picked));
  const step = index > at ? '\x1b[B' : '\x1b[A';
  return [...Array(Math.abs(index - at)).fill(step), '\r'];
}

/** Which kind of question a menu is: Claude Code's "trust this folder", a permission prompt, or something else. */
function kindOf(menu) {
  const words = `${menu.text}\n${menu.options.map((o) => o.label).join('\n')}`;
  if (/trust/i.test(words) && menu.options.some((o) => /exit|no\b/i.test(o.label))) return 'trust';
  if (menu.options.some((o) => /^yes\b/i.test(o.label)) && menu.options.some((o) => /^no\b/i.test(o.label))) return 'permission';
  return 'other';
}
/** The answer that says yes (never "yes, and don't ask again"), and the one that says no; -1 when there is none. */
const yesOf = (menu) => menu.options.findIndex((o) => /^yes\b/i.test(o.label) && !/don.t ask|always|all /i.test(o.label));
const noOf = (menu) => menu.options.findIndex((o) => /^no\b/i.test(o.label));

module.exports = { createScreen, read, statusOf, keysFor, kindOf, yesOf, noOf, COLS, ROWS };
