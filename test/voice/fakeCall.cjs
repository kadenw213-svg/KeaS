// A stand-in for Claude Code's `/voice call`, for tests and the walk (never a real call: no microphone, no AI).
// It draws what Claude Code 2.1.358 draws in a terminal, the way it draws it (only the characters that changed), and
// answers the keys Kea presses:
//   "Trust this folder?" (the arrow starts on "No, exit") → the banner → "Started a call with Claude." → the call's
//   line: connecting…, listening → what was said, thinking, speaking → a permission prompt → listening, until
//   `/voice hangup` (or ctrl+x h) → "Ended the call."; `/voice mute` and `/voice unmute` on the way.
// FAKE_CALL_MODE: ok (default) | old (no /voice command) | nomic (the call can't start) | drop (the program dies
// mid-call) | quiet (no talk and no prompt: it just listens). FAKE_CALL_TRUST=0: no trust question.
// FAKE_CALL_LOG: a file that gets one line for each thing that happened (the command line, each answer, each command).
// With --session-id and CLAUDE_CONFIG_DIR it writes the session's record as Claude Code does (FAKE_CALL_RECORD=0: not).
'use strict';
const fs = require('fs');
const path = require('path');

const MODE = process.env.FAKE_CALL_MODE || 'ok';
const STEP = Number(process.env.FAKE_CALL_STEP_MS) || 120;
const argv = process.argv.slice(2);
const note = (line) => {
  if (process.env.FAKE_CALL_LOG) fs.appendFileSync(process.env.FAKE_CALL_LOG, `${line}\n`);
};
note(`argv ${JSON.stringify(argv)}`);
note(`cwd ${process.cwd()}`);

const out = (s) => process.stdout.write(s);
const HINT = 'ctrl+x m to mute · ctrl+x h to hang up';
const RULE = '─'.repeat(120);

// ---------- The session's record, as Claude Code writes it ----------
const session = argv[argv.indexOf('--session-id') + 1];
const record = argv.includes('--session-id') && process.env.CLAUDE_CONFIG_DIR && process.env.FAKE_CALL_RECORD !== '0' ? path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'), `${session}.jsonl`) : '';
const write = (j) => {
  if (!record) return;
  fs.mkdirSync(path.dirname(record), { recursive: true });
  fs.appendFileSync(record, `${JSON.stringify(j)}\n`);
};
const talk = (who, text) => write({ type: 'system', subtype: 'voice_call_talk', isMeta: true, content: `[TALK FROM A VOICE CALL - NOT USER INPUT]\n${who} (voice): ${text}`, origin: { kind: 'voice-call' } });

