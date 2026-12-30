// The permission gate: the one place that decides whether a tool call runs, for every engine.
// (docs/contracts/stage2.md, section 4; Kea Suite plans/kea/rethink/build-plan.md 1.1.)
//
// Kea works without asking permission (owner, 2026-12-26: "instead of asking permission I want Claude to be able to
// just work, and only stop if it doesn't know what the user wants"). What the person asked for runs. The few
// questions left are for what they did not ask for and can't be taken back, and for money.
//
// It reads the record's effect:
//   read, write-local        run, never asking: ordinary work inside the project;
//   write-external           runs when the connection it needs was granted changes (granted when it was connected);
//   public                   runs when the person's own typed messages in this chat (the last few, or what they said
//                            when they started the job) asked for that action ("email Dana the notes" → a send,
//                            "delete the old drafts" → a delete), and inside a pipeline the person approved (the
//                            approval is the permission). A send, a post or a delete they never asked for asks once
//                            in the chat, with what and where. Deleting something big that can't be brought back (a
//                            repository, a whole account, a cloud folder) asks once even when asked for;
//   spends-money             always asks; with no one to ask, both are refused. A purchase in the Kea browser asks
//                            with its own card (logins/checkout.cjs): the price read by code, the person's own press.
// Before any of that, the outside-text rule (outsideText.cjs): a step that has read a web page, an email or a comment
// is refused the password store and sign-in codes. An email from such a step runs only to people the person's own
// message named (namedIn); to anyone else it asks, because the page may be what chose them.
// Tools an engine brings itself (Claude Code's shell and file tools, the person's own Claude connectors) come here
// through that engine's permission tool and are judged the same way, a connector's tool by its name. Its file tools
// read anywhere and change files in the chat's folder; a change outside it runs too (the run log keeps what the file
// held, so it can be undone) unless the step has read outside text, which asks.
// Every call is logged with its effect, size and time: the step counts are measured from that log.
//
// No Electron in here: asking, grants and caps are handed in, so the tests use it as it is.
'use strict';
const path = require('path');
const { reach, createRule } = require('./outsideText.cjs');
const { effectOf: chromeEffect } = require('../connect/claudeChrome.cjs');

// Verbs at the start of a tool name that only read. (No "query", "run" or "check": those can change things.)
const READ_VERBS = ['get', 'list', 'search', 'read', 'find', 'fetch', 'view', 'show', 'lookup', 'describe', 'download', 'retrieve', 'browse', 'preview', 'inspect', 'count', 'suggest'];
// Words in a tool name that mean it changes something, whatever verb it starts with.
const WRITE_WORDS = /(^|[_-])(create|update|delete|remove|send|post|write|edit|set|add|move|trash|archive|share|reply|forward|upload|insert|append|modify|patch|put|publish|invite|assign|apply|mark|label|approve|cancel|execute|run|respond|merge|close|comment|draft|spam|rename|copy|request|submit|pay|transfer|book|schedule)([_-]|$)/i;
// ...that it reaches other people or can't be taken back: these ask.
const PUBLIC_WORDS = /(^|[_-])(send|reply|forward|respond|post|publish|tweet|share|invite|submit|delete|remove|trash|cancel|merge|close|transfer|book|enroll|enrol|register|unsubscribe)([_-]|$)/i;
// ...that it spends money.
const MONEY_WORDS = /(^|[_-])(pay|payment|payout|purchase|buy|order|checkout|charge|donate|subscribe|refund)([_-]|$)/i;
// (A draft is made for the person to send themselves: a change, not a send.)
const DRAFT = /(^|[_-])draft([_-]|$)/i;

