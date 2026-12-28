// How a run reads websites, when what it runs for says (owner, 2026-12-28: "allow it to run based off the pipeline").
//
// A pipeline's description may carry `web: { robots, pace }` (packs/pipelines/main/folder.cjs), set by the AI while
// the pipeline is designed and approved with it by the person. The pack tells the core which run a tool call belongs
// to (`setSource`), and Kea's own readers ask here before they open a page:
//   browser_open, browser_click (logins/browserTools.cjs), read_site (logins/siteAccess.cjs) and the page route of
//   youtube_research (tools/builtin/youtube.cjs).
//   - robots: true   a page the site's robots.txt asks programs not to read isn't opened, and the tool says so
//                    plainly (the same reading of robots.txt as connect/robots.cjs, cached a day per site);
//   - pace: n        at least n seconds between two pages from one site for that pipeline (robots.txt's
//                    Crawl-delay raises it when robots.txt is followed). 0: no pause.
// A run with no rules (a chat, a job, a pipeline that doesn't say) reads as it always has: no check, no pause.
//
// Never a setting, for any run: Kea doesn't solve a "prove you're human" check, doesn't pass as another browser and
// doesn't get around a block. Those stay where they are (keaBrowser.cjs, browserTools.cjs `stops`,
// test/security/noDisguise.test.mjs); nothing here can switch them off.
//
// What Kea can't hold to this: a fetch the engine makes by itself (its own web tool, a script it wrote). The step is
// told the pipeline's choice in its instructions (packs/pipelines/main/run.cjs `webRule`).
'use strict';
const { createLimiter } = require('../connect/limiter.cjs');

let deps = {
  robots: (url) => require('../connect/web.cjs').robotsCheck(url, { allowLocal: process.env.KEA_BROWSER_ALLOW_LOCAL === '1' }),
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms))
};
// (One queue per site, for the whole app: two steps of pipelines that pace don't reach one site at once.)
let pacer = null;
const queue = () => (pacer ||= createLimiter({ minGapMs: 0, now: () => deps.now(), sleep: (ms) => deps.sleep(ms) }));

let source = null;
/** Who says how a chat's run reads websites: fn(chat) → { robots, pace, name? } | null. One at a time (the Pipelines pack). */
const setSource = (fn) => (source = typeof fn === 'function' ? fn : null);

/** The rules of the run a tool call belongs to (`ctx`: the tool's, with its chat), or null. */
function rulesFor(ctx) {
  const chat = String((ctx && (ctx.chat || (ctx.scope && ctx.scope.tab))) || '');
  if (!source || !chat) return null;
  try {
    const r = source(chat);
    if (!r || typeof r !== 'object') return null;
    const pace = Number(r.pace);
    return { robots: r.robots === true, pace: Number.isFinite(pace) && pace > 0 ? Math.min(60, pace) : 0, name: String(r.name || '') };
  } catch {
    return null;
  }
}
const hostOf = (url) => {
  try {
    return new URL(/^https?:\/\//i.test(String(url)) ? String(url) : `https://${url}`).host.toLowerCase();
  } catch {
    return '';
  }
};

/**
 * Before a page is opened for a run: robots.txt when the run follows it, then the site's turn at the run's pace.
 * → '' to go ahead, or the words that say why the page isn't opened (robots.txt). Never throws.
 * `nav: false`: something done in a page that is already open (a click): the pace only.
 */
async function before(ctx, url, { nav = true } = {}) {
  const r = rulesFor(ctx);
  const host = hostOf(url);
  if (!r || !host) return '';
  let delay = 0;
  if (r.robots && nav) {
    let ok = null;
    try {
      ok = await deps.robots(/^https?:\/\//i.test(String(url)) ? String(url) : `https://${url}`);
    } catch {}
    if (ok && !ok.allowed) {
      const where = r.name ? `the pipeline “${r.name}”` : 'this run';
      return ok.down
        ? `${host}’s robots.txt couldn’t be read (the site answered with a server error), and ${where} follows robots.txt, so Kea didn’t open the page. Say so in your result; try it again on a later run.`
        : `${host} asks programs not to read this page (robots.txt: ${ok.rule}), and ${where} follows robots.txt, so Kea didn’t open it. Say so in your result and go on with what can be read; don’t look for another way to the same page.`;
    }
    if (ok && ok.delay) delay = Math.min(60, Number(ok.delay) || 0);
  }
  const gapMs = Math.round(Math.max(r.pace, delay) * 1000);
  if (gapMs > 0) await queue().schedule(host, async () => {}, { gapMs, maxPerRun: Infinity });
  return '';
}

module.exports = { setSource, rulesFor, before, hostOf, _test: { setDeps: (o) => ((deps = { ...deps, ...o }), (pacer = null)) } };
