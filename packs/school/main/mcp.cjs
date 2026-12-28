// The Kea Connector: the tools Claude Code uses during a class scan, served by Kea itself as a small MCP server
// (Streamable HTTP, JSON responses) on this computer only, with a fresh secret token for every run.
// Tools: read pages and files of the class site through Kea's own browser, and report progress and news to Kea.
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const profiles = require('./profiles.cjs');
const browser = require('./browser.cjs');

const PROTOCOL = '2025-06-18';

const TOOLS = [
  {
    name: 'd2l_open',
    description:
      "Open a page of the class site (D2L Brightspace or Canvas: d2l_status says which) in Kea's browser and read it: title, final address, visible text (including Brightspace's components and content frames) and its links. Kea handles signing in. Long pages come in parts: call again with the offset it gives. When a page is mostly a picture (a schedule or due-date table posted as an image), Kea adds its biggest pictures (at most 3) after the text and says so in 'pictures': read them like a scanned page and copy every date, point value and due time exactly as written. A 'known_pages' note tells you when a learned address failed or a front-door page shows something new.",
    inputSchema: { type: 'object', properties: { url: { type: 'string', description: 'Full https address on the class site. Omit for the class site home.' }, offset: { type: 'integer', minimum: 0 } } }
  },
  {
    name: 'page_click',
    description:
      "Click something on the page d2l_open last opened (a tab, 'Next', 'Show more', a folded section, a link inside a lab platform), then read the page it leads to, the same way d2l_open does. Read-only: Kea refuses anything that would hand in, start or change something (Submit, Start Quiz, Save, Check answer, Post, Reply, Upload, Mark complete, Agree) and can't type. 'text' is the visible text or label of what to click; 'nth' picks among several with the same text (1 = first). If nothing matches, the error lists what can be clicked.",
    inputSchema: { type: 'object', properties: { text: { type: 'string', maxLength: 120 }, nth: { type: 'integer', minimum: 1, maximum: 20 } }, required: ['text'] }
  },
  {
    name: 'd2l_fetch',
    description:
      "GET an address with the class site's signed-in session and return the response text (D2L's REST API under /d2l/api/..., or Canvas's under /api/v1/...; JSON, HTML or text files). JSON comes trimmed: rich text as plain text with links as [text](address), relative links made absolute, and empty or false fields left out. Long answers come in parts: call again with the offset it gives.",
    inputSchema: { type: 'object', properties: { url: { type: 'string' }, offset: { type: 'integer', minimum: 0 } }, required: ['url'] }
  },
  {
    name: 'd2l_download',
    description: "Save a file from the class site (a syllabus PDF, a handout, a .docx) into this workspace, under data/downloads/. 'path' is relative to data/downloads, e.g. 'BIO101/syllabus.pdf'. Returns where it was saved; for a PDF, .docx or .pptx (lecture slides) also the path of its extracted text (read that, never the file itself) and images of any pages that have no text.",
    inputSchema: { type: 'object', properties: { url: { type: 'string' }, path: { type: 'string' } }, required: ['url', 'path'] }
  },
  {
    name: 'd2l_status',
    description: "Whether a class site is set up in Kea, which platform it is ('d2l' or 'canvas'), and whether Kea is signed in to it right now.",
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'kea_progress',
    description: 'Tell the user, in one short plain sentence, what the scan is doing now (shown quietly in Kea), e.g. "Reading BIO101\'s Week 9 module".',
    inputSchema: { type: 'object', properties: { message: { type: 'string', maxLength: 200 }, percent: { type: 'number', minimum: 0, maximum: 100, description: 'Roughly how far through the whole task you are (fills the progress bar), e.g. 40 after 2 of 5 modules.' } }, required: ['message'] }
  },
  {
    name: 'kea_notify',
    description:
      "Send the student ONE message about ONE thing, shown in Kea's Inbox (colored by kind) and as a notification. Never a daily summary or a list of unrelated things: send one message per thing. Announcements, the class site's grades, feedback and messages reach the Inbox from Kea itself, so never send those. 'course' is the course code. Keep 'body' short plain text with no addresses in it: put each link in 'links' (shown as buttons).",
    inputSchema: {
      type: 'object',
      properties: {
        course: { type: 'string' },
        kind: { type: 'string', enum: ['needs_you', 'attention', 'missed', 'grade', 'feedback', 'message', 'update'], description: "needs_you: something only the student can do or decide. attention: a warning (a zero, a major test under 60%, a steep drop), once. missed: work past due and not handed in (say whether it's still open). grade/feedback: only from outside platforms (e.g. ALEKS) that the class site doesn't show. message/update: anything else worth knowing." },
        title: { type: 'string', maxLength: 120, description: 'What happened, e.g. "Exam 2 graded: 56%" or "Discussion 3 reply missed (still open)".' },
        body: { type: 'string', maxLength: 1500 },
        links: { type: 'array', maxItems: 4, items: { type: 'object', properties: { label: { type: 'string', maxLength: 40, description: 'Button text, e.g. "Open feedback", "Submit", "Open discussion".' }, url: { type: 'string' } }, required: ['label', 'url'] } }
      },
      required: ['title', 'kind']
    }
  }
];