// What a public action is, from the tool's name, and the words in the person's own message that ask for it (owner,
// 2026-12-21, Kea 0.191: "let connections work without asking as long as it is clearly indicated by the user so dont
// just start sending emails rampantly but if i say to email this person X then you should be able to do that").
// The first row whose left side matches the tool decides. A draft is not on the list: it never asks.
// (Words that are also things, "the newest email", "what's the answer", count only where they are used as the action:
// not after "the", "my", "last"…, and with something after them.)
const NOT_A_THING = '(?<!\\b(?:the|an?|this|that|these|those|my|your|his|her|their|our|newest|latest|last|new|old|each|every|any|some|no|of|in|from|by)\\s)';
const SEND_WORDS = new RegExp(`\\b(?:send|(?<!looking )forward|respond|write (?:to|back)|tell (?!me\\b)\\w+|let \\w+ know|${NOT_A_THING}(?:e-?mail|mail|message|text|dm|reply|answer)\\s+\\S)`, 'i');
const ACTS = [
  [/post|publish|tweet|comment|share|upload/i, /\b(post|publish|tweet|comment|share|upload)\b/i],
  [/send|reply|forward|respond/i, SEND_WORDS],
  [/delete|trash|remove/i, /\b(delete|trash|remove|clear|get rid|clean ?up|bin)\b/i],
  [/cancel/i, /\b(cancel|call off)\b/i],
  [/event|calendar|schedule|book|invite|meeting/i, /\b(add|create|schedule|book|put|make|set ?up|move|reschedule|invite)\b/i],
  [/submit/i, /\b(submit|hand (it |this |that )?in|turn (it |this |that )?in)\b/i],
  [/enrol|register/i, /\b(enrol+|register|sign (me )?up)\b/i],
  [/unsubscribe/i, /\bunsubscribe\b/i],
  [/merge/i, /\bmerge\b/i],
  [/close/i, /\bclose\b/i],
  [/transfer/i, /\btransfer\b/i],
  [/message|mail/i, SEND_WORDS]
];
/**
 * Whether the person's own message clearly asks for what a tool does ("email Dana the notes" → Gmail's send). The AI
 * still decides who and what; this only stops a tool acting on its own, or on what a page or an email said. `tool`:
 * its name, any "mcp__server__" prefix ignored. An action no row knows is never "clearly asked": it asks.
 */
function clearlyAsked(personText, tool) {
  const t = String(personText || '');
  if (!t.trim()) return false;
  const action = ownName(tool);
  const hit = ACTS.find(([a]) => a.test(action));
  return !!hit && hit[1].test(t);
}

/** Whether one of several actions was clearly asked for (a click that hands in a form: "submit", "send" or "post"). */
const askedAny = (personText, acts) => (Array.isArray(acts) ? acts : [acts]).some((a) => clearlyAsked(personText, a));

