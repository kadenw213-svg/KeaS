// The harness walk: one launch of the built app in a throwaway profile that opens every rail place, every page inside
// each workspace, each School view, each editor and every Settings page, and saves a screenshot of each. It is the
// smoke check after any change, and the pictures of one build can be compared with another's.
//
//   npx vite build                      (the walk shows dist/, or the folder given with --dist)
//   node scripts/walk.cjs --name stage0
//
// Options:
//   --name <name>      the run's name: screenshots go to %LOCALAPPDATA%\KeaBuild\walk\<name>\  (default "walk")
//   --out <folder>     another folder for the screenshots (never inside this repo)
//   --dist <folder>    a build other than this checkout's dist/
//   --size 1400x900    the window's size
//   --theme <id>       paper (light) or night (dark); default: what this PC's Windows is set to
//   --profile <folder> start from a copy of this profile (a stored fixture profile) and not from an empty one
//   --spaces <folder>  start from a copy of this workspaces folder (a stored fixture's spaces/) and not from an empty one
//   --study <id>      a practice set to open in School for the Calendar check (a stored School profile names its own)
//   --off <ids>       packs to turn off for the walk, by id with commas (work,pipelines)
//   --no-packs         a copy of Kea with no packs at all (an empty packs folder)
//   --real-claude      by hand only, when the owner agreed (it spends a little of this PC's Claude plan): just one
//                      message in a document's chat on the real Claude Code, which changes a word; two screenshots
//   --chat-edit        the file's chat changes the document on a stand-in engine (no AI): one more screenshot
//   --page             the chat works in the page in front of the person, on a stand-in engine (no AI) and a local
//                      stand-in site: a class-site page in a window of the person's own (a link followed, a hand-in
//                      that asks them first) and a sheet-like page in a Kea browser tab (its gaps filled in)
//   --pay              paying after the person approved it (docs/contracts/stage15.md, section 10), on a stand-in
//                      engine (no AI) and the local stand-in checkout (fake money, a test card number): a card added
//                      in Settings, the approval card in the chat, a scripted Approve turned away, a real click on
//                      Approve paying once, and a purchase a background job queued under "Waiting for you".
//                      --pay-only: just that (a short walk)
//   --links-only       a short walk of just the chat's link cards and a workspace's listed documents (stand-ins for
//                      the pages and services: nothing is fetched)
//   --setup            a short walk of Kea setting up an AI of the person's own, with nothing real (stand-ins for
//                      the downloads, the program, its maker's site and shop, and the AI that works the pages:
//                      test/engines/fixtures/setupStandin.cjs): no AI yet, the chat's set-up offer, Claude, the plan
//                      it needs ("Claude Code needs Claude Pro, $20/month. Set it up?") over the approval card, a
//                      real click on Approve, paid once at the stand-in shop, and the chat ready on Claude
//   --own-ai           a short walk of what Kea says where work needs an AI of the person's own, with no AI set up:
//                      School → Add a class → From your school (the class site linked with no AI, and the offer to
//                      set an AI up), the chat that offer opens, Make your own class, Settings → AI (and its advanced settings), the AI a
//                      pipeline's builder can run on, a spreadsheet's Tools menu and a document's selection menu.
//                      With --account-server, the walk's account is one the owner marked "May use my plan": it signs
//                      in and Add a class offers the scan through the Kea account.
//   --engine <id>      the stand-in engine the walk's jobs, pipeline, --chat-edit and --page run on: codex (the default),
//                      gemini-cli or antigravity. (Claude Code has no stand-in a running Kea can be pointed at, and
//                      the API and Kea-account engines need a server: test/engines covers those.)
//   --compare <folder> an earlier run's screenshots: lists the ones that are new, gone or a different size
//   --account-server <KeaC folder>  run that folder's Kea account server in a scratch copy (scripts/walk/accountServer.mjs)
//                      with one stand-in account that agreed to the terms before the folder's current ones. At its
//                      end the walk signs in to it and shows the "terms have changed" screen, then agrees; then
//                      Settings → About with the coffee link, Settings → AI with what Kea recommends, and what the
//                      chat says when the included AI's monthly budget is used up (the scratch server's is 0, so
//                      nothing is sent to any AI). Without it the walk's Kea account address is one nothing answers on.
//
// What it writes: <out>\<nn>-<place>.png, <out>\walk.json (every screenshot in order with the page's warnings and
// errors before it, and what couldn't be opened), <out>\electron.log. Exit code 1 when the app didn't finish the walk
// or a place couldn't be opened.
//
// Nothing real is touched: its own profile, home folder and workspaces folder under %LOCALAPPDATA%\KeaBuild\walk\_work,
// sync off, a Kea account address nothing answers on, and stand-ins for Claude Code and Codex, so no AI is called.
// It also makes a little of what is otherwise empty, the way a person or Kea would (scripts/walk/eval.js, "With
// something in them"): a background job that asks a question, a post waiting in the outbox, a playbook, two notes to
// tidy, a tool Kea built and two things Kea couldn't do.
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { outPath, keaBuild, REPO } = require('./harnessOut.cjs');