/**
 * Start a server for one run. `hooks.progress(message)` and `hooks.notify({course, title, body})` report to Kea.
 * Resolves to { url, token, close() }.
 */
// Where a scan may go with the student's signed-in browser. Course pages can carry instructions planted by anyone who
// can post in a class, so an address is only followed when it's the class site (or its school), a known school
// platform, or an address the class site itself links to (from Kea's own reading of the course content). Never a
// file on this computer, and never anywhere else, so nothing can be sent out through a crafted address.
const PLATFORMS = /(^|\.)(aleks\.com|mheducation\.com|mcgraw-hill\.com|pearson\.com|pearsoned\.com|pearsoncmg\.com|mylabmastering\.com|masteringchemistry\.com|cengage\.com|webassign\.net|cengagenow\.com|holscience\.com|scienceinteractive\.com|macmillanlearning\.com|achieve\.macmillanlearning\.com|wiley\.com|wileyplus\.com|zybooks\.com|perusall\.com|instructure\.com|brightspace\.com|d2l\.com|desire2learn\.com|openstax\.org|libretexts\.org|simplesyllabus\.com|kaltura\.com|panopto\.com|youtube\.com|vimeo\.com|turnitin\.com|respondus\.com|labster\.com|knewton\.com|hawkeslearning\.com|chegg\.com|youtu\.be|yuja\.com|evaluationkit\.com|castlebranch\.com|readspeaker\.com)$/i;
/**
 * The school's own registrable domain for a host ("d2l.school.edu" → "school.edu", "learn.ox.ac.uk" → "ox.ac.uk"), from
 * the Public Suffix List (tldts, which Kea already ships with its ad blocker), never "the last two labels" (which makes
 * "ac.uk" a school). '' for an address, a bare suffix or anything it can't tell.
 */
function schoolDomain(host) {
  try {
    return require('tldts-experimental').getDomain(String(host || ''), { allowPrivateDomains: true }) || '';
  } catch {
    return '';
  }
}