// ---------- Drawing ----------
// The part at the bottom that is drawn again and again: the message box between two rules, and under it the call's line.
let bottom = [];
let callWord = '';
let muted = false;
const callLine = () => (callWord ? `  ${callWord === 'connecting…' ? '…' : '✔'} Call · ${callWord} · ${muted ? HINT.replace('to mute', 'to unmute') : HINT}` : '');
function drawBottom() {
  bottom = [RULE, '❯ ', RULE, '  ⏸ manual mode on', ...(callWord ? [callLine()] : [])];
  out(bottom.join('\r\n'));
}
const eraseBottom = () => {
  if (!bottom.length) return;
  out(`\r${bottom.length > 1 ? `\x1b[${bottom.length - 1}A` : ''}\x1b[0J`);
  bottom = [];
};
/** A line that stays (what was said, a command's answer), above the part that is redrawn. */
function line(text) {
  eraseBottom();
  out(`${text}\r\n`);
  drawBottom();
}
/** The call's word changes: only the characters that differ are written, as Claude Code does. */
function setWord(word) {
  const was = callLine();
  callWord = word;
  const now = callLine();
  if (!was || !now || was.length !== now.length) {
    eraseBottom();
    return drawBottom();
  }
  bottom[bottom.length - 1] = now;
  let i = 0;
  while (i < now.length) {
    if (was[i] === now[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j < now.length && was[j] !== now[j]) j++;
    out(`\x1b[${i + 1}G${now.slice(i, j)}`);
    i = j;
  }
}
/** A question with answers to pick from, drawn in place of the bottom part. → the answer picked (its place), or -1 for Esc. */
function menu(lines, options, numbered, at = 0) {
  return new Promise((resolve) => {
    let drawn = 0;
    const draw = () => {
      if (drawn) out(`\r\x1b[${drawn - 1}A\x1b[0J`);
      const rows = [RULE, ...lines.map((l) => ` ${l}`), ...options.map((o, i) => ` ${i === at ? '❯' : ' '} ${numbered ? `${i + 1}. ` : ''}${o}`), ' enter to confirm · esc to cancel'];
      drawn = rows.length;
      out(rows.join('\r\n'));
    };
    eraseBottom();
    draw();
    onKey = (k) => {
      if (k === '\x1b[B') at = Math.min(options.length - 1, at + 1);
      else if (k === '\x1b[A') at = Math.max(0, at - 1);
      else if (k === '\r' || k === '\x1b' || (numbered && /^[1-9]$/.test(k) && Number(k) <= options.length)) {
        onKey = null;
        out(`\r\x1b[${drawn - 1}A\x1b[0J`);
        return resolve(k === '\x1b' ? -1 : k === '\r' ? at : Number(k) - 1);
      }
      draw();
    };
  });
}

// ---------- Keys ----------
let onKey = null; // a question is on the screen: every key is its
let typed = '';
let chord = false;
const commands = {
  '/voice hangup': () => hangUp(),
  '/voice mute': () => {
    muted = true;
    eraseBottom();
    drawBottom();
  },
  '/voice unmute': () => {
    muted = false;
    eraseBottom();
    drawBottom();
  }
};
function hangUp() {
  if (!callWord) return;
  callWord = '';
  write({ type: 'system', subtype: 'local_command', content: '<local-command-stdout>Ended the call.</local-command-stdout>' });
  line('❯ /voice hangup');
  line('  ⎿  Ended the call.');
  note('hung up');
}
function key(k) {
  if (onKey) return onKey(k);
  if (chord) {
    chord = false;
    if (k === 'h') return hangUp();
    if (k === 'm') return commands[muted ? '/voice unmute' : '/voice mute']();
    return;
  }
  if (k === '\x18') return void (chord = true);
  if (k === '\x03') return process.exit(0);
  if (k === '\r') {
    const cmd = typed.trim();
    typed = '';
    note(`typed ${cmd}`);
    if (commands[cmd] && callWord) commands[cmd]();
    return;
  }
  if (k.length === 1 && k >= ' ') typed += k;
}
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.on('data', (d) => {
  const s = String(d);
  // (Arrows arrive as one sequence; anything else, a key at a time.)
  const keys = s.match(/\x1b\[[A-D]|[\s\S]/g) || [];
  for (const k of keys) key(k);
});

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  if (process.env.FAKE_CALL_TRUST !== '0') {
    const pick = await menu(['Trust this folder?', process.cwd(), 'Files here can run code without asking. Learn more'], ['No, exit', 'Yes, I trust this folder'], false, 0);
    note(`trust ${pick === 1 ? 'yes' : 'no'}`);
    if (pick !== 1) process.exit(1);
  }
  out(' ▐▛███▛█   Claude Code v2.1.358\r\n▝▜██████▀  Opus 5.5 · Claude Max\r\n\r\n');
  drawBottom();
  await wait(STEP);
  line('❯ /voice call');
  if (MODE === 'old') {
    line('  ⎿  Unknown command: /voice');
    return;
  }
  if (MODE === 'nomic') {
    line('  ⎿  Couldn’t start the call: no microphone was found.');
    return;
  }
  write({ type: 'system', subtype: 'local_command', content: '<local-command-stdout>Started a call with Claude.</local-command-stdout>' });
  line('  ⎿  Started a call with Claude.');
  setWord('connecting…');
  await wait(STEP);
  setWord('listening');
  note('listening');
  if (MODE === 'quiet') return;
  await wait(STEP);
  if (MODE === 'drop') process.exit(3);
  line('User (voice): Open Instagram and log in.');
  talk('User', 'Open Instagram and log in.');
  setWord('thinking');
  await wait(STEP);
  // ("thinking" becomes "speaking" by writing "spea" over "thin".)
  setWord('speaking');
  line('Claude (voice): Opening Instagram now.');
  talk('Claude', 'Opening Instagram now.\nI’ll tell you when you are signed in.');
  await wait(STEP);
  setWord('listening');
  await wait(STEP);
  line('User (voice): Then email Dana the notes.');
  talk('User', 'Then email Dana the notes.');
  setWord('thinking');
  const pick = await menu(['Tool use', '  claude.ai Gmail - send_message(to: "dana@example.com") (MCP)', 'Do you want to proceed?'], ['Yes', 'Yes, and don’t ask again for claude.ai Gmail - send_message', 'No, and tell Claude what to do differently (esc)'], true, 0);
  note(`permission ${pick === 0 ? 'yes' : pick === 1 ? 'always' : 'no'}`);
  drawBottom();
  setWord('speaking');
  line(`Claude (voice): ${pick === 0 ? 'Sent.' : 'Okay, I won’t send it.'}`);
  talk('Claude', pick === 0 ? 'Sent.' : 'Okay, I won’t send it.');
  await wait(STEP);
  setWord('listening');
  note('idle');
})();
// (Like Claude Code, it stays open until it is closed.)
setInterval(() => {}, 1000);