const args = process.argv.slice(2);
const opt = (name, fallback = '') => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const ENGINE = opt('engine', 'codex');
if (!['codex', 'gemini-cli', 'antigravity'].includes(ENGINE)) throw new Error('--engine is codex, gemini-cli or antigravity (the engines with a stand-in program).');
const PAY = args.includes('--pay') || args.includes('--pay-only');
const SETUP = args.includes('--setup');
const OWN_AI = args.includes('--own-ai');
const name = opt('name', 'walk').replace(/[^\w.-]+/g, '-');
const out = opt('out') ? outPath(opt('out'), '--out') : keaBuild('walk', name);
const work = keaBuild('walk', '_work', name);
const size = /^\d{3,4}x\d{3,4}$/.test(opt('size')) ? opt('size') : '1400x900';
const dist = opt('dist') ? path.resolve(opt('dist')) : path.join(REPO, 'dist');
const TIMEOUT_MS = 12 * 60_000;

if (!fs.existsSync(path.join(dist, 'index.html'))) {
  console.error(`No build at ${dist}. Run "npx vite build" first, or pass --dist <folder>.`);
  process.exit(1);
}
const electron = path.join(REPO, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
if (!fs.existsSync(electron)) {
  console.error(`Electron isn't installed at ${electron}.`);
  process.exit(1);
}

// (Pipelines are there only while the Pipelines pack is on.)
function noFlowHere() {
  return args.includes('--no-packs') || opt('off').split(',').some((id) => id.trim() === 'pipelines');
}

// ---------- A clean place to run ----------
// (Only folders this script made: nothing under _work holds a link to node_modules.)
fs.rmSync(work, { recursive: true, force: true });
const profile = path.join(work, 'profile');
const home = path.join(work, 'home');
const spaces = path.join(work, 'spaces');
const filesDir = path.join(work, 'files');
for (const d of [profile, home, path.join(home, 'Documents'), spaces, filesDir]) fs.mkdirSync(d, { recursive: true });
if (opt('profile')) fs.cpSync(path.resolve(opt('profile')), profile, { recursive: true });
if (opt('spaces')) fs.cpSync(path.resolve(opt('spaces')), spaces, { recursive: true });
// (A stored profile's trigger file names the folders it was made in by full path: point them at this copy, or a
// converter or trigger following them would change the stored fixture itself.)
if (opt('profile')) {
  const trig = path.join(profile, 'pipeline-triggers.json');
  if (fs.existsSync(trig)) {
    const t = JSON.parse(fs.readFileSync(trig, 'utf8'));
    const here = (x) => String(x).replace(/^.*?[\\/]spaces[\\/]/i, `${spaces}${path.sep}`);
    if (t.pipelines) t.pipelines = Object.fromEntries(Object.values(t.pipelines).map((x) => [here(x.path).toLowerCase(), { ...x, path: here(x.path) }]));
    fs.writeFileSync(trig, JSON.stringify(t));
  }
}
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

// The profile's settings. Sync is off before the first start: a profile without "scholar.cloud" would sync through
// the real OneDrive\Kea folder on this PC. Every part of Kea is on, so every place shows.
let stored = {};
try {
  stored = JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'), 'utf8'));
} catch {}
const settings = {
  ...stored,
  'scholar.cloud': 'off',
  'scholar.pcSync': false,
  'packs.school.on': true,
  'modes.asked': true,
  'packs.work.on': true,
  // (The walk's own pipelines folder: never this PC's Documents.)
  'pipelines.folder': path.join(work, 'pipelines'),
  ...(opt('theme') ? { 'appearance.theme': opt('theme') } : {}),
  // (--chat-edit: the chat runs on a stand-in for Codex, which changes the open document through Kea's real tools.)
  // (The walk stays on Kea's included AI, which nothing answers for: without this, Kea would move to an AI of the
  // person's own that is ready on this PC, and Claude Code has no stand-in here.)
  // (--setup and --own-ai: nothing is chosen and nothing is kept, so the chat's first card is the set-up offer.)
  'ai.keepIncluded': !(SETUP || OWN_AI),
  ...(args.includes('--chat-edit') || args.includes('--page') || PAY ? { 'ai.engine': ENGINE } : {}),
  ...(args.includes('--real-claude') ? { 'ai.engine': 'claude-code', 'ai.effort': 'low' } : {}),
  ...Object.fromEntries(opt('off').split(',').filter(Boolean).map((id) => [`packs.${id.trim()}.on`, false]))
};
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify(settings, null, 2));
// (--setup: the person of the walk, as the Kea account would name them. A made-up address; no account is signed in to.)
if (SETUP) fs.writeFileSync(path.join(profile, 'hub-account.json'), JSON.stringify({ email: 'sam@example.test', name: 'Sam Rivera' }));
JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'), 'utf8'));

