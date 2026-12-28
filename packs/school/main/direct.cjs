// Study work as plain calls (Kea 0.113): practice sets and question banks (task practice) and worked steps (task
// steps) written by one conversation with the model, on Kea's own AI (through the Kea account's AI relay) or the
// person's own API key, instead of a Claude Code agent run. By the AI chosen in Settings → AI (claudeRoute.cjs
// provider()): kea (none of their own yet) or api use this; plan (their own Claude plan) keeps the agent run.
// own (Kea 0.186: another AI of theirs, with no Claude at all) uses this too, through ownRoute.cjs: the same
// conversation, checks and files, with JSON answers read leniently and asked for once more when unreadable.
//
// Why: an agent run re-reads its whole context on every tool call (Read the brief, Write part 1, Edit part 2, run the
// check, Edit a fix...), so one set cost several times what writing it does. Here Kea has already gathered the brief
// (study.cjs prepare, stepsBrief); the model gets it once, in a cached prefix, and answers with the JSON. Kea saves
// it, runs its own check (practice-check) and sends back only the problems, once. Pictures still come from Wikimedia
// Commons through Kea's engine: the model asks with two small tools Kea runs here (image_search, image_get).
// The instructions are the same skill files the agent run follows (scholar/skills/<name>/SKILL.md) with a note on
// how this run differs, so the questions are held to exactly the same rules.
const fs = require('fs');
const path = require('path');
const settings = require('../../../electron/core/packs/api.cjs').settings;
const crypto = require('crypto');
/** A picture's file name: the class and a hash of its Commons file (study.cjs pictureName, kept in step). */
const pictureName = (code, commonsFile) =>
  `${String(code || '').toLowerCase().replace(/[^a-z0-9]/g, '') || 'pic'}-${crypto.createHash('sha1').update(String(commonsFile || '').replace(/^File:/i, '').trim().replace(/ /g, '_').toLowerCase()).digest('hex').slice(0, 10)}`;

const MODEL = 'claude-sonnet-5-5';
// (Each answer at most this long: the relay's own cap. A set is written in parts that fit.)
const MAX_TOKENS = 32000;
const PART = { practice: 25, steps: 15 };
const MAX_TOOL_TURNS = 10;

const deps = {
  keaClient: (kind, tags) => require('../../../electron/core/packs/api.cjs').claudeRoute.keaClient(kind, tags),
  explainKea: (err) => require('../../../electron/core/packs/api.cjs').claudeRoute.explainKea(err),
  ownKey: () => require('../../../electron/core/packs/api.cjs').claudeRoute.claudeKey(),
  ownClient: () => require('../../../electron/core/packs/api.cjs').ownRoute.client(),
  skillsDir: () => {
    const { app } = require('electron');
    return app?.isPackaged ? path.join(process.resourcesPath, 'packs', 'school', 'resources', 'scholar', 'skills') : path.join(__dirname, '..', 'resources', 'scholar', 'skills');
  },
};

/**
 * How study work runs now: 'kea' (Kea's own AI), 'key' (their own API key), 'own' (another AI of theirs, Kea 0.186:
 * ownRoute.cjs), or null (their Claude plan: an agent run).
 */
function way() {
  const p = require('../../../electron/core/packs/api.cjs').claudeRoute.provider();
  return p === 'plan' ? null : p === 'api' ? 'key' : p === 'own' ? 'own' : 'kea';
}