// Links the teacher put in the class: the course content, assignment folders, quizzes and the calendar, as Kea's own
// pre-check saved them. Never discussions or news, which classmates can write into. Only these exact addresses are
// opened on a host that's allowed for no other reason, so nothing can be added to one (a query string carrying what
// the scan read).
const TEACHER_AREAS = /-(content|dropbox|quizzes|calendar)\.json$/;
const exact = (u) => {
  const x = new URL(u);
  x.hash = '';
  return x.href;
};
let linked = { at: 0, urls: new Set() };
function linkedUrls() {
  if (Date.now() - linked.at < 5 * 60e3) return linked.urls;
  const urls = new Set();
  const add = (s) => {
    for (const m of String(s).matchAll(/https:\/\/[^\s"'<>()[\]{}\\|^`]+/gi)) {
      const raw = m[0].replace(/&amp;/gi, '&').replace(/[.,;:!?]+$/, '');
      try {
        urls.add(exact(raw));
      } catch {}
    }
  };
  const walk = (v, depth = 0) => {
    if (depth > 40 || urls.size > 20000) return;
    if (typeof v === 'string') add(v);
    else if (Array.isArray(v)) for (const x of v) walk(x, depth + 1);
    else if (v && typeof v === 'object') for (const x of Object.values(v)) walk(x, depth + 1);
  };
  try {
    const dir = path.join(profiles.paths().workspace, 'data', 'digests', 'kea-precheck');
    const days = fs.readdirSync(dir).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().slice(-3);
    for (const d of days)
      for (const f of fs.readdirSync(path.join(dir, d)).filter((f) => TEACHER_AREAS.test(f))) {
        try {
          walk(JSON.parse(fs.readFileSync(path.join(dir, d, f), 'utf8')));
        } catch {}
      }
  } catch {}
  linked = { at: Date.now(), urls };
  return urls;
}
/**
 * Where a picture on a class page may be fetched from (with the class site's session): the class site itself, its
 * school's own hosts, or a class site's file server. Never a platform or anywhere else.
 */
function pictureSource(src) {
  if (/^data:image\//i.test(String(src || ''))) return true;
  let u;
  try {
    u = new URL(String(src || ''));
  } catch {
    return false;
  }
  if (u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase();
  let home = '';
  try {
    home = new URL(browser.schoolInfo().home).hostname.toLowerCase();
  } catch {}
  if (!home) return false;
  const school = schoolDomain(home);
  return host === home || (!!school && (host === school || host.endsWith(`.${school}`))) || FILE_SERVERS.test(host);
}
const picturesOn = () => {
  try {
    return require('../../../electron/core/packs/api.cjs').settings.get('scholar.pagePictures', true) !== false;
  } catch {
    return true;
  }
};
const addressesOn = () => {
  try {
    return require('../../../electron/core/packs/api.cjs').settings.get('scholar.addressMap', true) !== false;
  } catch {
    return true;
  }
};

function allowedUrl(url) {
  let u;
  try {
    u = new URL(String(url || ''), browser.schoolInfo().home || undefined);
  } catch {
    throw new Error('That isn’t a web address.');
  }
  if (u.protocol !== 'https:') throw new Error('Only https pages on the class site or its linked school platforms can be opened.');
  // Never an address that starts or continues a quiz attempt (attemptGuard.cjs): a scan reads submitted attempts only.
  require('./attemptGuard.cjs').check(u.href);
  const host = u.hostname.toLowerCase();
  const home = (() => {
    try {
      return new URL(browser.schoolInfo().home).hostname.toLowerCase();
    } catch {
      return '';
    }
  })();
  const school = schoolDomain(home);
  if (host === home || (school && (host === school || host.endsWith(`.${school}`))) || PLATFORMS.test(host)) return u.href;
  if (linkedUrls().has(exact(u.href))) return u.href;
  throw new Error(`${host} isn't the class site or a platform the class links to (or that exact address isn't one the teacher linked), so it can't be opened here.`);
}

// The file servers class sites hand their own files out from (Canvas's): a scan's own fetch may be redirected there, but
// never asked to go there itself.
const FILE_SERVERS = /(^|\.)(inscloudgate\.net|canvas-user-content\.com)$|^instructure-uploads\.s3\.amazonaws\.com$/i;
/**
 * Whether a redirect a scan's fetch was given may be followed: an address a scan may read, a class site's file server,
 * or the same site it's already on (a link's "www." or its trailing slash). So an open redirect on an allowed host can
 * neither read another site nor carry what the scan read to one.
 */
function allowedHop(next, from) {
  if (!browser.publicHttps(next)) return false;
  try {
    allowedUrl(next);
    return true;
  } catch {}
  const host = new URL(next).hostname.toLowerCase();
  if (FILE_SERVERS.test(host)) return true;
  try {
    const site = schoolDomain(host);
    return !!site && site === schoolDomain(new URL(from).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Runs one of Kea's tools for Claude (the agent run's MCP server, and direct runs that offer the same tools: Kea 0.117,
 * assignment guides on Kea's AI). `hooks`: { progress, notify, docText }.
 */
async function callTool(name, a = {}, hooks = {}) {
    // (Pictures on pages that are mostly a picture: only for a caller that can show them, hooks.pictures.)
    const pics = hooks.pictures && picturesOn() ? { pictures: { mayFetch: pictureSource, allowHop: allowedHop } } : {};
    switch (name) {
      case 'd2l_open':
        return browser.open(allowedUrl(a.url), a.offset || 0, pics);
      case 'page_click':
        return browser.click(
          String(a.text || ''),
          a.nth || 1,
          (url) => {
            try {
              return !!allowedUrl(url);
            } catch {
              return false;
            }
          },
          pics
        );
      case 'd2l_fetch':
        return browser.fetchText(allowedUrl(a.url), a.offset || 0, false, allowedHop);
      case 'd2l_download': {
        const saved = await browser.download(allowedUrl(a.url), a.path, allowedHop);
        // PDFs and Word files come with their text, so the file itself never has to be read as page pictures.
        if (/\.(pdf|docx|pptx)$/i.test(saved.saved) && hooks.docText) {
          try {
            const t = await hooks.docText(saved.saved);
            if (t) {
              saved.text_file = t.text_file;
              saved.pages = t.pages;
              saved.chars = t.chars;
              saved.read = `Read ${t.text_file} for this file's text (PDFs can't be read directly).`;
              if (t.pages_without_text?.length) saved.pages_without_text = t.pages_without_text;
            }
          } catch {}
        }
        return saved;
      }
      case 'd2l_status':
        return browser.status();
      case 'kea_progress':
        hooks.progress?.(String(a.message || '').slice(0, 200), Number(a.percent));
        return { ok: true };
      case 'kea_notify': {
        // An outside platform's own sign-in page doesn't work on its own: send the student through the class's link.
        const platformLink = (code, l) => {
          if (!code || !/\/(login|signin|sign-in|log-in)\b|^https?:\/\/[^/]+\/?$/i.test(l.url)) return l;
          const own = require('./precheck.cjs').classLaunch(code, l.url);
          return own ? { label: l.label, url: own.url } : l;
        };
        hooks.notify?.({
          course: a.course || '',
          kind: ['needs_you', 'attention', 'missed', 'grade', 'feedback', 'message', 'update'].includes(a.kind) ? a.kind : 'update',
          title: String(a.title || '').slice(0, 120),
          body: String(a.body || '').slice(0, 1500),
          links: (Array.isArray(a.links) ? a.links : []).filter((l) => l && /^https?:\/\//i.test(l.url)).slice(0, 4).map((l) => platformLink(a.course, { label: String(l.label || 'Open').slice(0, 40), url: String(l.url) }))
        });
        return { ok: true };
      }
      default:
        throw new Error(`Unknown tool: ${name}`);
    }
}

/** A tool's answer as MCP content: its JSON as text, then any pictures it carries as image blocks. */
function toContent(out) {
  if (out && typeof out === 'object' && Array.isArray(out.__pictures)) {
    const { __pictures, ...rest } = out;
    return [{ type: 'text', text: JSON.stringify(rest, null, 1) }, ...__pictures.filter((p) => p && p.data).map((p) => ({ type: 'image', data: p.data, mimeType: p.mimeType || 'image/jpeg' }))];
  }
  return [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out, null, 1) }];
}
/** The same for Kea's direct runs (direct.cjs): Anthropic API content blocks ({ __content }), or the answer as it was. */
function forDirect(out) {
  if (!out || typeof out !== 'object' || !Array.isArray(out.__pictures)) return out;
  const { __pictures, ...rest } = out;
  if (!__pictures.length) return rest;
  return { __content: [{ type: 'text', text: JSON.stringify(rest) }, ...__pictures.map((p) => ({ type: 'image', source: { type: 'base64', media_type: p.mimeType || 'image/jpeg', data: p.data } }))] };
}

/**
 * One run's tool calls, with the address map (addressMap.cjs) learning from every page d2l_open and page_click read:
 * a known address that fails is dropped and the AI told to click through; a front door with something new says what.
 * Not in a worker copy (its reads are someone else's class), nor with Settings → Classes and study → Advanced off.
 */
function runCalls(hooks = {}, learn = null) {
  const h = { ...hooks, pictures: true };
  return async (name, a = {}) => {
    if (!learn || (name !== 'd2l_open' && name !== 'page_click')) return callTool(name, a, h);
    let out;
    try {
      out = await callTool(name, a, h);
    } catch (err) {
      const n = name === 'd2l_open' && a.url ? learn.failed(String(a.url), err) : '';
      if (n) throw new Error(`${String(err?.message || err)}\n\n${n}`);
      throw err;
    }
    if (out && typeof out === 'object' && !a.offset) {
      try {
        const page = { url: out.url, title: out.title, text: out.text, links: out.links, signIn: !!out.needs_sign_in || /\/d2l\/login|\/login\b/i.test(String(out.url || '')) };
        const n = learn.read(name === 'd2l_open' ? String(a.url || '') : '', page, name === 'page_click' ? { click: String(a.text || '') } : {});
        if (n) out.known_pages = n;
      } catch {}
    }
    return out;
  };
}
const learnerFor = () => {
  try {
    if (process.env.KEA_WORKER_JOB || require('./remote.cjs').active() || !addressesOn()) return null;
    const home = browser.schoolInfo().home;
    return home ? require('../../../electron/core/packs/api.cjs').addressMap.scholarSession(home) : null;
  } catch {
    return null;
  }
};

/**
 * One run's tool calls without the server (Kea 0.186: a scan on another AI of the person's own, ownAgent.cjs, runs in
 * this process). The same calls, checks and address learning as the server's, on the class site of the run that asked.
 */
function inProcess(hooks) {
  const call = runCalls(hooks, learnerFor());
  const site = profiles.active();
  return (name, a = {}) => profiles.within(site, () => call(name, a));
}

function start(hooks) {
  const token = crypto.randomBytes(24).toString('hex');
  const call = runCalls(hooks, learnerFor());

  const handle = async (msg) => {
    const { id, method, params } = msg || {};
    if (id === undefined || id === null) return null; // a notification: nothing to answer
    const ok = (result) => ({ jsonrpc: '2.0', id, result });
    try {
      if (method === 'initialize') return ok({ protocolVersion: params?.protocolVersion || PROTOCOL, capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'kea', version: '1.0.0' } });
      if (method === 'ping') return ok({});
      if (method === 'tools/list') return ok({ tools: TOOLS });
      if (method === 'tools/call') {
        try {
          const out = await call(params?.name, params?.arguments || {});
          return ok({ content: toContent(out) });
        } catch (err) {
          return ok({ content: [{ type: 'text', text: String(err?.message || err) }], isError: true });
        }
      }
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
    } catch (err) {
      return { jsonrpc: '2.0', id, error: { code: -32603, message: String(err?.message || err) } };
    }
  };

  // (Claude's calls work on the class site of the run that started this connection.)
  const site = profiles.active();
  const server = http.createServer((req, res) => profiles.within(site, () => {
    if (req.headers.authorization !== `Bearer ${token}`) return res.writeHead(401).end();
    if (req.method !== 'POST') return res.writeHead(405, { Allow: 'POST' }).end();
    let body = '';
    req.on('data', (c) => {
      body += c;
      if (body.length > 4e6) req.destroy();
    });
    req.on('end', async () => {
      let msg;
      try {
        msg = JSON.parse(body);
      } catch {
        return res.writeHead(400).end();
      }
      const batch = Array.isArray(msg);
      const answers = (await Promise.all((batch ? msg : [msg]).map(handle))).filter(Boolean);
      if (!answers.length) return res.writeHead(202).end();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(batch ? answers : answers[0]));
    });
  }));

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ url: `http://127.0.0.1:${port}/mcp`, token, close: () => server.close() });
    });
  });
}

module.exports = { start, inProcess, callTool, runCalls, toContent, forDirect, TOOLS, allowedUrl, allowedHop, pictureSource, schoolDomain, _test: { linkedUrls, reset: () => (linked = { at: 0, urls: new Set() }) } };