// ---------- Things for the lists that are otherwise empty ----------
// A tool Kea "built" (a folder in the workspaces folder, as save_tool leaves one; never run here) and two things Kea
// couldn't do, so Settings → Connections shows both lists.
const toolDir = path.join(spaces, '_tools', 'pool_temperature');
fs.mkdirSync(toolDir, { recursive: true });
fs.writeFileSync(
  path.join(toolDir, 'tool.json'),
  JSON.stringify({ id: 'pool_temperature', title: 'Pool temperature', description: 'Reads the water temperature of a pool from the pool sensor service. Use it when asked how warm a pool is.', input_schema: { type: 'object', properties: { pool: { type: 'string' } }, required: ['pool'] }, effect: 'read', hosts: ['sensors.example.invalid'], connections: [], tags: ['pool'], version: 1, savedAt: Date.now() - 3 * 86_400_000 }, null, 2)
);
fs.writeFileSync(path.join(toolDir, 'index.mjs'), "export default async function (input, kea) {\n  const r = await kea.fetch('https://sensors.example.invalid/pool?name=' + encodeURIComponent(input.pool));\n  return 'The water is ' + (await r.json()).celsius + ' °C.';\n}\n");
fs.writeFileSync(path.join(toolDir, 'test.mjs'), "export default async function ({ run, assert, mock }) {\n  mock('/pool', { celsius: 27 });\n  assert.equal(await run({ pool: 'East' }), 'The water is 27 °C.');\n}\n");
fs.mkdirSync(path.join(profile, 'core'), { recursive: true });
fs.writeFileSync(
  path.join(profile, 'core', 'gaps.json'),
  JSON.stringify([
    { id: 'gwalk0001', at: Date.now() - 26 * 3_600_000, chat: '', kind: 'chat', wanted: 'Put the guard rota on the staff room TV', missing: 'Kea has no way to show a file on a TV or cast to a screen.', need: 'tool', tools: [], engine: 'kea-account', model: '', auto: false, sent: false },
    { id: 'gwalk0002', at: Date.now() - 2 * 3_600_000, chat: '', kind: 'job', wanted: 'Text the morning crew when the pool opens late', missing: 'No connection that can send a text message is set up.', need: 'connection', tools: [], engine: 'kea-account', model: '', auto: true, sent: false }
  ])
);