// Mailbox words an address often starts with: they name no one, so they never count as "the person named them".
const NOT_A_NAME = new Set(['mail', 'email', 'info', 'contact', 'hello', 'team', 'admin', 'support', 'office', 'sales', 'help', 'noreply', 'reply', 'notes', 'news', 'the', 'and', 'for', 'com', 'org', 'net', 'edu', 'gmail', 'outlook', 'yahoo', 'hotmail', 'icloud']);
/** Every address or name a call would send to, from its input (to, cc, bcc, recipients…): strings, lists, { email, name }. */
function recipientsOf(input) {
  const out = [];
  const take = (v) => {
    if (typeof v === 'string') out.push(...v.split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean));
    else if (Array.isArray(v)) v.forEach(take);
    else if (v && typeof v === 'object') out.push([v.name, v.email || v.address].filter((x) => typeof x === 'string' && x.trim()).join(' '));
  };
  for (const [k, v] of Object.entries(input && typeof input === 'object' ? input : {})) if (/^(to|cc|bcc|recipients?|emails?|addresses|address|to_?(emails?|addresses|recipients))$/i.test(k)) take(v);
  return out.filter(Boolean);
}
const NAME_CUE = /^(to|cc|bcc|e-?mail|mail|message|text|tell|remind|ask|notify|ping|invite|let)$/i;
/** The words of a message that are used as someone's name: after "to", "email", "tell"…, or capitalised mid-sentence. */
function namesIn(personText) {
  const out = new Set();
  const text = String(personText || '');
  const add = (w) => {
    const low = String(w || '').toLowerCase();
    if (low.length >= 3 && !NOT_A_NAME.has(low)) out.add(low);
  };
  const words = text.split(/[^\p{L}\p{N}'’@.-]+/u).filter(Boolean);
  for (let i = 1; i < words.length; i++) if (NAME_CUE.test(words[i - 1])) add(words[i].replace(/[.'’-]+$/, ''));
  for (const m of text.matchAll(/(?<![.!?\n]\s{0,3})(?<=\S\s+)(\p{Lu}[\p{L}\p{N}'’-]+)/gu)) add(m[1]);
  return out;
}
/**
 * Whether everyone a call would send to was named by the person: the whole address is in their message, or a word of
 * the recipient's name or of the address before the @ is a name they used ("email Dana the notes", "send it to sam"
 * → dana.lee@example.com, sam@…; not "summary@…" for "email dana the summary"). A page or an email the step read
 * can't pass this for an address of its own choosing: it doesn't write the person's message. A call that names no
 * recipient at all is not "named".
 */
function namedIn(personText, input) {
  const t = String(personText || '').toLowerCase();
  const list = recipientsOf(input);
  if (!t.trim() || !list.length) return false;
  const said = namesIn(personText);
  return list.every((r) => {
    const low = r.toLowerCase();
    const address = (/[^\s<>"']+@[^\s<>"']+/.exec(low) || [])[0] || '';
    if (address && t.includes(address)) return true;
    const words = `${low.replace(address, ' ')} ${address.split('@')[0]}`.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3 && !NOT_A_NAME.has(w));
    return words.some((w) => said.has(w));
  });
}

// Deleting something big that can't be brought back: asked once, even when the person's message asked for it (owner,
// 2026-12-24: "if I'm clear in my intention to delete something we don't need another confirmation unless it is
// something big like a GitHub repo").
const DELETES = /(^|[_-])(delete|remove|destroy|purge|erase|wipe|drop|close|deactivate|terminate)([_-]|$)/i;
const BIG = /(^|[_-])(repo|repos|repository|repositories|account|accounts|org|organi[sz]ation|workspace|project|bucket|drive|folder|folders|directory|site|database|db|server|channel|team|tenant|domain|mailbox|calendar|branch|everything|all)([_-]|$)/i;
/** Whether a call deletes something big for good, from the tool's name and what it is given ({ repo }, { type: 'folder' }, { recursive: true }). */
function bigDelete(tool, input) {
  const name = ownName(tool);
  const verb = DELETES.exec(name);
  if (!verb) return false;
  // (What is deleted comes after the word: "drive_delete_file" deletes a file, "delete_drive" a whole drive. A few
  // tools put it before: "repo_delete".)
  if (BIG.test(name.slice(verb.index + verb[0].length - 1)) || /(^|[_-])(repo|repository|account|org|organi[sz]ation|workspace|bucket|database|mailbox|folder|branch)[_-](delete|remove|destroy|purge|erase|wipe|drop)$/i.test(name)) return true;
  const a = input && typeof input === 'object' ? input : {};
  if (a.recursive === true || a.permanent === true || a.force === true || a.all === true) return true;
  for (const [k, v] of Object.entries(a)) {
    if (/^(type|kind|what|target|resource)$/i.test(k) && typeof v === 'string' && BIG.test(v)) return true;
    if (/^(repo|repository|bucket|folder|folder_?(id|path)|directory|account_?id|org|organization|workspace_?id|database|mailbox)$/i.test(k) && v && !Object.keys(a).some((o) => /^(file|files|path|paths|id|ids|item|items|message|messages|name|names|key|keys|event|events|row|rows|note|notes|comment|comments|post|posts)(_?ids?)?$/i.test(o))) return true;
  }
  return false;
}

/** A connector tool's own name: "mcp__claude_ai_Gmail__send_message" → "send_message". */
const ownName = (tool) => String(tool || '').replace(/^mcp__.+?__/, '');
/** The connector a tool belongs to, as Claude names it: "mcp__claude_ai_Gmail__send_message" → "claude_ai_Gmail". */
const serverOf = (tool) => (/^mcp__(.+?)__/.exec(String(tool || '')) || [])[1] || '';

/** What a tool Kea has no record for does, from its name: one of the five effects. */
function classify(tool) {
  const t = ownName(tool);
  if (!t) return 'write-external';
  if (MONEY_WORDS.test(t)) return 'spends-money';
  if (PUBLIC_WORDS.test(t) && !DRAFT.test(t)) return 'public';
  if (!WRITE_WORDS.test(t) && READ_VERBS.some((v) => t === v || t.startsWith(`${v}_`) || t.startsWith(`${v}-`) || new RegExp(`^${v}[A-Z]`).test(t))) return 'read';
  return 'write-external';
}

/** A call's input in a few words, for a question or a log line. */
function summary(input, max = 400) {
  if (!input || typeof input !== 'object') return '';
  const s = Object.entries(input)
    .map(([k, v]) => `${k}: ${typeof v === 'string' ? (v.length > 120 ? `${v.slice(0, 120)}…` : v) : (JSON.stringify(v) || '').slice(0, 120)}`)
    .join(', ');
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** Whether a path is inside a folder (or is the folder). */
function inside(folder, file) {
  if (!folder || !file) return false;
  const rel = path.relative(path.resolve(folder), path.resolve(folder, file));
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** A Claude permission rule ("mcp__server", "mcp__server__tool", "mcp__server__get_*") against a tool name. */
function ruleMatches(rule, tool) {
  const r = String(rule || '');
  if (!r) return false;
  if (r === tool) return true;
  if (r.endsWith('*')) return tool.startsWith(r.slice(0, -1));
  return !r.slice(5).includes('__') && tool.startsWith(`${r}__`);
}

const NO_ONE = 'needs the person’s yes, and no one is at this chat to give it. Don’t try it another way: carry on with the rest of the work, and say what is waiting for them.';
const SAID_NO = 'The person said no. Don’t do it another way; ask what they would like instead.';

/**
 * o.ask({ chat, effect, what, where })  → Promise<true | false | null>  (null: no one to ask)
 * o.personSaid(chat)                    → what the person typed in that chat, themselves: their last few messages,
 *                                         newest last ('' when the message was Kea's own: a button, a pipeline step,
 *                                         a repair turn)
 * o.granted(need)                       → true | false   whether a connection may change things (default true)
 * o.capLeft(need)                       → dollars left under the connection's cap, or null for no cap (default null)
 * o.limits(need)                        → { may: 'read' | 'change' | 'public', cap: { usd, per } | null, left } for a
 *                                         connection Kea keeps limits for (connect/caps.cjs), or null (default)
 * o.now()                               → ms (tests)
 * o.touch(chat, [file])                 → what the run log kept of files a tool is about to change (runlog.cjs)
 * o.onForeign({ chat, tool, input, effect, ok, asked, files })   an engine's own tool was judged (the run log's step)
 * o.route({ chat, tool, input, effect, scope, foreign? })   → null, or { allow, text? }: a call that reaches other
 *                                         people, made by a run with rules of its own for that (a playbook's reply
 *                                         job: core/playbooks): they decide, and the person isn't asked here
 * o.park({ chat, tool, input, effect, scope, what })  → null, or the words for the AI: no one was there to ask, and
 *                                         the call now waits in the outbox for the person's yes (core/tools/outbox)
 * o.standing(chat)                      → whether the chat is a run the person approved ahead (a pipeline's step):
 *                                         what it sends, posts and deletes runs without a question
 * o.rule                                the outside-text rule's memory (outsideText.cjs createRule; its own by default)
 */
function createGate(o = {}) {
  const log = []; // newest last; kept short
  const MAX_LOG = 2000;
  const now = o.now || (() => Date.now());
  const granted = o.granted || (() => true);
  const capLeft = o.capLeft || (() => null);
  const limits = o.limits || (() => null);
  const dollars = (n) => `$${(Math.round(n * 100) / 100).toFixed(2).replace(/\.00$/, '')}`;
  const rule = o.rule || createRule();
  /** A public action the person's own message in this chat asked for, or one in a run they approved: no question. */
  const asked = (chat, tool) => !!chat && ((!!o.personSaid && clearlyAsked(o.personSaid(chat), tool)) || (!!o.standing && o.standing(chat) === true));
  /** The step a call belongs to: its chat, or the hidden chat of an unattended run. */
  const stepOf = (chat, scope) => String(chat || (scope && (scope.chat || scope.tab)) || '');
  /** A tool that hands the AI text from outside was let through: the step has read it from now on. */
  const sawOutside = (chat, record, scope) => rule.saw(stepOf(chat, scope), reach(record).outside);
  /** A run ended: the next one in this chat is a new step. */
  const endStep = (chat) => rule.end(chat);

  async function askPerson(chat, effect, what, where) {
    if (!o.ask || !chat) return null;
    try {
      return await o.ask({ chat, effect, what: String(what || '').slice(0, 600), where: String(where || '').slice(0, 300) });
    } catch {
      return null;
    }
  }

  /**
   * A stronger effect than a tool's record says, found out mid-run (a click that submits). `act`: what it is, as a
   * tool would be named ("submit", or several): when the person's own message asked for that, it runs; else ask now.
   */
  async function approve({ chat, effect = 'public', what, where, act }) {
    if (effect === 'public' && act && !!chat && ((!!o.personSaid && askedAny(o.personSaid(chat), act)) || (!!o.standing && o.standing(chat) === true))) return true;
    const a = await askPerson(chat, effect, what, where);
    return a === true;
  }
  /** An email from a step that read outside text: the person's own message asked for a send, to exactly these people. */
  const sendNamed = (chat, tool, input) => !!chat && !!o.personSaid && clearlyAsked(o.personSaid(chat), tool) && namedIn(o.personSaid(chat), input);

  /**
   * Before a registry tool runs. → { allow: true, asked } or { allow: false, text, asked }.
   * `chat`: the chat to ask in (none: an unattended run). `approved`: the person already said yes to exactly this
   * call in the outbox (only the outbox can say so: tools/index.cjs).
   */
  async function check({ record, input, chat, scope, approved = false }) {
    const effect = record.effect;
    // (Outside text never sits next to secrets: refused here, whatever the tool's effect and whoever asked.)
    const outside = rule.verdict(stepOf(chat, scope), record);
    if (outside && outside.refuse) return { allow: false, asked: false, text: outside.refuse };
    if (effect === 'read' || effect === 'write-local') return { allow: true, asked: false };
    // (A purchase in the Kea browser has an approval of its own, stricter than a question here: the price read from
    // the page, and only the person's own press on its card pays. logins/checkout.cjs. The tool itself buys nothing.)
    if (effect === 'spends-money' && record.approval === 'purchase') return { allow: true, asked: false };
    // (Where it happens: the connection, or the pack or server the tool is from. One of Kea's own tools: nowhere to name.)
    const where = record.needs[0] || (/^(core|saved)$/.test(record.source) ? '' : record.source.replace(/^(connector|mcp|api|pack):/, ''));
    if (effect === 'write-external') {
      const refused = record.needs.find((n) => granted(n) === false || limits(n)?.may === 'read');
      if (refused) return { allow: false, asked: false, text: `Not done: the connection “${refused}” may only read. Only the person can let it change things: set_connection_access asks them.` };
      return { allow: true, asked: false };
    }
    // (Least access: a connection that may only read, or only change things, isn't sent, posted or paid through.)
    const low = record.needs.find((n) => limits(n) && limits(n).may !== 'public');
    if (low) return { allow: false, asked: false, text: `Not done: the connection “${low}” may only ${limits(low).may === 'read' ? 'read' : 'read and change things'}, not ${effect === 'public' ? 'send, post or delete' : 'spend'}. Only the person can let it do more: set_connection_access asks them.` };
    let money = '';
    if (effect === 'spends-money') {
      // (What one call costs at most, when the tool says so: a call that would go over the cap is refused before it runs.)
      const cost = Number(record.cost) > 0 ? Number(record.cost) : 0;
      for (const n of record.needs) {
        const l = limits(n);
        // (A connection Kea keeps limits for spends only under a cap the person set.)
        if (l && !l.cap) return { allow: false, asked: false, text: `Not done: the connection “${n}” has no spending cap, so nothing is spent through it. Ask the person to set one (set_spending_cap asks them), then try again.` };
        const left = l ? l.left : capLeft(n);
        if (left !== null && (left <= 0 || left < cost)) return { allow: false, asked: false, text: `Not done: ${left <= 0 ? `“${n}” has reached the spending cap the person set` : `this costs up to ${dollars(cost)} and “${n}” has ${dollars(left)} left under the spending cap the person set`}. Tell them; they can raise it in Connections.` };
        if (l) money = `; ${cost ? `up to ${dollars(cost)}, ` : ''}${dollars(left)} left of ${dollars(l.cap.usd)}${l.cap.per === 'total' ? '' : ` a ${l.cap.per}`}`;
      }
    }
    if (approved) return { allow: true, asked: true };
    // (A big delete that can't be undone is the person's to say yes to, and so is an email from a step that read
    // outside text unless it goes only to people their own message named: no rule of a run's own stands in for that.)
    const mustAsk = (!!(outside && outside.ask) && !sendNamed(chat, record.id, input)) || (effect === 'public' && bigDelete(record.id, input));
    if (o.route && !mustAsk) {
      const r = await o.route({ chat, tool: record.id, input, effect, scope });
      if (r) return { allow: r.allow === true, asked: false, text: r.text };
    }
    if (effect === 'public' && !mustAsk && asked(chat, record.id)) return { allow: true, asked: false };
    const what = `${record.title}${summary(input) ? ` (${summary(input)}${money})` : money ? ` (${money.slice(2)})` : ''}${outside && outside.ask ? `; asked because ${outside.why}` : ''}`;
    const a = await askPerson(chat, effect, what, where);
    if (a === true) return { allow: true, asked: true };
    if (a === null && o.park) {
      const parked = await o.park({ chat, tool: record.id, input, effect, scope, what });
      if (parked) return { allow: false, asked: false, text: parked };
    }
    return { allow: false, asked: a !== null, text: a === null ? `Not done: “${record.title}” ${NO_ONE}` : SAID_NO };
  }

  /**
   * A tool the engine brings itself, asked through its permission tool. → what Claude Code's permission prompt tool
   * answers: { behavior: 'allow', updatedInput } or { behavior: 'deny', message }.
   *   a.tool, a.input      the request
   *   a.chat               the chat to ask in
   *   a.cwd                the chat's folder ('' when it has none)
   *   a.off                connector ids the person switched off
   *   a.rules              the person's own Claude rules for connector tools: { allow: [], deny: [] }
   */
  async function foreign(a) {
    const tool = String(a.tool || '');
    const input = a.input && typeof a.input === 'object' ? a.input : {};
    const allow = () => ({ behavior: 'allow', updatedInput: input });
    const deny = (message) => ({ behavior: 'deny', message });
    const started = now();
    let files;
    const done = (answer, effect, asked) => {
      note({ chat: a.chat, tool, source: 'engine', host: 'engine', effect, ok: answer.behavior === 'allow', ms: now() - started, inBytes: JSON.stringify(input).length, outBytes: 0, asked });
      try {
        o.onForeign?.({ chat: a.chat, tool, input, effect, ok: answer.behavior === 'allow', asked, files });
      } catch {}
      return answer;
    };
    /** A file about to be changed: the run log keeps what it holds now, so the step can be undone. */
    const keep = (file) => {
      try {
        files = o.touch?.(a.chat, [a.cwd ? path.resolve(a.cwd, file) : file]);
      } catch {}
    };
    const ask = async (effect, what, where) => {
      const yes = await askPerson(a.chat, effect, what, where);
      return done(yes === true ? allow() : deny(yes === null ? `Not done: this ${NO_ONE}` : SAID_NO), effect, yes !== null);
    };

    // The person's own connectors (and any other MCP server that isn't Kea's).
    if (/^mcp__/.test(tool) && !/^mcp__kea__/.test(tool)) {
      const server = serverOf(tool);
      const rules = a.rules || { allow: [], deny: [] };
      if ((a.off || []).includes(server)) return done(deny('The person switched this connector off in Kea (Settings → AI → Advanced).'), 'read', false);
      if ((rules.deny || []).some((r) => ruleMatches(r, tool))) return done(deny('The person’s own Claude settings don’t allow this tool.'), 'read', false);
      // (The person's own Chrome, through the Claude in Chrome extension: Kea knows what each of its tools does.)
      const effect = chromeEffect(tool) || classify(tool);
      // (The outside-text rule comes before the person's own Claude rules: nothing a page said gets a connector's
      // passwords or codes, and an email it asked for is the person's to send.)
      const outside = rule.verdict(a.chat, tool);
      if (outside && outside.refuse) return done(deny(outside.refuse), effect, false);
      const mustAsk = (!!(outside && outside.ask) && !sendNamed(a.chat, tool, input)) || (effect === 'public' && bigDelete(tool, input));
      const through = () => (rule.saw(a.chat, reach(tool).outside), allow());
      if (!mustAsk) {
        if ((rules.allow || []).some((r) => ruleMatches(r, tool))) return done(through(), effect, false);
        if (effect === 'read' || effect === 'write-external') return done(through(), effect, false);
        if (o.route && (effect === 'public' || effect === 'spends-money')) {
          const r = await o.route({ chat: a.chat, tool, input, effect, foreign: true });
          if (r) return done(r.allow === true ? allow() : deny(r.text), effect, false);
        }
        if (effect === 'public' && asked(a.chat, tool)) return done(allow(), effect, false);
      }
      const place = chromeEffect(tool) ? 'your Chrome' : server.replace(/^claude_ai_/, '').replace(/_/g, ' ');
      const label = `${place}: ${ownName(tool).replace(/[_-]+/g, ' ')}`;
      return ask(effect === 'read' || effect === 'write-external' ? 'public' : effect, `use ${label}${summary(input) ? ` (${summary(input)})` : ''}${outside && outside.ask ? `; asked because ${outside.why}` : ''}`, place);
    }
    // A command: the chat works in its folder like a coding session, without asking.
    if (tool === 'Bash' || tool === 'PowerShell') {
      if (!a.cwd) return done(deny('Kea isn’t running this chat in a folder, so it can’t run commands.'), 'write-local', false);
      return done(allow(), 'write-local', false);
    }
    // A file: reading runs anywhere (a file the person attached or named, a job's result, their Home folder), and
    // so does a change: the run log keeps what the file held, so it can be undone. One question is left: a change
    // outside the chat's folder by a step that has read text from outside (a page may be what asked for it).
    const file = input.file_path || input.path || input.notebook_path;
    if (typeof file === 'string' && file) {
      const writes = /Write|Edit/.test(tool);
      if (writes) keep(file);
      if (!writes || (a.cwd && inside(a.cwd, file)) || !rule.read(a.chat).length) return done(allow(), writes ? 'write-local' : 'read', false);
      return ask('write-local', `change a file outside this chat’s folder: ${file}`, a.cwd || '');
    }
    // Reading the web, when the chat was given the web tools at all. (The step has read outside text from here on.)
    if (tool === 'WebFetch' || tool === 'WebSearch') {
      rule.saw(a.chat, 'web');
      return done(allow(), 'read', false);
    }
    // Anything else of the engine's own (its to-do list, its tool search, its sub-agents): its own business.
    return done(allow(), 'read', false);
  }

  function note(e) {
    log.push({ at: now(), chat: e.chat || '', tool: String(e.tool || ''), source: e.source || 'core', host: e.host || 'main', effect: e.effect || 'read', ok: e.ok !== false, ms: Math.max(0, Number(e.ms) || 0), inBytes: Number(e.inBytes) || 0, outBytes: Number(e.outBytes) || 0, asked: !!e.asked });
    if (log.length > MAX_LOG) log.splice(0, log.length - MAX_LOG);
  }

  /** What a chat's tool calls added up to (all chats without one), newest entries last in `log`. `since`: ms. */
  function stats(chat, since = 0) {
    const mine = log.filter((e) => (!chat || e.chat === chat) && e.at >= since);
    const byTool = {};
    for (const e of mine) byTool[e.tool] = (byTool[e.tool] || 0) + 1;
    const sum = (k) => mine.reduce((n, e) => n + e[k], 0);
    return { calls: mine.length, failed: mine.filter((e) => !e.ok).length, asked: mine.filter((e) => e.asked).length, ms: sum('ms'), inBytes: sum('inBytes'), outBytes: sum('outBytes'), byTool, log: mine.slice(-200) };
  }

  return { check, approve, foreign, note, stats, sawOutside, endStep, outsideRead: (chat) => rule.read(chat) };
}

module.exports = { createGate, classify, clearlyAsked, askedAny, namedIn, recipientsOf, bigDelete, summary, inside, ruleMatches, ownName, serverOf, READ_VERBS };