/** The client for this way: { client, kea } or { error }. */
async function clientFor(kind, tags = null) {
  const w = way();
  // (Another AI of their own: the same conversation through ownAi.cjs. Never Kea's AI or a Claude key.)
  if (w === 'own') return deps.ownClient();
  if (w === 'kea') {
    // (Research labels: one conversation per run.)
    const k = await deps.keaClient(kind, { conv: `${kind}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, ...(tags || {}) });
    return k.error ? { error: k.error, code: k.code || null } : { client: k.client, kea: true };
  }
  const key = await Promise.resolve(deps.ownKey()).catch(() => '');
  if (!key) return { error: 'Add your API key in Settings → AI, or set Run AI features on back to Kea.', code: 'nokey' };
  const Anthropic = require('@anthropic-ai/sdk');
  return { client: new Anthropic({ apiKey: key, maxRetries: 2 }), kea: false };
}

const NOTE = `

## How this run works (this overrides the steps above wherever they differ)

Kea is calling you directly. There is no file system, no Bash, no Read, Write or Edit, and no mcp__kea__kea_progress: ignore every instruction above to read a file, call a progress tool, write or edit a file, or run a check. Kea has put the whole brief in the first message. Reply with the JSON itself: nothing before or after it, no code fence, no comment. Kea saves what you write, runs its own checks, and sends back any problems for you to fix. When Kea asks for the set in parts, each reply is one complete JSON document holding only that part's items.`;
const PICTURES = `

Pictures: image_search(words) is Kea's \`study-image search\` and image_get(file) its \`study-image get\` (Kea fills in the class and the file name). Do every picture search you need first, several at once in one turn, then image_get the ones you choose, then write the JSON with each picture's image, image_credit and image_file exactly as image_get returned them.`;

/** A skill's instructions, without its header, plus how this run differs. */
function skillText(name, extra = '') {
  const raw = fs.readFileSync(path.join(deps.skillsDir(), name, 'SKILL.md'), 'utf8');
  return raw.replace(/^---[\s\S]*?\n---\s*\n/, '').trim() + NOTE + extra;
}

/** The first JSON value in a reply (an object or an array), or null. */
function jsonOf(text) {
  const s = String(text || '').replace(/^\s*```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const at = s.search(/[[{]/);
  if (at < 0) return null;
  const open = s[at];
  const close = open === '{' ? '}' : ']';
  // (The last matching close: the reply is one document, with nothing after it but whitespace.)
  const end = s.lastIndexOf(close);
  if (end <= at) return null;
  try {
    return JSON.parse(s.slice(at, end + 1));
  } catch {
    return null;
  }
}

const addUsage = (a, u) => {
  if (!u) return a;
  a.input += u.input_tokens || 0;
  a.output += u.output_tokens || 0;
  a.cacheRead += u.cache_read_input_tokens || 0;
  a.cacheWrite += u.cache_creation_input_tokens || 0;
  return a;
};

/**
 * One reply, with Kea's local tools run in between (at most MAX_TOOL_TURNS). `messages` grows in place, so the next
 * part continues the same conversation (its prefix is cached). Resolves { text, stop } or throws.
 */
/**
 * Keeps one turn's pictures within the relay's request size (2 MB at KeaC, base64 included, with the conversation):
 * pictures past PICTURE_BUDGET characters are left out with a note, so a turn that opened several picture pages still goes.
 */
const PICTURE_BUDGET = 1_100_000;
function capPictures(results, budget = PICTURE_BUDGET) {
  let used = 0;
  for (const r of results)
    if (Array.isArray(r.content))
      r.content = r.content.map((b) => {
        if (b.type !== 'image') return b;
        const size = String(b.source?.data || '').length;
        if (used + size <= budget) {
          used += size;
          return b;
        }
        return { type: 'text', text: '(A picture was left out here to keep this turn small enough: open the page again on its own to see it.)' };
      });
  return results;
}

/** Take the pictures out of a conversation (each becomes a line saying so). Whether there were any. */
function dropPictures(messages) {
  let any = false;
  const swap = (blocks) =>
    blocks.map((b) => {
      if (b?.type === 'image') return (any = true), { type: 'text', text: '(A picture was here, but this AI can’t look at pictures: go by its description and credit.)' };
      if (b?.type === 'tool_result' && Array.isArray(b.content)) return { ...b, content: swap(b.content) };
      return b;
    });
  for (const m of messages) if (Array.isArray(m.content)) m.content = swap(m.content);
  return any;
}

async function reply(c, conv, { tools = [], run = null, effort = 'medium', ctl = {}, turns = MAX_TOOL_TURNS, resultMax = 12000 } = {}) {
  for (let turn = 0; ; turn++) {
    if (ctl.stopped) throw Object.assign(new Error('Stopped.'), { stopped: true });
    const params = {
      model: conv.model || MODEL,
      max_tokens: MAX_TOKENS,
      system: conv.system,
      messages: conv.messages,
      thinking: { type: 'adaptive' },
      output_config: { effort },
      // (The growing conversation is cached after the fixed instructions, which carry their own breakpoint.)
      cache_control: { type: 'ephemeral' },
      // (The same tools on every turn, so the cache holds; past the cap the model may no longer call them.)
      ...(tools.length ? { tools, ...(turn >= turns ? { tool_choice: { type: 'none' } } : {}) } : {}),
    };
    const send = () => {
      const stream = c.client.messages.stream(params);
      ctl.abort = () => stream.abort();
      return stream.finalMessage();
    };
    const halted = (err) => (ctl.stopped || err?.stopped ? Object.assign(new Error('Stopped.'), { stopped: true }) : err);
    const msg = await send().catch((err) => {
      // (Another AI of the person's own that can't take pictures, a text-only local model say: once more without
      // them, each replaced by a line saying so, instead of losing the whole set.)
      if (c.own && !ctl.stopped && !err?.stopped && dropPictures(conv.messages))
        return send().catch((e) => {
          throw halted(e);
        });
      throw halted(err);
    });
    addUsage(conv.usage, msg.usage);
    conv.messages.push({ role: 'assistant', content: msg.content });
    const uses = msg.content.filter((b) => b.type === 'tool_use');
    if (msg.stop_reason === 'tool_use' && uses.length && run) {
      // (Past the cap Claude is told it may no longer call tools, tool_choice none. Another AI has no such switch
      // through ownAi.cjs: the calls are answered with "no more" instead, and a model that still won't write stops.)
      if (c.own && turn >= turns) {
        if (turn >= turns + 2) throw new Error('The AI kept asking for tools instead of writing its answer.');
        conv.messages.push({ role: 'user', content: uses.map((u) => ({ type: 'tool_result', tool_use_id: u.id, is_error: true, content: 'No more tool calls in this reply. Write your answer now with what you have.' })) });
        continue;
      }
      // (A picture shown to the model is looked at once: in later requests it's a short note, so the conversation
      // never carries pictures along and stays within the relay's size and the day's allowance.)
      for (const m of conv.messages)
        if (m.role === 'user' && Array.isArray(m.content))
          for (const r of m.content)
            if (r.type === 'tool_result' && Array.isArray(r.content)) r.content = r.content.map((b) => (b.type === 'image' ? { type: 'text', text: '(The picture was shown here.)' } : b));
      const results = [];
      for (const u of uses) {
        let out;
        try {
          out = await run(u.name, u.input || {});
        } catch (err) {
          out = { error: String(err?.message || err).slice(0, 300) };
        }
        // (A result is never cut mid-way: one too long says so instead of arriving as broken JSON.)
        // (A tool may hand back content blocks to show, like a picture to look at: { __content: [...] }.)
        if (out && Array.isArray(out.__content)) {
          results.push({ type: 'tool_result', tool_use_id: u.id, content: out.__content });
          continue;
        }
        const json = JSON.stringify(out ?? null);
        results.push({ type: 'tool_result', tool_use_id: u.id, content: json.length <= resultMax ? json : JSON.stringify({ error: `The answer was too long (${json.length} characters). Ask for less, or read it in parts.` }) });
      }
      capPictures(results);
      conv.messages.push({ role: 'user', content: results });
      continue;
    }
    if (msg.stop_reason === 'refusal') throw Object.assign(new Error('The AI declined to write this.'), { refusal: true });
    const text = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    return { text, stop: msg.stop_reason };
  }
}

/**
 * One reply that should be a JSON document: { text, stop, json }. On Claude it is read as before. On another AI of
 * the person's own (c.own), which more often adds a sentence, a fence or a stray comma, it is read leniently
 * (ownRoute.cjs readJson) and, when it still can't be read, asked for once more with what was wrong.
 */
async function replyJson(c, conv, opts = {}) {
  const r = await reply(c, conv, opts);
  let json = jsonOf(r.text);
  if (json !== null || !c?.own) return { ...r, json };
  const read = require('../../../electron/core/packs/api.cjs').ownRoute.readJson;
  const first = read(r.text);
  if (first.value !== undefined) return { ...r, json: first.value };
  if (!String(r.text || '').trim() && r.stop !== 'max_tokens') return { ...r, json: null };
  conv.messages.push({ role: 'user', content: `${r.stop === 'max_tokens' ? 'That reply was cut off before the JSON ended. Write it again, shorter where you can.' : first.error} Reply again with only the one JSON document, complete and valid: nothing before or after it, no code fence, no comments.` });
  const again = await reply(c, conv, opts);
  json = jsonOf(again.text);
  if (json === null) json = read(again.text).value ?? null;
  return { ...again, json };
}

/** A new conversation: the instructions (cached) and the brief. */
function conversation(system, brief) {
  return { system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }], messages: [{ role: 'user', content: brief }], usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
}

/** What went wrong, for the run's summary: the relay's own words, or the API's on the person's own key. */
function words(c, err) {
  if (err?.stopped) return 'Stopped.';
  if (err?.refusal) return err.message;
  // (One of the person's own connections, Kea 0.155: ownAi.cjs already words its errors plainly, key scrubbed.)
  if (c?.own) return `${c.own.label}: ${String(err?.message || err).slice(0, 300)}`;
  if (c?.kea) return deps.explainKea(err).error || 'Kea’s included AI couldn’t finish this.';
  return `The API answered ${err?.status ?? 'with an error'}: ${String(err?.message || err).slice(0, 300)}`;
}

// ---------- Practice sets and question banks ----------
const IMAGE_TOOLS = [
  { name: 'image_search', description: 'Search Wikimedia Commons for freely licensed pictures. Returns candidates with what each shows and its credit; `labeled: true` means its title or description says it has labels or captions (only for "what is labeled B?" questions, never for "what is this?").', input_schema: { type: 'object', properties: { words: { type: 'string', description: 'Specific search words, e.g. "Volvox colony micrograph".' } }, required: ['words'] } },
  { name: 'image_get', description: 'Save one picture found by image_search for this set. Kea names the file itself. Returns the image path, image_credit and image_file to put on the question or card, and the picture itself: look at it. If any text in it (a label, caption, title or legend) names or gives away what the question asks for, do not use it for that question: ask about a labeled part instead, or search for another picture.', input_schema: { type: 'object', properties: { file: { type: 'string', description: 'The Commons file title, "File:...".' } }, required: ['file'] } },
];

/** The numbers of the questions a practice-check problem names ("question 4 (mc): ..."), 1-based. */
const flagged = (problems) => new Set(problems.map((p) => /^(?:question|card) (\d+)\b/.exec(p)?.[1]).filter(Boolean).map(Number));

/**
 * Write one practice set from its brief: { ok, summary, usage }. `engine(args)` runs Kea's engine (JSON out), `step`
 * reports progress. The set goes to `data/study/out/<id>.json`, where study.ingest picks it up.
 */
async function practice(id, { ws, engine, step = () => {}, ctl = {} }) {
  const req = JSON.parse(fs.readFileSync(path.join(ws, 'data', 'study', 'requests', `${id}.json`), 'utf8'));
  const brief = fs.readFileSync(path.join(ws, 'data', 'study', 'requests', `${id}.md`), 'utf8');
  const out = path.join(ws, 'data', 'study', 'out', `${id}.json`);
  const cards = req.kind === 'cards';
  const key = cards ? 'cards' : 'questions';
  const total = Math.max(1, Number(req.count) || 25);
  const c = await clientFor('questions', { feature: 'practice:set' });
  if (c.error) return { ok: false, summary: c.error };
  const conv = conversation(skillText('kea-practice', PICTURES), brief);
  const code = String(req.course?.code || '');
  const run = async (name, input) => {
    if (name === 'image_search') return (await engine(['study-image', 'search', String(input.words || '').slice(0, 200)])) ?? { error: 'No results (or Commons is busy).' };
    if (name === 'image_get') {
      // (Named by the Commons file, not the name the model picks: its names collided across sets, and a later picture
      // took an earlier question's file. The same file always gets the same name; different files never share one.)
      const title = String(input.file || '').trim();
      const got = await engine(['study-image', 'get', title, '--course', code, '--name', pictureName(code, title)]);
      if (!got) return { error: 'That picture couldn’t be saved.' };
      if (got && typeof got === 'object' && /^File:/i.test(title)) got.image_file = `File:${title.replace(/^File:/i, '')}`;
      // The picture itself, so a label that gives the answer away is seen before the question is written (owner,
      // 2026-12-01: no "what is this?" with the name printed on the picture).
      try {
        const file = path.resolve(ws, String(got.image || ''));
        if (file.startsWith(path.join(ws, 'data') + path.sep)) {
          // (Made small for looking at: about 768 px wide, a JPEG of 100 KB or so.)
          const { nativeImage } = require('electron');
          let img = nativeImage.createFromPath(file);
          if (!img.isEmpty()) {
            if (img.getSize().width > 768) img = img.resize({ width: 768, quality: 'good' });
            const jpg = img.toJPEG(72);
            if (jpg.length < 600_000) return { __content: [{ type: 'text', text: JSON.stringify(got) }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpg.toString('base64') } }] };
          }
        }
      } catch {}
      return got;
    }
    return { error: `No tool ${name}.` };
  };
  const items = [];
  try {
    // In parts of about 25: each a new reply in the same conversation, so a long set never hits the answer's cap.
    for (let part = 0; items.length < total && part < Math.ceil(total / PART.practice) + 2; part++) {
      const want = Math.min(PART.practice, total - items.length);
      if (part > 0) conv.messages.push({ role: 'user', content: `Now write the next ${want} (${items.length + 1} to ${items.length + want} of ${total}), all different from the ones you already wrote, as {"${key}": [...]}.` });
      else if (total > PART.practice) conv.messages[0].content = `${brief}\n\n---\nWrite the set in parts: first items 1 to ${want} of ${total}, as {"${key}": [...]}. Kea asks for the next part after that.`;
      step(`Writing ${cards ? 'cards' : 'questions'} ${items.length + 1}–${items.length + want} of ${total}…`, 15 + Math.round((70 * items.length) / total));
      const r = await replyJson(c, conv, { tools: IMAGE_TOOLS, run, ctl });
      const got = r.json;
      const list = Array.isArray(got?.[key]) ? got[key] : Array.isArray(got) ? got : [];
      if (!list.length) break;
      items.push(...list);
    }
    if (!items.length) return { ok: false, summary: 'Nothing usable came back.', usage: conv.usage };
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const save = () => fs.writeFileSync(out, JSON.stringify({ [key]: items }, null, 1));
    // The answer key, solved again without it (before Kea's own check, so a question rewritten here is checked too).
    let keyCheck = null;
    if (!cards && settings.get('study.keyCheck', true) !== false) keyCheck = await blindCheck(c, conv, items, { course: code, ctl, step, run }).catch((err) => (err?.stopped ? Promise.reject(err) : null));
    save();
    // Kea's own check, and one round of fixes for what it finds (only those items are sent back).
    step('Checking the set…', 88);
    const check = (await engine(['practice-check', path.relative(ws, out).replace(/\\/g, '/'), '--count', String(total)]).catch(() => null)) || { ok: true, problems: [] };
    const problems = Array.isArray(check.problems) ? check.problems : [];
    if (problems.length) {
      const nums = [...flagged(problems)].filter((n) => n >= 1 && n <= items.length);
      step(`Fixing ${problems.length} problem${problems.length === 1 ? '' : 's'} Kea's check found…`, 92);
      conv.messages.push({ role: 'user', content: `Kea's check of the whole set (numbered 1 to ${items.length} in the order you wrote them) found:\n${problems.map((p) => `- ${p}`).join('\n')}\n\nReply with {"replace": {"<number>": <the fixed item>, ...}} for the numbered items${nums.length < problems.length ? ', plus {"add": [...]} with new items if a problem is about the set as a whole (its mix or share of a kind), and the numbers of items to drop in "drop": [...]' : ''}. Only what changes.` });
      const r = await replyJson(c, conv, { tools: IMAGE_TOOLS, run, ctl }).catch(() => null);
      const fix = r?.json;
      if (fix && typeof fix === 'object') {
        for (const [n, it] of Object.entries(fix.replace || {})) if (Number(n) >= 1 && Number(n) <= items.length && it && typeof it === 'object') items[Number(n) - 1] = it;
        const drop = new Set((Array.isArray(fix.drop) ? fix.drop : []).map(Number));
        const kept = items.filter((_, i) => !drop.has(i + 1));
        items.length = 0;
        items.push(...kept, ...(Array.isArray(fix.add) ? fix.add : []));
      }
      save();
      // Still wrong after the fix: the item is left out (quality first: a question that grades wrong teaches wrong).
      const again = (await engine(['practice-check', path.relative(ws, out).replace(/\\/g, '/'), '--count', String(total)]).catch(() => null)) || { problems: [] };
      const still = flagged(Array.isArray(again.problems) ? again.problems : []);
      if (still.size) {
        const kept = items.filter((_, i) => !still.has(i + 1));
        items.length = 0;
        items.push(...kept);
        save();
      }
    }
    const keyWords = keyCheck?.disputed ? ` The independent key check disagreed on ${keyCheck.disputed}: ${keyCheck.fixed} fixed, ${keyCheck.kept} confirmed${keyCheck.disputed - keyCheck.fixed - keyCheck.kept ? `, ${keyCheck.disputed - keyCheck.fixed - keyCheck.kept} marked doubtful` : ''}.` : keyCheck?.checked ? ' Answer key checked independently.' : '';
    return { ok: true, summary: `${items.length} ${cards ? 'cards' : 'questions'} written.${keyWords}`, usage: conv.usage, keyCheck };
  } catch (err) {
    // (What's written so far is kept: ingest saves it.)
    if (items.length) fs.mkdirSync(path.dirname(out), { recursive: true }), fs.writeFileSync(out, JSON.stringify({ [key]: items }, null, 1));
    return { ok: false, summary: words(c, err), usage: conv.usage, stopped: !!err?.stopped, overflow: !!(c?.kea && !items.length && deps.explainKea(err)?.overflow) };
  }
}

// ---------- The blind key check (Kea 0.117, from the AI audit: G2) ----------
// Kea's own check sees only a question's shape. Here a second conversation, which never sees the key, solves every
// question it can; where it is sure and disagrees with the key, the writer rechecks that question: fixes a wrong key,
// rewrites a question two answers fit, or keeps a right key with why. Agreed questions are marked keyChecked (what
// sharing with classmates requires); a disagreement the writer doesn't settle is marked answerDisputed (Teach then
// works it out carefully and says so).
const SOLVER_SYSTEM = `You check a practice set's answer key by solving each question yourself. You are not shown the key. For every question, work it out from standard course knowledge for the class named, then give your answer and whether you are sure. "sure" is true only when one answer is clearly right; false when the question is ambiguous, depends on a particular textbook's wording, or you can't work it out. Reply with only JSON: {"answers": [{"n": <question number>, "answer": <for "choose one": the choice number; for "choose all that apply": a list of choice numbers; for true/false: true or false; for a number: the number in the unit asked>, "sure": true}]}.`;
const SOLVABLE = new Set(['mc', 'multi', 'tf', 'num']);
const solvable = (it) => it && SOLVABLE.has(it.type) && !it.image && !it.images && (it.type !== 'mc' && it.type !== 'multi' ? true : Array.isArray(it.choices) && it.choices.length >= 2);

/** How a question is put to the solver (no key, no explanation), numbered as in the set. */
function askOf(it, n) {
  const lines = [`Question ${n} (${it.type === 'mc' ? 'choose one' : it.type === 'multi' ? 'choose all that apply' : it.type === 'tf' ? 'true or false' : `a number${it.unit ? `, in ${it.unit}` : ''}`}): ${String(it.q || '').slice(0, 2000)}`];
  if (Array.isArray(it.choices)) it.choices.forEach((ch, i) => lines.push(`  ${i + 1}) ${String(ch).slice(0, 400)}`));
  return lines.join('\n');
}

/** Whether the solver's answer matches the key. */
function agrees(it, a) {
  if (it.type === 'mc') return Number(a) - 1 === Number(it.answer);
  if (it.type === 'multi') return Array.isArray(a) && Array.isArray(it.answer) && [...new Set(a.map((x) => Number(x) - 1))].sort().join() === [...new Set(it.answer.map(Number))].sort().join();
  if (it.type === 'tf') return typeof a === 'boolean' && a === it.answer;
  if (it.type === 'num') {
    const x = Number(a), k = Number(it.answer);
    if (!Number.isFinite(x) || !Number.isFinite(k)) return false;
    return Math.abs(x - k) <= Math.max(Number(it.tolerance) || 0, Math.abs(k) * 0.02, 1e-9);
  }
  return true;
}
const shown = (it, a) => (it.type === 'mc' ? `“${it.choices?.[Number(a) - 1] ?? a}”` : it.type === 'multi' ? (Array.isArray(a) ? a.map((x) => `“${it.choices?.[Number(x) - 1] ?? x}”`).join(', ') : String(a)) : `${a}${it.type === 'num' && it.unit ? ` ${it.unit}` : ''}`);
const keyShown = (it) => (it.type === 'mc' ? `“${it.choices?.[it.answer]}”` : it.type === 'multi' ? (it.answer || []).map((x) => `“${it.choices?.[x]}”`).join(', ') : `${it.answer}${it.type === 'num' && it.unit ? ` ${it.unit}` : ''}`);

/**
 * Check `items` (changed in place) against an independent solver, and have the writer (`conv`) recheck what it
 * disputes. { checked, disputed, fixed, kept }.
 */
async function blindCheck(c, conv, items, { course = '', ctl = {}, step = () => {}, run = null } = {}) {
  const which = items.map((it, i) => (solvable(it) ? i : -1)).filter((i) => i >= 0);
  if (!which.length) return { checked: 0, disputed: 0, fixed: 0, kept: 0 };
  step('Checking the answer key independently…', 86);
  const solver = conversation(SOLVER_SYSTEM, `Class: ${course || 'not named'}\n\n${which.map((i) => askOf(items[i], i + 1)).join('\n\n')}`);
  const r = await replyJson(c, solver, { ctl });
  for (const k of Object.keys(conv.usage)) conv.usage[k] += solver.usage[k];
  const answers = new Map((r.json?.answers || []).filter((a) => a && Number.isInteger(Number(a.n))).map((a) => [Number(a.n), a]));
  const disputes = [];
  for (const i of which) {
    const a = answers.get(i + 1);
    if (!a || a.answer === undefined || a.answer === null) continue;
    if (agrees(items[i], a.answer)) items[i].keyChecked = true;
    else if (a.sure === true) disputes.push({ i, a: a.answer });
  }
  if (!disputes.length) return { checked: which.length, disputed: 0, fixed: 0, kept: 0 };
  step(`Rechecking ${disputes.length} answer${disputes.length === 1 ? '' : 's'} the independent check disagreed with…`, 88);
  conv.messages.push({ role: 'user', content: `An independent check solved the set without seeing your answer key, and disagreed on ${disputes.length === 1 ? 'one question' : `${disputes.length} questions`}:\n${disputes.map((d) => `- Question ${d.i + 1}: it answered ${shown(items[d.i], d.a)}; your key says ${keyShown(items[d.i])}.`).join('\n')}\n\nRecheck each from the course material. If your key is wrong, fix it (and the explanation, steps and wrong-answer notes that depend on it). If the question can honestly be read so that both are right, rewrite it so only one answer is. If your key is right, keep it and say why. Reply with {"replace": {"<number>": <the fixed item>, ...}, "keep": {"<number>": "why the key is right"}}.` });
  const fix = (await replyJson(c, conv, { ...(run ? { tools: IMAGE_TOOLS, run } : {}), ctl }).catch(() => null))?.json || {};
  let fixed = 0, kept = 0;
  for (const d of disputes) {
    const n = String(d.i + 1);
    const it = fix.replace?.[n];
    if (it && typeof it === 'object') {
      items[d.i] = it;
      fixed++;
    } else if (fix.keep?.[n]) kept++;
    else items[d.i] = { ...items[d.i], answerDisputed: true };
  }
  return { checked: which.length, disputed: disputes.length, fixed, kept };
}

// ---------- Worked steps for a chapter's saved questions ----------
/** Write the walkthroughs a steps brief asks for into `output` (a JSON array of fixes): { ok, summary, usage }. */
async function steps(briefRel, outputRel, { ws, step = () => {}, ctl = {} }) {
  const brief = fs.readFileSync(path.join(ws, briefRel), 'utf8');
  const keys = [...brief.matchAll(/\bk=([0-9a-f]{6,})\b/g)].map((m) => m[1]);
  if (!keys.length) return { ok: true, summary: 'Nothing needs worked steps.' };
  const c = await clientFor('steps', { feature: 'practice:steps' });
  if (c.error) return { ok: false, summary: c.error };
  const conv = conversation(skillText('kea-steps'), keys.length > PART.steps ? `${brief}\n\n---\nWrite them in parts: first the first ${PART.steps} questions, as a JSON array. Kea asks for the next part after that.` : brief);
  const done = new Map();
  try {
    for (let part = 0; done.size < keys.length && part < Math.ceil(keys.length / PART.steps) + 2; part++) {
      const left = keys.filter((k) => !done.has(k));
      if (part > 0) conv.messages.push({ role: 'user', content: `Now the next ${Math.min(PART.steps, left.length)}: ${left.slice(0, PART.steps).map((k) => `k=${k}`).join(', ')}. A JSON array, as before.` });
      step(`Writing worked steps ${done.size + 1}–${Math.min(keys.length, done.size + PART.steps)} of ${keys.length}…`, 10 + Math.round((80 * done.size) / keys.length));
      const r = await replyJson(c, conv, { ctl });
      // (Another AI may wrap the list: {"steps": [...]}.)
      const got = Array.isArray(r.json) ? r.json : r.json && typeof r.json === 'object' ? Object.values(r.json).find(Array.isArray) : null;
      const list = (Array.isArray(got) ? got : []).filter((f) => f && keys.includes(f.k) && !done.has(f.k));
      if (!list.length) break;
      for (const f of list) done.set(f.k, f);
    }
  } catch (err) {
    if (!done.size) return { ok: false, summary: words(c, err), usage: conv.usage, stopped: !!err?.stopped };
  }
  const out = path.join(ws, outputRel);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify([...done.values()], null, 1));
  return { ok: done.size > 0, summary: `Worked steps for ${done.size} of ${keys.length} questions.`, usage: conv.usage };
}

// ---------- Assignment guides (Kea 0.117, from the AI audit) ----------
// The same instructions, brief and tools as the agent run (scholar/skills/kea-guides): Kea reads the class's files and
// the class site for the model (read_file, search_file, and its own d2l_open, page_click, d2l_fetch and d2l_download,
// with the same checks), so labs still get their full procedure from the lab platform. Only the files are different:
// the templates and guides come back in the answer, and Kea writes them.
const GUIDE_PART = 5;
// (Decided by the side-by-side check against the agent run's guides; see guides() below.)
const GUIDE_MODEL = 'claude-opus-5-5';
const GUIDE_TURNS = 40;
const READ_CHUNK = 30000;
const GUIDE_NOTE = `

## Tools in this run (this overrides the note above where they differ)

This run does have tools, run by Kea:
- \`read_file\` and \`search_file\` instead of Read and Grep, for the class's files the brief names (content.md, own-work.md, templates.json, downloaded files and their text copies, saved procedures).
- \`d2l_open\`, \`page_click\`, \`d2l_fetch\` and \`d2l_download\`: the mcp__kea__ tools above, without the prefix. Use them exactly as the steps say (labs: always get the procedure).
There is still no Write or Edit, and no kea_progress: don't write templates.json or out.json. Reply with one JSON document instead: {"templates": {the class's whole templates.json: the existing templates plus any you wrote or corrected}, "guides": [the guides, as out.json describes]}. Kea saves both. When Kea asks for the guides in parts, each reply is one such document with only that part's guides (and the templates again only if they changed).`;

/** Read a file of the workspace for a guide run: inside data/ only; PDFs, Word and slides as their text copy. */
async function readForGuide(ws, rel, offset = 0, docText = null) {
  const file = path.resolve(ws, String(rel || '').replace(/^\.?[\\/]+/, ''));
  const inside = path.relative(path.join(ws, 'data'), file);
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) throw new Error('Only files in the class folder (data/...) can be read.');
  let target = file;
  if (/\.(pdf|docx|pptx)$/i.test(file)) {
    const txt = `${file}.txt`;
    if (!fs.existsSync(txt) && docText) await docText(file).catch(() => null);
    if (!fs.existsSync(txt)) throw new Error('That file has no text copy Kea can read.');
    target = txt;
  }
  const text = fs.readFileSync(target, 'utf8');
  const from = Math.max(0, Number(offset) || 0);
  const part = text.slice(from, from + READ_CHUNK);
  return { path: path.relative(ws, target).split(path.sep).join('/'), chars: text.length, text: part, ...(from + READ_CHUNK < text.length ? { next_offset: from + READ_CHUNK } : {}) };
}

/** Lines of a workspace file matching `pattern` (words or a regular expression, any case), with a line around each. */
function searchForGuide(ws, rel, pattern) {
  const file = path.resolve(ws, String(rel || ''));
  const inside = path.relative(path.join(ws, 'data'), file);
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) throw new Error('Only files in the class folder (data/...) can be searched.');
  const lines = fs.readFileSync(fs.existsSync(`${file}.txt`) && /\.(pdf|docx|pptx)$/i.test(file) ? `${file}.txt` : file, 'utf8').split(/\r?\n/);
  let re;
  try {
    re = new RegExp(String(pattern || ''), 'i');
  } catch {
    re = new RegExp(String(pattern || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  }
  const hits = [];
  for (let i = 0; i < lines.length && hits.length < 60; i++) if (re.test(lines[i])) hits.push(lines.slice(Math.max(0, i - 1), i + 2).map((l, j) => `${Math.max(0, i - 1) + j + 1}: ${l.slice(0, 400)}`).join('\n'));
  return hits.length ? hits.join('\n--\n') : 'No matching lines.';
}

const GUIDE_FILE_TOOLS = [
  { name: 'read_file', description: 'Read a file in the class folder (a path the brief or content.md gives, e.g. "data/guides/BIO101/content.md", a downloaded file or its text copy, a saved procedure). PDFs, Word files and slides come as their text. Long files come in parts: call again with the next_offset it gives.', input_schema: { type: 'object', properties: { path: { type: 'string' }, offset: { type: 'integer', minimum: 0 } }, required: ['path'] } },
  { name: 'search_file', description: 'Find the lines of a class-folder file that match words or a regular expression (any case), each with the line before and after: the way to look through content.md for the lab manual, notebook rules, paper guidelines, citation style or late policy.', input_schema: { type: 'object', properties: { path: { type: 'string' }, pattern: { type: 'string' } }, required: ['path', 'pattern'] } },
];
const SITE_TOOLS = ['d2l_open', 'page_click', 'd2l_fetch', 'd2l_download'];

/**
 * Write the guides a guides brief asks for (`ids`: the brief's item ids), with the class's templates: writes
 * `output` (out.json) and templates.json beside it for guides.apply. { ok, summary, usage }.
 */
async function guides(briefRel, outputRel, ids, { ws, step = () => {}, ctl = {}, docText = null, callTool = null }) {
  const brief = fs.readFileSync(path.join(ws, briefRel), 'utf8');
  const want = [...new Set(ids.map(String))];
  if (!want.length) return { ok: true, summary: 'No assignments need a guide.' };
  const c = await clientFor('guides', { feature: 'guide:assignment' });
  if (c.error) return { ok: false, summary: c.error };
  const mcp = require('./mcp.cjs');
  const site = mcp.TOOLS.filter((t) => SITE_TOOLS.includes(t.name)).map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
  const tools = [...GUIDE_FILE_TOOLS, ...site];
  // (Pictures on a page that is mostly a picture come as picture blocks the model looks at once: mcp.cjs forDirect.)
  const call = callTool || (async (name, a) => mcp.forDirect(await mcp.callTool(name, a, { docText, pictures: true })));
  const run = async (name, a) => {
    if (name === 'read_file') return readForGuide(ws, a.path, a.offset, docText);
    if (name === 'search_file') return searchForGuide(ws, a.path, a.pattern);
    if (SITE_TOOLS.includes(name)) {
      step(name === 'd2l_download' ? 'Downloading a class document…' : 'Reading the class site…');
      return call(name, a);
    }
    throw new Error(`No tool named ${name}.`);
  };
  const parts = want.length > GUIDE_PART;
  const conv = conversation(skillText('kea-guides', GUIDE_NOTE), parts ? `${brief}\n\n---\nWrite the guides in parts: first the templates and the guides for ${want.slice(0, GUIDE_PART).join(', ')}. Kea asks for the next part after that.` : brief);
  // (The model the side-by-side guide check chose: scripts/ai-eval/guides.mjs. Settings → Scholar, Advanced.)
  conv.model = c.own ? require('../../../electron/core/packs/api.cjs').ownRoute.usageName() : String(settings.get('scholar.directGuidesModel', GUIDE_MODEL));
  const done = new Map();
  let templates = null;
  let last = '';
  try {
    for (let part = 0; done.size < want.length && part < Math.ceil(want.length / GUIDE_PART) + 2; part++) {
      const left = want.filter((id) => !done.has(id));
      if (part > 0) conv.messages.push({ role: 'user', content: `Now the guides for ${left.slice(0, GUIDE_PART).join(', ')}: one JSON document, as before.` });
      step(`Writing guides ${done.size + 1}–${Math.min(want.length, done.size + GUIDE_PART)} of ${want.length}…`, 10 + Math.round((80 * done.size) / want.length));
      const r = await replyJson(c, conv, { tools, run, ctl, turns: GUIDE_TURNS, resultMax: READ_CHUNK + 4000 });
      last = r.text;
      const got = r.json;
      if (got?.templates && typeof got.templates === 'object' && !Array.isArray(got.templates)) templates = { ...(templates || {}), ...got.templates };
      const list = (Array.isArray(got?.guides) ? got.guides : Array.isArray(got) ? got : []).filter((g) => g && want.includes(String(g.id)) && !done.has(String(g.id)));
      if (!list.length) break;
      for (const g of list) done.set(String(g.id), g);
    }
  } catch (err) {
    if (!done.size) return { ok: false, summary: words(c, err), usage: conv.usage, stopped: !!err?.stopped };
  }
  const out = path.join(ws, outputRel);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  if (templates) {
    const tf = path.join(path.dirname(out), 'templates.json');
    let before = {};
    try {
      before = JSON.parse(fs.readFileSync(tf, 'utf8'));
    } catch {}
    fs.writeFileSync(tf, JSON.stringify({ ...before, ...templates }, null, 1));
  }
  fs.writeFileSync(out, JSON.stringify({ guides: [...done.values()] }, null, 1));
  const said = String(last || '').replace(/[\s\S]*[}\]]\s*/, '').trim().slice(0, 300);
  return { ok: done.size > 0, summary: `Wrote ${done.size} of ${want.length} guide${want.length === 1 ? '' : 's'}.${said ? ` ${said}` : ''}`, usage: conv.usage, model: conv.model };
}

// (The plain-call pieces, for other study work written the same way: ownClass.cjs.)
const core = { clientFor, reply, replyJson, conversation, jsonOf, words, deps };
module.exports = { way, practice, steps, guides, core, _test: { pictureName, deps, jsonOf, flagged, skillText, NOTE, agrees, blindCheck, GUIDE_NOTE, GUIDE_FILE_TOOLS, SITE_TOOLS, readForGuide, searchForGuide, capPictures } };