// ---------- A small file of each kind ----------
function png(w, h) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * (w * 3 + 1) + 1 + x * 3;
      const lake = y > h * 0.55;
      raw[i] = lake ? 40 + Math.round((60 * x) / w) : 120 + Math.round((100 * y) / h);
      raw[i + 1] = lake ? 110 + Math.round((50 * y) / h) : 160 + Math.round((60 * x) / w);
      raw[i + 2] = lake ? 170 : 220;
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head[8] = 8;
  head[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function pdf(lines) {
  const text = lines.map((l, i) => `BT /F1 ${i ? 12 : 20} Tf 72 ${720 - i * 28} Td (${l.replace(/[()\\]/g, '')}) Tj ET`).join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ];
  let body = '%PDF-1.4\n';
  const at = [];
  objs.forEach((o, i) => {
    at.push(body.length);
    body += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}
const file = (n, data) => {
  const p = path.join(filesDir, n);
  fs.writeFileSync(p, data);
  return p;
};
// Two pipelines in the pipelines folder, written as the Pipelines pack writes them: one the person approved (the
// walk runs it once, on the stand-in for Codex: no AI), one still waiting for approval.
const pipesDir = path.join(work, 'pipelines');
const pipeline = (name, d, approved) => {
  const F = require(path.join(REPO, 'packs', 'pipelines', 'main', 'folder.cjs'));
  const p = F.write(path.join(pipesDir, name), { name, ...d });
  if (approved) {
    const dir = path.join(profile, 'packs', 'pipelines');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'approved.json'), JSON.stringify({ [p.id]: { hash: F.hashOf(p), at: new Date().toISOString(), name: p.name } }));
  }
  return p;
};
const walkPipeline = noFlowHere()
  ? null
  : pipeline(
      'Morning pool brief',
      {
        about: 'Every weekday morning it reads the pool log and writes a short brief for the guards coming on shift.',
        instructions: 'Write the morning brief for the pool: five lines, plain words, each with where it came from. Never send it anywhere.',
        triggers: [{ type: 'schedule', title: 'Weekdays at 7', config: { every: 'week', days: 'mon-fri', at: '07:00' } }],
        steps: [
          { id: 'read', title: 'Read the pool log', about: 'Yesterday’s entries', engine: ENGINE, instructions: 'Read yesterday’s entries in Pool log.md and list what a guard coming on shift has to know.' },
          { id: 'weather', title: 'Check the weather', about: 'Storms close the pool', engine: ENGINE, after: ['read'], instructions: 'Look up today’s forecast for the pool’s town and say whether a storm is likely during opening hours.' },
          { id: 'brief', title: 'Write the brief', about: 'Five lines in a note', engine: ENGINE, after: ['read', 'weather'], instructions: 'Write the five lines from the steps before into Brief.md in this folder, one line each.' }
        ]
      },
      true
    );
if (walkPipeline)
  pipeline('Weekly video ideas', {
    about: 'Each Monday it finds five video ideas from what did well last week and saves them in a document.',
    instructions: 'Find five video ideas for the pool’s channel from last week’s best posts. Each idea: a title, the hook and why it should work.',
    triggers: [{ type: 'schedule', title: 'Mondays at 9', config: { every: 'week', days: 'mon', at: '09:00' } }],
    steps: [
      { id: 'find', title: 'Find what did well', about: 'Last week’s posts', engine: 'gemini-cli', instructions: 'Read last week’s post stats in the project’s notes and list the three posts that did best, with their numbers.' },
      { id: 'ideas', title: 'Write five ideas', about: 'In a document', engine: 'claude-code', instructions: 'Write five video ideas from those posts into Video ideas.md in this folder: a title, the hook and why it should work.' }
    ]
  });
const files = [
  { as: 'doc', kind: 'doc', sidebar: true, path: file('Walk essay.md', '# Cool water, hot cities\n\nPools keep a city **livable** in July. This file is the harness walk’s document.\n\n## Why it matters\n\n- Shade and water lower heat illness.\n- Lessons prevent drowning.\n\n1. Open early.\n2. Staff every chair.\n\n> A guard’s first job is to watch.\n') },
  { as: 'doc-new', kind: 'doc', name: 'Untitled document' },
  { as: 'sheet', kind: 'sheet', path: file('Walk schedule.csv', 'Name,Mon,Tue,Wed,Hours\nAvery,6,6,0,12\nBlake,0,8,8,16\nCasey,4,4,4,12\nTotal,10,18,12,40\n') },
  { as: 'sheet-new', kind: 'sheet', name: 'Untitled spreadsheet' },
  { as: 'slides-new', kind: 'slides', name: 'Untitled presentation' },
  { as: 'pdf', kind: 'pdf', path: file('Walk handbook.pdf', pdf(['Pool safety handbook', 'Walk, never run, on the deck.', 'Guards rotate every 30 minutes.', 'This file is the harness walk PDF.'])) },
  { as: 'code', kind: 'code', path: file('Walk schedule.ts', "// The harness walk's code file.\nexport interface Shift {\n  name: string;\n  hours: number;\n}\n\nexport const total = (shifts: Shift[]) => shifts.reduce((n, s) => n + s.hours, 0);\n") },
  { as: 'photo', kind: 'image', path: file('Walk lake.png', png(640, 400)), settle: 3000 },
  { as: 'video-new', kind: 'video', name: 'Untitled video.keavideo', settle: 3500 },
  ...(walkPipeline ? [{ as: 'pipeline', kind: 'flow', path: walkPipeline.file, settle: 3000 }] : [])
];

// ---------- Link cards and a workspace's listed documents ----------
// A workspace to list documents under, a file outside it, and stand-ins for the pages and services the chat's link
// cards read (electron/core/vault/linkCards.cjs, KEA_LINKS_STANDIN): Google Drive connected, Microsoft 365 and
// Dropbox not. Nothing is fetched and no service is asked.
const LINKS = {
  ws: 'Trail crew',
  doc: 'https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/edit',
  sheet: 'https://docs.google.com/spreadsheets/d/1ZyXwVuTsRqPoNmLkJiHgFeDcBa543210/edit',
  page: 'https://example.com/guides/trail-care',
  word: 'https://1drv.ms/w/s!AkExampleShare',
  dropbox: 'https://www.dropbox.com/scl/fi/abc123/Volunteer%20hours.xlsx?rlkey=k&dl=0',
  file: path.join(filesDir, 'Price sheet.csv')
};
const linksOn = !SETUP && !OWN_AI && !args.includes('--pay-only') && !args.includes('--real-claude');
if (linksOn) {
  const ws = path.join(spaces, LINKS.ws);
  if (!fs.existsSync(ws)) {
    fs.mkdirSync(path.join(ws, 'Pipelines'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.kea-space.json'), JSON.stringify({ name: LINKS.ws, made: new Date().toISOString() }, null, 2));
    fs.writeFileSync(path.join(ws, '.kea-project.json'), JSON.stringify({ name: LINKS.ws, kind: 'personal', exclude: [] }, null, 2));
  }
  fs.writeFileSync(LINKS.file, 'item,price\nTrail map,4\nWork gloves,12\n');
  fs.writeFileSync(path.join(ws, 'Crew roster.csv'), 'name,role\nDana,lead\nLee,sawyer\n');
  fs.writeFileSync(
    path.join(work, 'links-standin.json'),
    JSON.stringify({
      connected: ['google'],
      docs: {
        [LINKS.doc]: { title: 'Spring trail plan', type: 'Google Doc', text: 'Close the north loop in April. Rebuild the two water bars above the creek.' },
        [LINKS.sheet]: { title: 'Volunteer sign-ups', type: 'Google Sheet', text: 'name,day\nDana,Saturday\nLee,Sunday' }
      },
      pages: { [LINKS.page]: { title: 'Trail care guide', text: 'Clear the drains before the first heavy rain, and check them again a week later so that water never runs down the tread.\nCut back brush to a full arm’s reach on both sides of the path every spring.' } }
    })
  );
}

// ---------- The page script, with its list ----------
// (A practice set to open for the "Calendar while a test is open" check: --study <id>, or the stored profile's own.)
let study = opt('study');
if (!study && opt('profile')) {
  try {
    study = JSON.parse(fs.readFileSync(path.join(path.resolve(opt('profile')), '..', 'fixture.json'), 'utf8')).study?.set || '';
  } catch {}
}
// (--page: a local stand-in site with a class-site page and a sheet-like page, for the chat to work in. Never a real site.)
const pageSite = args.includes('--page') || PAY ? require('../test/connect/fixtures/fakeService.cjs').start({}) : Promise.resolve(null);
pageSite.then((site) => {
  const cfg = { engine: ENGINE, study, postFolder: path.join(work, 'files'), page: site && args.includes('--page') ? site.base : '', pay: site && PAY ? site.base : '', payOnly: args.includes('--pay-only'), setup: SETUP, ownAi: OWN_AI, links: linksOn ? LINKS : null, linksOnly: linksOn && args.includes('--links-only'), size, chatEdit: args.includes('--chat-edit'), realClaude: args.includes('--real-claude'), files, pipeline: walkPipeline ? walkPipeline.dir : '', schoolViews: ['school', 'add', 'scans', 'resources', 'messages', 'hub'] };
  const evalFile = path.join(work, 'eval.js');
  fs.writeFileSync(evalFile, `window.__walkCfg = ${JSON.stringify(cfg)};\n${fs.readFileSync(path.join(__dirname, 'walk', 'eval.js'), 'utf8')}`);

  // ---------- Run ----------
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(ANTHROPIC|OPENAI|GEMINI|GOOGLE_API|CLAUDE|CODEX)_/i.test(k) || /^KEA_/i.test(k) || k === 'VITE_DEV_SERVER_URL') delete env[k];
  const fake = (...extra) => JSON.stringify([process.execPath, path.join(REPO, 'test', 'sessions', 'fakeCli.cjs'), ...extra]);
  Object.assign(env, {
    KEA_USERDATA: profile,
    KEA_SPACES_HOME: spaces,
    // ("Search inside files" looks in the walk's own files, never in this PC's Desktop, Documents and Downloads.)
    KEA_SEARCH_ROOTS: path.join(work, 'files'),
    ...(linksOn ? { KEA_LINKS_STANDIN: path.join(work, 'links-standin.json') } : {}),
    // (--page: Kea's browser may open the stand-in site on this PC, and nothing else here.)
    ...(site ? { KEA_BROWSER_ALLOW_LOCAL: '1' } : {}),
    ...(args.includes('--no-packs') ? { KEA_PACKS_DIR: (fs.mkdirSync(path.join(work, 'no-packs'), { recursive: true }), path.join(work, 'no-packs')) } : {}),
    KEA_DIST: dist,
    KEA_WALK: out,
    KEA_EVAL: evalFile,
    KEA_CAPTURE: path.join(out, 'zz-end.png'),
    KEA_CAPTURE_SIZE: size,
    KEA_CAPTURE_DELAY: '3000',
    // (No real account, cloud or AI: an address nothing answers on, and stand-ins for the two command-line tools.)
    KEA_HUB_URL: 'http://127.0.0.1:9',
    // (Nothing is said out loud: what Kea would read is written to spoken.jsonl beside the screenshots.)
    KEA_TTS_LOG: path.join(out, 'spoken.jsonl'),
    // (A call with Claude runs on a stand-in that draws the call's screens: no microphone, no AI.)
    KEA_CALL_CLAUDE: JSON.stringify([process.execPath, path.join(REPO, 'test', 'voice', 'fakeCall.cjs')]),
    FAKE_CALL_STEP_MS: '1200',
    KEA_SESSIONS_CLAUDE: fake(),
    KEA_SESSIONS_CODEX: fake('--as-codex'),
    // (Stand-ins for the command-line engines: the walk's background job runs on one, and --chat-edit's message. No AI.)
    KEA_ENGINE_CODEX: JSON.stringify([process.execPath, path.join(REPO, 'test', 'engines', 'standins', 'fakeCodex.cjs')]),
    KEA_ENGINE_GEMINI: JSON.stringify([process.execPath, path.join(REPO, 'test', 'engines', 'standins', 'fakeGemini.cjs')]),
    KEA_ENGINE_ANTIGRAVITY: JSON.stringify([process.execPath, path.join(REPO, 'test', 'engines', 'standins', 'fakeAgy.cjs')]),
    FAKE_ENGINE_STATE: (fs.mkdirSync(path.join(work, 'engine'), { recursive: true }), path.join(work, 'engine')),
    FAKE_SIGNED_OUT: '1',
    // (--setup: stand-ins for the downloads, the program and its maker's site and shop, on a free account; a stand-in
    // for the AI that works the pages. Nothing real is downloaded, signed in to or paid.)
    ...(SETUP
      ? {
          KEA_SETUP_STANDIN: path.join(REPO, 'test', 'engines', 'fixtures', 'setupStandin.cjs'),
          KEA_CONNECT_STANDIN: path.join(REPO, 'test', 'connect', 'fixtures', 'standinEngine.cjs'),
          SETUP_STANDIN_PLAN: 'free',
          SETUP_STANDIN_SLOW: '500',
          SETUP_STANDIN_PRICE: '2000',
          CONNECT_TRANSCRIPT: path.join(work, 'connect-transcript.jsonl'),
          KEA_ENGINES_DIR: path.join(work, 'engines'),
          KEA_BROWSER_ALLOW_LOCAL: '1'
        }
      : {}),
    USERPROFILE: home,
    HOME: home
  });
  // (--real-claude: the real Claude Code, signed in as this PC's person; everything else stays the scratch profile.)
  if (args.includes('--real-claude')) {
    for (const k of ['KEA_SESSIONS_CLAUDE', 'KEA_SESSIONS_CODEX', 'FAKE_SIGNED_OUT']) delete env[k];
    env.USERPROFILE = process.env.USERPROFILE;
    env.HOME = process.env.HOME || process.env.USERPROFILE;
  }
  const log = fs.createWriteStream(path.join(out, 'electron.log'));
  console.log(`Walking ${dist}\n  screenshots: ${out}\n  profile:     ${profile}`);
  // (--account-server: the scratch account server is up, with its account made, before Kea starts.)
  let accountServer = null;
  if (opt('account-server')) {
    accountServer = spawn(process.execPath, [path.join(__dirname, 'walk', 'accountServer.mjs'), path.resolve(opt('account-server')), work], { env: { ...env, NODE_OPTIONS: '', WALK_MARKED: OWN_AI ? '1' : '' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    accountServer.stdout.on('data', (d) => (log.write(d), process.stdout.write(d)));
    accountServer.stderr.on('data', (d) => log.write(d));
    const file = path.join(work, 'account.json');
    const until = Date.now() + 60_000;
    while (!fs.existsSync(file) && accountServer.exitCode === null && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    if (!fs.existsSync(file)) {
      console.error('The scratch account server did not start (see electron.log).');
      accountServer.kill();
      process.exit(1);
    }
    const acc = JSON.parse(fs.readFileSync(file, 'utf8'));
    Object.assign(env, { KEA_HUB_URL: acc.url, KEA_DEV_IDTOKEN_FILE: acc.idTokenFile });
    fs.writeFileSync(evalFile, `window.__walkCfg = ${JSON.stringify({ ...cfg, account: { email: acc.email, from: acc.from, to: acc.to } })};\n${fs.readFileSync(path.join(__dirname, 'walk', 'eval.js'), 'utf8')}`);
  }
  const started = Date.now();
  const child = spawn(electron, ['.'], { cwd: REPO, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
  child.stdout.on('data', (d) => (log.write(d), /\[walk\]|\[eval/.test(String(d)) && process.stdout.write(d)));
  child.stderr.on('data', (d) => log.write(d));
  const timer = setTimeout(() => {
    console.error(`The walk didn't finish in ${TIMEOUT_MS / 60_000} minutes; stopping it.`);
    child.kill();
  }, TIMEOUT_MS);

  child.on('exit', (code) => {
    clearTimeout(timer);
    accountServer?.kill();
    log.end();
    site?.close?.();
    let rec = null;
    try {
      rec = JSON.parse(fs.readFileSync(path.join(out, 'walk.json'), 'utf8'));
    } catch {}
    const shots = rec?.shots || [];
    const failed = [...(rec?.result?.failed || []), ...shots.filter((s) => s.error).map((s) => `${s.name}: no screenshot (${s.error})`)];
    // (--pay: what the stand-in shop took. One payment, of the total that was shown, with the test card: the one the
    // person's own click approved. The scripted Approve, the job's queued purchase and Don't paid nothing.)
    if (PAY && rec?.finished) {
      const paid = (site?.state?.payments || []).map((p) => `${p.cents} ${p.shown} ${p.number}`);
      if (paid.length !== 1 || paid[0] !== '2200 2200 4242424242424242') failed.push(`--pay: the stand-in shop took ${paid.length} payment(s): ${JSON.stringify(paid.map((p) => p.replace(/\d{12}(\d{4})$/, '…$1')))}`);
      else console.log('--pay: the stand-in shop took one payment, $22.00, after the click on Approve.');
    }
    // (--setup: what the stand-in maker's shop took. One payment, of the total on the approval card, with the test card.)
    if (SETUP && rec?.finished) {
      let paid = [];
      try {
        paid = JSON.parse(fs.readFileSync(path.join(profile, 'standin-payments.json'), 'utf8')).map((p) => `${p.cents} ${p.shown} ${p.number}`);
      } catch {}
      if (paid.length !== 1 || paid[0] !== '2000 2000 4242424242424242') failed.push(`--setup: the stand-in shop took ${paid.length} payment(s): ${JSON.stringify(paid.map((p) => p.replace(/\d{12}(\d{4})$/, '…$1')))}`);
      else console.log('--setup: the stand-in shop took one payment, $20.00, after the click on Approve.');
    }
    const problems = shots.reduce((n, s) => n + s.problems.length, 0);
    console.log(`\n${shots.length} screenshots in ${Math.round((Date.now() - started) / 1000)} s (Electron exit ${code}); ${problems} page warnings or errors (walk.json lists them per screenshot).`);
    if (opt('compare')) compare(path.resolve(opt('compare')), shots);
    if (!rec?.finished) failed.unshift('the app closed before the walk finished (see electron.log)');
    if (failed.length) {
      console.error(`\nNot opened:\n${failed.map((f) => `  ${f}`).join('\n')}`);
      process.exit(1);
    }
    console.log('Every place opened.');
  });
});

/** Against an earlier run: what's new, gone, or a different size. (Pixels differ by clock and date; look at those by eye.) */
function compare(before, shots) {
  let old = [];
  try {
    old = JSON.parse(fs.readFileSync(path.join(before, 'walk.json'), 'utf8')).shots || [];
  } catch {
    return console.log(`--compare: no walk.json in ${before}`);
  }
  const strip = (n) => n.replace(/^\d+-/, '');
  const was = new Map(old.map((s) => [strip(s.name), s]));
  const now = new Map(shots.map((s) => [strip(s.name), s]));
  const added = [...now.keys()].filter((k) => !was.has(k));
  const gone = [...was.keys()].filter((k) => !now.has(k));
  const resized = [...now.keys()].filter((k) => was.has(k) && (was.get(k).width !== now.get(k).width || was.get(k).height !== now.get(k).height));
  const worse = [...now.keys()].filter((k) => was.has(k) && now.get(k).problems.length > was.get(k).problems.length);
  console.log(`\nCompared with ${before}:\n  new: ${added.join(', ') || 'none'}\n  gone: ${gone.join(', ') || 'none'}\n  different size: ${resized.join(', ') || 'none'}\n  more page warnings or errors: ${worse.join(', ') || 'none'}`);
}
