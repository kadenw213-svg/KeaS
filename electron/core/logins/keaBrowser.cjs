// The Kea browser: the AI opens the sites a task needs and works in them, in hidden tabs, signed in as the person
// (docs/contracts/stage15.md). The owner (2026-12-20): "if I ask it to go do something it should be able to start an
// agentic window and log in automatically with passwords you give it".
// - One signed-in profile (`persist:kea-browser`): sign in to a site once and every task, chat, pipeline and
//   unattended run uses it, on every engine. Ads and trackers are blocked in it (adblock.cjs).
// - Tabs are hidden windows, at most MAX_TABS. Reading and clicking happen out of sight. A page that doesn't load or
//   stops answering is refreshed once before anything is said. A page is read once it holds still (`settle`), and a
//   hidden tab plays no video or sound (`quietTab`).
// - Reading when asked (owner, 2026-12-28): any page the person asks for is opened and read. `scroll` loads what a
//   page loads as it is scrolled, `read` with `links` gives the addresses on it, a feed reads as its items. What the
//   site answered goes with every read (`watchLoads`): a refusal is said, never passed off as a blank page. Kea
//   solves no check, wears no disguise (the `noDisguise` tests) and gets around no block.
// - Saved sign-ins (the password store, vault.cjs): a sign-in the person types in one of these windows is kept once it
//   has worked (browserPreload.cjs), and so is the password Kea makes for an account it opens for them. Kea fills them
//   into that site's sign-in boxes itself, only on that site; the AI never sees the password, and no box the page
//   shows ever gets read back. Password boxes are never filled by the AI's own typing.
// - Two-step codes (verify): Kea types them itself. An account Kea made has its authenticator's secret in the store
//   (totp.cjs); for an account the person made, Kea takes the code or the confirmation link from their connected
//   email (mailCodes.cjs). A code is used once and never reaches the AI: what a page shows of one is hidden in every
//   read.
// - Handing over (handOver): only for what Kea can't do: a "prove you're human" check, the password of an account
//   Kea doesn't know yet (asked once, then kept), and a code when no mailbox is connected. The window comes up with
//   that one thing outlined and Kea's line at the bottom saying what it is; Kea watches for it to be done and carries on.
// - Acting (owner, 2026-12-24): Kea clicks, types and submits on its own for what the person asked for or approved.
//   Deleting something big that can't be brought back (an account, a repository, a whole folder) asks the person once.
// - Paying (owner, 2026-12-25): only after the person approved that one purchase in Kea (checkout.cjs). A click that
//   pays is refused to an AI (`acts()` says which clicks pay); Kea's own code fills the saved card and presses the
//   pay button, after the Approve. The card is never read back from a page.
// - Nothing on a local network or this PC, no downloads, no camera or other permissions. Pop-ups open as new tabs.
// - The person's own pages (Stage 17, docs/contracts/stage17.md): a window Kea shows that isn't one of these tabs
//   (a class-site page, the school library) is taken in as a tab (`adopt`), so the same tools read it and work in
//   it. It stays theirs: Kea never reloads it, loads another address into it, signs in there or closes it, and a
//   click there that hands in, sends or deletes asks them first (`handsIn`). `front()` is the page the person has
//   in front of them, which is what a chat means by "this page" (frontPage.cjs).
// Settings asks over 'keaBrowser:op' (the saved sign-ins, the sync, the import); the AI's tools are browserTools.cjs.
// The page scripts are pure strings, tested in test/browser/keaBrowser.test.mjs.
'use strict';

const PART = 'persist:kea-browser';
const MAX_TABS = 6;
// (Screenshot runs test against a site on this PC; real use never reaches local addresses.)
const allowLocal = () => process.env.KEA_BROWSER_ALLOW_LOCAL === '1';
const TEXT_MAX = 12000;
const CONTROLS_MAX = 120;
const LINKS_MAX = 150;
// A page that shows less text than this while it has a lot of elements has not drawn what it is for yet (`drawing`).
const THIN_TEXT = 400;
const FULL_MAX = 2_000_000;
// How long a page is waited on until it holds still (pageGuard.settle, `quiet`): after it opens, and after a click.
const OPEN_SETTLE_MS = 10_000;
const ACT_SETTLE_MS = 5_000;

// ---------- The page scripts (run in the page's main frame) ----------
const VIS = `const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };`;
const NAME = `const name = (e) => (e.getAttribute('aria-label') || (e.labels && e.labels[0] && e.labels[0].innerText) || e.innerText || (e.type !== 'password' && !e.hasAttribute('data-kea-card') ? e.value : '') || e.title || e.placeholder || e.name || e.id || '').replace(/\\s+/g, ' ').trim().slice(0, 80);`;
const CONTROLS = `[...document.querySelectorAll('a[href],button,input:not([type=hidden]),select,textarea,[role=button],[role=link],[role=checkbox],[role=tab],[role=menuitem],summary,[contenteditable=true]')].filter(vis)`;
// A control whose name says it pays, buys or subscribes (`acts()`; the page's own pay button in PAGE.checkout).
const PAYS = /\b(pay|buy|purchase|place (my |your |the )?order|order now|check ?out|subscribe|subscription|donate|add (a |your )?(card|payment)|start (my |your )?(paid|pro|premium)|upgrade( to| now|$)|complete (purchase|order)|confirm (purchase|payment|order)|transfer|withdraw|renew|^book$|book (now|it|this)|(complete|confirm|finish|make) (my |your |the |a )?(booking|reservation)|reserve|top[- ]?up|add (funds|money|credits?)|send money|bid|tip|membership|trial|premium|go pro)\b/i;
// (A name that starts by saying it does something else: "Cancel subscription", "Manage membership", "Skip trial".)
const NOT_PAYS = /^(cancel|manage|view|see|end|stop|pause|compare|learn|about|skip|no,? thanks|maybe later|not now|decline|leave|back|close)\b/i;
const PAYS_SOURCE = String(PAYS);
const NOT_PAYS_SOURCE = String(NOT_PAYS);
// The boxes a checkout has for a card, by what the page says they are (autocomplete first, then their names). Runs
// in a page; gives the elements by kind and never reads what is in one.
const CARD_FIND = `
  const sig = (e) => [e.name, e.id, e.placeholder, e.getAttribute('aria-label'), e.labels && e.labels[0] && e.labels[0].innerText].join(' ').toLowerCase();
  const find = () => {
    const boxes = [...document.querySelectorAll('input, select')].filter(vis).filter((e) => !/^(hidden|checkbox|radio|submit|button|file|image|reset)$/.test(e.type || 'text'));
    const by = (ac, re, not) => boxes.find((e) => ac.includes(String(e.autocomplete || '').toLowerCase().split(' ').pop())) || boxes.find((e) => e.type !== 'password' && re.test(sig(e)) && !(not && not.test(sig(e)))) || null;
    const out = {};
    const put = (k, el) => { if (el && !Object.values(out).includes(el)) out[k] = el; };
    put('number', by(['cc-number'], /card.?(number|no\\b|num)|cc.?num|cardnumber|ccnumber/));
    put('cvc', boxes.find((e) => String(e.autocomplete || '').toLowerCase() === 'cc-csc') || boxes.find((e) => /cvc|cvv|csc|security.?code|card.?code/.test(sig(e))) || null);
    put('expMonth', by(['cc-exp-month'], /exp.{0,12}month|\\bmonth\\b/));
    put('expYear', by(['cc-exp-year'], /exp.{0,12}year|\\byear\\b/));
    put('exp', by(['cc-exp'], /exp|mm ?\\/ ?yy/, /month|year/));
    put('name', by(['cc-name'], /name.?on.?card|card.?holder|cc.?name|cardname/));
    if (!out.number) return out;
    put('line1', by(['address-line1', 'street-address'], /address.?(line)?.?1|street|billing.?address|^address|\\baddress\\b/, /line.?2|address.?2|email/));
    put('line2', by(['address-line2'], /address.?(line)?.?2|apartment|suite|unit/));
    put('city', by(['address-level2'], /\\bcity\\b|town/));
    put('region', by(['address-level1'], /\\bstate\\b|province|region|county/));
    put('postal', by(['postal-code'], /zip|postal|post.?code/));
    put('country', by(['country', 'country-name'], /country/));
    return out;
  };`;
// A “prove you’re human” check, and whether it is what the page is (`wall`: the content is behind it) or a box on a
// page that reads normally (a sign-up form's). A check that isn't showing stops nothing and is not one: the badge a
// site keeps in a corner, a frame with no size, a check that only runs when a form is sent. (2026-12-28: an ordinary
// forum page was called a check for the hidden frame it carries.) Needs `vis` and the page's `text`.
const CHECK = `
    const checkFrame = (x) => /recaptcha|hcaptcha|challenges\\.cloudflare\\.com|turnstile|arkoselabs|funcaptcha|captcha-delivery\\.com|px-captcha/.test(x.src || '') && !/[?&]size=invisible/.test(x.src || '');
    const shows = (e) => { if (!vis(e) || e.closest('.grecaptcha-badge')) return false; const r = e.getBoundingClientRect(); return r.width >= 100 && r.height >= 40; };
    const checkBox = [...document.querySelectorAll('iframe')].some((x) => checkFrame(x) && shows(x)) || [...document.querySelectorAll('.g-recaptcha, .h-captcha, .cf-turnstile, #px-captcha')].some((e) => !/^(BUTTON|INPUT)$/.test(e.tagName) && e.getAttribute('data-size') !== 'invisible' && shows(e));
    const wall = /just a moment|attention required|verify you are human|are you a robot/.test((document.title || '').toLowerCase()) || !!document.querySelector('#challenge-form') || (checkBox && text.trim().length < 600);
    const captcha = wall || checkBox;`;
const PAGE = {
  /** The page as the AI sees it: its text and its numbered controls (the numbers click and type), and what stops it. */
  read: (offset = 0) => `(() => {
    ${VIS} ${NAME}
    const els = ${CONTROLS}.slice(0, ${CONTROLS_MAX});
    window.__keaEls = els;
    const controls = els.map((e, i) => {
      const tag = e.tagName.toLowerCase();
      const kind = tag === 'input' ? 'input:' + (e.type || 'text') : tag === 'a' ? 'link' : tag === 'select' ? 'choice' : tag === 'textarea' ? 'textbox' : e.isContentEditable ? 'textbox' : 'button';
      const extra = e.hasAttribute('data-kea-card') ? '' : tag === 'select' ? ' [' + [...e.options].slice(0, 12).map((o) => o.text.trim()).join(' | ') + ']' : (e.type === 'checkbox' || e.type === 'radio') ? (e.checked ? ' [checked]' : ' [not checked]') : (tag === 'input' || tag === 'textarea') && e.type !== 'password' && e.value ? ' = "' + String(e.value).slice(0, 60) + '"' : '';
      return { n: i + 1, kind, name: name(e) + extra };
    }).filter((c) => c.name || c.kind.startsWith('input'));
    const text = (document.body ? document.body.innerText : '').replace(/\\n{3,}/g, '\\n\\n');
    const userBox = [...document.querySelectorAll('input[autocomplete=username], input[type=email], input[name=identifier], input[name*=login i]')].some(vis);
    const pw = [...document.querySelectorAll('input[type=password]')].some(vis) || (userBox && /sign.?in|log.?in|login/i.test((document.title || '') + ' ' + [...document.querySelectorAll('h1,h2,button')].map((e) => e.innerText).join(' ')));
    const code = [...document.querySelectorAll('input[autocomplete=one-time-code], input[name*=otp i], input[id*=otp i], input[name*=code i][inputmode=numeric]')].some(vis);
    ${CHECK}
    return { start: ${Number(offset) || 0}, url: location.href, title: document.title, text: text.slice(${Number(offset) || 0}, ${Number(offset) || 0} + ${TEXT_MAX}), more: Math.max(0, text.length - ${Number(offset) || 0} - ${TEXT_MAX}), total: text.length, kind: document.contentType || '', drawing: text.trim().length < ${THIN_TEXT} && document.getElementsByTagName('*').length > 150, controls, signIn: pw, code, captcha, wall };
  })()`,
  /** All of the page's text, as a read gives it (what a scroll or a click added is found by comparing two of these). */
  text: () => `(() => (document.body ? document.body.innerText : '').replace(/\\n{3,}/g, '\\n\\n').slice(0, ${FULL_MAX}))()`,
  /**
   * The page's links with their addresses: every link that is showing, open shadow roots included, one line per
   * address (the longest name it has on the page). `match`: only links whose name or address has these words in it.
   * → { url, title, links: [{ name, href }], total }.
   */
  links: (match = '') => `(() => {
    ${VIS}
    const want = ${JSON.stringify(String(match || '').toLowerCase().trim())};
    const all = [];
    const walk = (root, depth) => {
      for (const a of root.querySelectorAll('a[href]')) all.push(a);
      if (depth < 4) for (const e of root.querySelectorAll('*')) if (e.shadowRoot) walk(e.shadowRoot, depth + 1);
    };
    walk(document, 0);
    const by = new Map();
    for (const a of all) {
      const href = String(a.href || '');
      if (!/^https?:/i.test(href) || !vis(a)) continue;
      const img = a.querySelector('img[alt]');
      const name = (a.innerText || a.getAttribute('aria-label') || a.title || (img && img.alt) || '').replace(/\\s+/g, ' ').trim().slice(0, 140);
      if (want && !href.toLowerCase().includes(want) && !name.toLowerCase().includes(want)) continue;
      const had = by.get(href);
      if (!had) by.set(href, { name, href });
      else if (name.length > had.name.length) had.name = name;
    }
    const links = [...by.values()];
    return { url: location.href, title: document.title, links: links.slice(0, ${LINKS_MAX}), total: links.length };
  })()`,
  /**
   * Scroll to the end of what the page has loaded, so a page that loads more as it is scrolled loads more: the page
   * itself, or the part of it that scrolls (a feed in a box of its own). → { ok, moved, height }.
   */
  scrollDown: () => `(() => {
    ${VIS}
    const page = document.scrollingElement || document.documentElement;
    const room = (e) => e.scrollHeight - e.clientHeight;
    let box = page;
    if (room(page) < 40) {
      const boxes = [...document.querySelectorAll('main, section, div, ul, [role=feed], [role=main]')].filter((e) => room(e) > 40 && /auto|scroll/.test(getComputedStyle(e).overflowY) && vis(e));
      boxes.sort((a, b) => b.clientHeight * b.clientWidth - a.clientHeight * a.clientWidth);
      if (boxes[0]) box = boxes[0];
    }
    const from = box.scrollTop;
    box.scrollTo(0, box.scrollHeight);
    // (A page that waits for the wheel or a scroll event before it loads more hears one.)
    (box === page ? window : box).dispatchEvent(new Event('scroll', { bubbles: true }));
    return { ok: true, moved: box.scrollTop - from > 2, height: box.scrollHeight };
  })()`,
  /** The page's own text file, for a page that is one (a feed, an XML file): what the site sent, not the viewer's drawing of it. */
  source: () => `fetch(location.href, { credentials: 'include' }).then((r) => r.text()).then((s) => s.slice(0, 3000000))`,
  /** The control numbered n in the last read, or one whose name matches the text. */
  find: (target) => `
    ${VIS} ${NAME}
    const want = ${JSON.stringify(target)};
    let el = null;
    if (typeof want === 'number') el = (window.__keaEls || [])[want - 1] || null;
    else {
      const w = String(want).toLowerCase().trim();
      const all = ${CONTROLS};
      el = all.find((e) => name(e).toLowerCase() === w) || all.find((e) => name(e).toLowerCase().includes(w)) || null;
    }
    if (el && !document.contains(el)) el = null;`,
  /** What a control is, before acting on it (`acts()` reads it: a click that pays, or deletes something big). */
  describe: (target) => `(() => { ${PAGE.find(target)}
    if (!el) return { ok: false };
    const form = el.form || el.closest('form');
    const search = el.type === 'search' || !!(form && form.getAttribute('role') === 'search') || /search|query|^q$/i.test([el.name, el.id, el.placeholder, el.getAttribute('aria-label')].join(' '));
    // (The button Enter in this box would press: the form's own.)
    const sends = form ? form.querySelector('button[type=submit], input[type=submit], button:not([type])') : null;
    // (Whether its form is the one the card goes into: card boxes of its own, or a frame, where a payment provider keeps them.)
    const cardForm = !!(form && form.querySelector('input[autocomplete^=cc-], input[name*=card i], input[id*=card i], iframe'));
    return { ok: true, cardForm, role: el.getAttribute('role') || '', sends: sends ? name(sends) : '', name: name(el), tag: el.tagName.toLowerCase(), href: el.tagName === 'A' && /^https?:/i.test(el.href || '') && !el.closest('form') ? el.href : '', type: el.type || '', search, inForm: !!form, get: !!(form && String(form.getAttribute('method') || 'get').toLowerCase() === 'get'), submits: !!(form && (el.type === 'submit' || (el.tagName === 'BUTTON' && (!el.type || el.type === 'submit')))) };
  })()`,
  click: (target) => `(() => { ${PAGE.find(target)}
    if (!el) return { ok: false };
    el.scrollIntoView({ block: 'center' });
    if (el.tagName === 'SELECT') { el.focus(); return { ok: true, name: name(el), note: 'select' }; }
    el.click();
    return { ok: true, name: name(el) };
  })()`,
  /** Type into a box (never a password or file box); for a choice list, pick the option with that text. */
  type: (target, value, enter) => `(() => { ${PAGE.find(target)}
    if (!el) return { ok: false };
    if (el.type === 'password' || el.type === 'file') return { ok: false, refused: true };
    el.scrollIntoView({ block: 'center' }); el.focus();
    const v = ${JSON.stringify(String(value))};
    if (el.tagName === 'SELECT') {
      const o = [...el.options].find((o) => o.text.trim().toLowerCase() === v.toLowerCase()) || [...el.options].find((o) => o.text.toLowerCase().includes(v.toLowerCase()));
      if (!o) return { ok: false, options: [...el.options].map((o) => o.text.trim()).slice(0, 20) };
      el.value = o.value;
    } else if (el.isContentEditable) {
      el.textContent = v;
    } else {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
    }
    el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
    if (${enter ? 'true' : 'false'}) {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
      const form = el.form || el.closest('form');
      if (form) { if (form.requestSubmit) form.requestSubmit(); else form.submit(); }
    }
    return { ok: true, name: name(el) };
  })()`,
  /**
   * A saved sign-in filled in by Kea (the values never come back): the user name box and the password box that are
   * showing, then the page's own Next or Sign in button. Returns which it filled, so a two-page sign-in goes on.
   */
  signIn: (user, pass) => `(() => {
    ${VIS}
    const set = (el, v) => { el.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
    const inputs = [...document.querySelectorAll('input')].filter(vis);
    const pw = inputs.find((e) => e.type === 'password');
    const userBox = inputs.find((e) => /^(email|text|tel)$/.test(e.type || 'text') && /user|email|login|account|identifier|phone|name/i.test([e.autocomplete, e.name, e.id, e.placeholder, e.getAttribute('aria-label')].join(' ')));
    let filled = [];
    if (userBox && !userBox.value) { set(userBox, ${JSON.stringify(String(user))}); filled.push('user'); }
    else if (userBox) filled.push('user-already');
    if (pw) { set(pw, ${JSON.stringify(String(pass))}); filled.push('password'); }
    if (!filled.length) return { ok: false };
    const form = (pw || userBox).form || (pw || userBox).closest('form');
    const btns = [...(form || document).querySelectorAll('button, input[type=submit], [role=button]')].filter(vis);
    const words = (e) => (e.innerText || e.value || e.getAttribute('aria-label') || '').toLowerCase();
    const btn = btns.find((e) => /^(sign in|log in|login|next|continue|submit)$/.test(words(e).trim())) || btns.find((e) => /sign in|log in|next|continue/.test(words(e))) || btns.find((e) => e.type === 'submit');
    if (btn) btn.click(); else if (form && form.requestSubmit) form.requestSubmit();
    return { ok: true, filled, pressed: !!btn };
  })()`,
  /**
   * A new account's boxes filled in by Kea (the password never comes back): the email or user name box when it is
   * empty, and every password box showing (the password and its "again"). The page's own button is left to press.
   */
  signUp: (user, pass) => `(() => {
    ${VIS}
    const set = (el, v) => { el.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
    const inputs = [...document.querySelectorAll('input')].filter(vis);
    const pws = inputs.filter((e) => e.type === 'password');
    if (!pws.length) return { ok: false };
    const userBox = inputs.find((e) => e.type === 'email') || inputs.find((e) => /^(text|tel)$/.test(e.type || 'text') && /user|email|login|account|identifier/i.test([e.autocomplete, e.name, e.id, e.placeholder, e.getAttribute('aria-label')].join(' ')));
    const filled = [];
    if (userBox && !userBox.value) { set(userBox, ${JSON.stringify(String(user))}); filled.push('user'); }
    for (const p of pws) set(p, ${JSON.stringify(String(pass))});
    filled.push(pws.length > 1 ? 'password twice' : 'password');
    return { ok: true, filled, user: userBox ? String(userBox.value).slice(0, 200) : '' };
  })()`,
  /**
   * Outline the one thing the person has to do, and bring it into view. `what`: 'code' (a code box), 'captcha' (a
   * "prove you're human" check), 'signin' (the sign-in boxes), 'consent' (the Allow button), a control's number or
   * name, or '' to take the outline away. → { ok, found }.
   */
  highlight: (what) => `(() => {
    for (const e of document.querySelectorAll('[data-kea-outline]')) { e.style.removeProperty('outline'); e.style.removeProperty('outline-offset'); e.style.removeProperty('box-shadow'); e.removeAttribute('data-kea-outline'); }
    const what = ${JSON.stringify(what === undefined || what === null ? '' : what)};
    if (what === '') return { ok: true, found: false };
    ${VIS} ${NAME}
    const first = (sel) => [...document.querySelectorAll(sel)].filter(vis)[0] || null;
    let el = null;
    if (what === 'code') el = first('input[autocomplete=one-time-code], input[name*=otp i], input[id*=otp i], input[name*=code i], input[id*=code i]');
    else if (what === 'captcha') el = first('#challenge-form, .g-recaptcha, .h-captcha, .cf-turnstile, iframe[src*=recaptcha], iframe[src*=hcaptcha], iframe[src*=turnstile], iframe[src*=arkoselabs], iframe[src*=captcha-delivery], [data-captcha], [class*=captcha i], [id*=captcha i]');
    else if (what === 'signin') { const pw = first('input[type=password]') || first('input[type=email], input[autocomplete=username]'); el = pw ? (pw.form || pw.closest('form') || pw) : null; }
    else if (what === 'consent') el = ${CONTROLS}.find((e) => /^(allow|authorize|authorise|accept|grant|approve|continue|yes)\\b/i.test(name(e))) || null;
    else {
      const want = /^\\d+$/.test(String(what)) ? Number(what) : String(what);
      if (typeof want === 'number') el = (window.__keaEls || [])[want - 1] || null;
      else { const w = want.toLowerCase().trim(); const all = ${CONTROLS}; el = all.find((e) => name(e).toLowerCase() === w) || all.find((e) => name(e).toLowerCase().includes(w)) || null; }
      if (el && !document.contains(el)) el = null;
    }
    if (!el) return { ok: true, found: false };
    el.setAttribute('data-kea-outline', '1');
    el.style.setProperty('outline', '3px solid #1f5fd0', 'important');
    el.style.setProperty('outline-offset', '3px', 'important');
    el.style.setProperty('box-shadow', '0 0 0 7px rgba(31,95,208,0.25)', 'important');
    el.scrollIntoView({ block: 'center' });
    if (el.focus && /^(INPUT|TEXTAREA)$/.test(el.tagName)) el.focus();
    return { ok: true, found: true, name: name(el) };
  })()`,
  /** Whether the outlined thing is still there. */
  outlined: () => `!!document.querySelector('[data-kea-outline]')`,
  /**
   * A code typed in by Kea (the value never comes back): the code box that is showing, or the row of one-digit boxes
   * some sites use, then the page's own Verify or Continue button. → { ok, pressed }.
   */
  fillCode: (code) => `(() => {
    ${VIS}
    const set = (el, v) => { el.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
    const code = ${JSON.stringify(String(code))};
    const inputs = [...document.querySelectorAll('input')].filter(vis).filter((e) => !/^(hidden|password|checkbox|radio|submit|button|file|email)$/.test(e.type || 'text'));
    const one = inputs.filter((e) => Number(e.maxLength) === 1);
    let box = null;
    if (one.length >= code.length && one.length <= 8) { one.slice(0, code.length).forEach((e, i) => set(e, code[i])); box = one[0]; }
    else {
      box = inputs.find((e) => e.autocomplete === 'one-time-code') || inputs.find((e) => /otp|code|token|verif|pin|2fa|mfa|totp/i.test([e.name, e.id, e.placeholder, e.getAttribute('aria-label'), e.labels && e.labels[0] && e.labels[0].innerText].join(' '))) || (inputs.length === 1 ? inputs[0] : null);
      if (!box) return { ok: false };
      set(box, code);
    }
    const form = box.form || box.closest('form');
    const btns = [...(form || document).querySelectorAll('button, input[type=submit], [role=button]')].filter(vis);
    const words = (e) => (e.innerText || e.value || e.getAttribute('aria-label') || '').toLowerCase().trim();
    const btn = btns.find((e) => /^(verify|continue|confirm|submit|next|sign in|log in|done|enable|activate|turn on)\\b/.test(words(e))) || btns.find((e) => e.type === 'submit');
    if (btn) btn.click(); else if (form && form.requestSubmit) form.requestSubmit();
    return { ok: true, pressed: !!btn };
  })()`,
  /**
   * What a page that sets an authenticator up gives: the address behind its QR code (otpauth://…) when the page
   * carries it, else the setup key it shows for typing in by hand. Read by Kea's main process only, for the password
   * store; never part of what a read gives the AI. → '' when the page has neither.
   */
  totpSetup: () => `(() => {
    ${VIS}
    const html = document.documentElement.outerHTML;
    const uri = /otpauth:\\/\\/totp\\/[^"'<>\\s]+/i.exec(html.replace(/&amp;/g, '&'));
    if (uri) return uri[0];
    const key = /^[A-Z2-7]{4}([ -]?[A-Z2-7]{4}){3,15}=*$/i;
    const els = [...document.querySelectorAll('code, kbd, pre, samp, input[readonly], input[disabled], [data-secret], [data-key], [class*=secret i], [class*=setup-key i], [id*=secret i], span, b, strong, p, div, td')].filter(vis);
    for (const e of els) {
      const t = (e.getAttribute('data-secret') || e.getAttribute('data-key') || e.value || (e.children.length ? '' : e.textContent) || '').trim();
      if (t.length >= 16 && t.length <= 160 && key.test(t)) return t;
    }
    return '';
  })()`,
  /**
   * A checkout as Kea's own code sees it (never an AI): the pay button (the one named, or the page's own), the
   * page's text for the price (price.cjs), the text of the box the button is in, and whether the page has boxes
   * for a card. Only the main frame's: `cardBoxes` is asked of every frame.
   */
  checkout: (target) => `(() => {
    ${VIS} ${NAME}
    const PAYS = ${PAYS_SOURCE};
    const NOT_PAYS = ${NOT_PAYS_SOURCE};
    const pays = (n) => PAYS.test(n) && !NOT_PAYS.test(n);
    const all = ${CONTROLS};
    const want = ${JSON.stringify(target === undefined || target === null ? '' : target)};
    const isButton = (e) => e.tagName === 'BUTTON' || e.type === 'submit' || e.type === 'button' || e.getAttribute('role') === 'button';
    let el = null;
    if (typeof want === 'number') el = (window.__keaEls || [])[want - 1] || null;
    else if (want) { const w = String(want).toLowerCase().trim(); el = all.find((e) => name(e).toLowerCase() === w) || all.find((e) => name(e).toLowerCase().includes(w)) || null; }
    else {
      const paying = all.filter((e) => isButton(e) && pays(name(e)));
      const boxed = (e) => { const f = e.form || e.closest('form'); return !!(f && f.querySelector('input[autocomplete^=cc-], input[name*=card i], input[id*=card i]')); };
      el = paying.find(boxed) || paying.find((e) => e.type === 'submit' || (e.tagName === 'BUTTON' && !e.getAttribute('type'))) || paying[0] || null;
    }
    if (el && !document.contains(el)) el = null;
    if (!el) return { ok: false, url: location.href };
    window.__keaPay = el;
    // (The box the button is in: the smallest one around it that names a price and holds no other button that pays.)
    const money = /[$€£¥]\\s?\\d|\\d\\s?(USD|EUR|GBP|CAD|AUD)\\b/;
    let near = '';
    for (let p = el.parentElement, n = 0; p && p !== document.body && n < 6; p = p.parentElement, n++) {
      const others = [...p.querySelectorAll('button, input[type=submit], [role=button], a[href]')].filter((e) => e !== el && vis(e) && pays(name(e)));
      if (others.length) break;
      if (money.test(p.innerText || '')) { near = (p.innerText || '').slice(0, 600); break; }
    }
    const text = (document.body ? document.body.innerText : '').slice(0, 30000);
    // (What is typed in the boxes of the button's own form that says how much, or how many: the page's text doesn't
    // show what is in a box, so the price is checked against these: price.cjs typedClash. Never a card's boxes.)
    const typed = [];
    // (A page with no form around its pay button: every box on the page.)
    const form = el.form || el.closest('form') || document;
    for (const e of form.querySelectorAll('input, select')) {
      if (!vis(e) || /^(hidden|checkbox|radio|submit|button|file|image|reset|password|email|search|date)$/.test(e.type || 'text')) continue;
      if (e.hasAttribute('data-kea-card') || /^cc-/.test(String(e.autocomplete || '').toLowerCase())) continue;
      const s = [e.name, e.id, e.placeholder, e.getAttribute('aria-label'), e.labels && e.labels[0] && e.labels[0].innerText].join(' ').toLowerCase();
      if (/card|cvc|cvv|csc|security|expir|\\bexp\\b|zip|postal|post.?code|phone|\\byear\\b|\\bmonth\\b|coupon|promo|voucher|code/.test(s)) continue;
      const kind = /quantity|qty|how many|\\bseats?\\b|licen[cs]es?|\\busers?\\b|\\bunits?\\b/.test(s) ? 'quantity' : /amount|donat|\\btip\\b|price|how much|contribution|pledge|\\bbid\\b|top.?up|\\bpay\\b|\\bsum\\b/.test(s) ? 'amount' : '';
      if (kind && String(e.value || '').trim() && typed.length < 12) typed.push({ kind, value: String(e.value).trim().slice(0, 24) });
    }
    return { ok: true, url: location.href, title: document.title, button: name(el), buttonText: (el.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 80), link: el.tagName === 'A', near, text, typed };
  })()`,
  /** The page's text, for telling whether a click would pay (`payContext`): a total, and a saved card's line. */
  payText: () => `(() => ({ text: (document.body ? document.body.innerText : '').slice(0, 30000) }))()`,
  /** Which card boxes a frame shows (their kinds, never what is in them), and whether the number box is empty. */
  cardBoxes: () => `(() => { ${VIS} ${CARD_FIND}
    const b = find();
    return { has: Object.keys(b), empty: !b.number || !b.number.value };
  })()`,
  /**
   * A card filled in by Kea after the person approved the purchase (the values never come back): each box this
   * frame shows for a card. Every box filled is marked, so no read ever says what is in it. → { filled: [kinds] }.
   */
  fillCard: (card) => `(() => { ${VIS} ${CARD_FIND}
    const c = ${JSON.stringify(card)};
    const set = (el, v) => {
      el.focus();
      if (el.tagName === 'SELECT') {
        const w = String(v).toLowerCase();
        const o = [...el.options].find((o) => o.value.toLowerCase() === w || o.text.trim().toLowerCase() === w) || [...el.options].find((o) => o.value.replace(/^0/, '') === w.replace(/^0/, '') || o.text.toLowerCase().includes(w) || (w.length === 2 && o.value.endsWith(w)));
        if (!o) return false;
        el.value = o.value;
      } else Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
      el.setAttribute('data-kea-card', '1');
      el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); el.dispatchEvent(new Event('blur', { bubbles: true }));
      return true;
    };
    const b = find();
    const filled = [];
    for (const k of Object.keys(b)) {
      // (A year box that takes four digits gets four.)
      const v = k === 'expYear' && b[k].tagName === 'INPUT' && (b[k].maxLength === 4 || /yyyy/i.test(b[k].placeholder || '')) ? c.expYear4 : c[k];
      if (v !== undefined && v !== '' && set(b[k], v)) filled.push(k);
    }
    return { filled };
  })()`,
  /** Empty the card boxes Kea filled (a purchase that ended unpaid leaves no card behind in the page). */
  clearCard: () => `(() => { for (const el of document.querySelectorAll('[data-kea-card]')) { try { if (el.tagName === 'SELECT') el.selectedIndex = 0; else Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ''); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); } catch {} } return true; })()`,
  /** Press the pay button the checkout was read with (only ever run after the person approved). */
  pressPay: (button) => `(() => {
    ${VIS} ${NAME}
    let el = window.__keaPay && document.contains(window.__keaPay) && vis(window.__keaPay) ? window.__keaPay : null;
    const want = ${JSON.stringify(String(button || ''))}.toLowerCase();
    if (!el || name(el).toLowerCase() !== want) el = ${CONTROLS}.find((e) => name(e).toLowerCase() === want) || null;
    if (!el) return { ok: false };
    if (el.disabled) return { ok: false, disabled: true };
    el.scrollIntoView({ block: 'center' });
    el.click();
    return { ok: true, name: name(el) };
  })()`
};

// What a click does, for the two things Kea doesn't just do (owner, 2026-12-24 and 25): paying, which happens only
// after the person approved that one purchase in Kea (checkout.cjs; never from a click an AI asked for), and deleting
// something big that can't be brought back, which asks the person once. Everything else the person asked for
// (sending, posting, submitting, signing up, agreeing to a site's terms) Kea does on its own.
const BIG_DELETE = /\b(delete|remove|erase|destroy|close|deactivate|terminate|purge|wipe)\b.{0,30}\b(account|repository|repo|organi[sz]ation|workspace|project|channel|page|site|blog|server|team|drive|folder|album|library|everything|all (my |your )?(data|files|posts|messages|photos|videos))\b|\bpermanently delete\b|\bdelete forever\b|\bempty (trash|bin)\b/i;
// A control that only takes what is typed or picked (a text box, a list, a tick box): clicking it presses nothing.
const onlyTakes = (d) => !!d && (d.tag === 'select' || d.tag === 'textarea' || (d.tag === 'input' && !/^(submit|button|image)$/.test(String(d.type || 'text'))) || /^(checkbox|radio|switch|textbox|combobox|listbox)$/.test(String(d.role || '')));
// A button that goes ahead with whatever the page is for, and one that only changes what is on the page.
const GO_AHEAD = /^(confirm|continue|agree|accept|submit|finish|complete|done|next|proceed|ok(ay)?|yes|join|start|get|try|send|go|activate|sign up|create)\b/i;
const ONLY_EDITS = /\b(apply|coupon|promo|voucher|gift ?card|code|update|remove|delete|edit|change|search|find|back|cancel|calculate|estimate|sign ?in|log ?in|sign ?out|log ?out|add to (cart|bag|basket)|select|choose|view|show|hide|close)\b/i;
// A line that names a card the site has on file: "Visa ending in 4242", "•••• 4242".
const SAVED_CARD = /\b(visa|master ?card|amex|american express|discover|maestro|card|debit|credit)\b[^\n]{0,24}(ending( in)?|[•*·x]{2,})\s*\d{4}\b|\bending in \d{4}\b|[•*·]{4}\s?\d{4}\b/i;
/** Could this click be the one that pays on a checkout whose button doesn't say so ("Continue")? Then `payContext` is read. */
const mayPay = (d) => !!d && !onlyTakes(d) && !d.href && !d.get && !d.search && (!!d.submits || GO_AHEAD.test(String(d.name || '').trim())) && !ONLY_EDITS.test(String(d.name || ''));
/**
 * '' (Kea just does it), 'pay' (never) or 'big-delete' (the person is asked once). `d`: what PAGE.describe gave.
 * What pays:
 *   - a button whose name says so (PAYS), or names an amount of money ("Send $50.00", "Tip $5");
 *   - with `ctx` ({ cards, savedCard, total }: the page shows boxes for a card, or a card the site has on file, and
 *     a total Kea can read): a button that sends its form or goes ahead ("Continue", "Confirm", "Join now"). The
 *     same button on a page with no total and no card is an ordinary click.
 */
function acts(d, ctx) {
  const name = String((d && d.name) || '');
  if (!onlyTakes(d)) {
    if (PAYS.test(name) && !NOT_PAYS.test(name.trim())) return 'pay';
    if (require('./price.cjs').amounts(name).length) return 'pay';
    // (A form of its own with no card in it, beside the one the card goes into: a coupon, an address.)
    const ownForm = d && d.inForm && !d.cardForm && ctx && ctx.cards;
    if (ctx && ctx.total && (ctx.cards || ctx.savedCard) && mayPay(d) && !ownForm) return 'pay';
  }
  if (BIG_DELETE.test(name)) return 'big-delete';
  return '';
}
// (What an AI is told when it tries the click itself. The press is Kea's own, after the person's Approve.)
const PAYS_AFTER_APPROVAL = 'Not clicked: this pays, buys or subscribes, and Kea pays only after the person approves that purchase. Get the checkout ready up to this button, then call browser_checkout: Kea shows the person the price it reads from the page, and presses the button itself when they approve.';

// The person's own window (a class-site page, the school library) has their own work in it: a quiz, a hand-in, a
// message half written. A click there that hands in, sends or deletes is theirs to say yes to, and so is a form
// that changes something (a search, which only asks the site a question, is not one).
const HANDS_IN = /\b(send|post|publish|share|reply|submit|hand in|turn in|finish (attempt|quiz|test)|confirm|delete|remove|withdraw|drop|enrol+|register|apply|book|reserve|accept|agree)\b/i;
// (What such a click is, for the gate: when the person's own message asked for one of these, it isn't asked again.)
const OWN_ACTS = ['submit', 'send', 'post', 'delete', 'register'];
/** In the person's own window: does this click, or Enter in this box, hand in, send or delete? `d`: PAGE.describe's. */
function handsIn(d, { enter = false } = {}) {
  if (!d) return false;
  if (enter) return !!d.inForm && !d.get && !d.search;
  return HANDS_IN.test(String(d.name || '')) || (!!d.submits && !d.get);
}
const OWN_FROZEN = 'The page isn’t answering (it may be frozen, or busy with a script). It is the person’s own window, so Kea doesn’t reload it: ask them to reload it (F5) or wait a moment, then try again.';

/** The site a saved sign-in is for, from an address or a host: "accounts.example.com" → "example.com" style match. */
function siteOf(urlOrHost) {
  let h = String(urlOrHost || '').trim().toLowerCase();
  try {
    if (/^https?:\/\//.test(h)) h = new URL(h).hostname;
  } catch {}
  return h.replace(/^www\./, '').replace(/:\d+$/, '').replace(/\/.*$/, '');
}
/** Does a saved sign-in for `site` belong on `host`? The same host, or a subdomain of it. */
function siteMatches(site, host) {
  const s = siteOf(site);
  const h = siteOf(host);
  return !!s && (h === s || h.endsWith(`.${s}`));
}

// ---------- Electron side ----------
// The addresses on this PC a page may come back to: a sign-in's return address ("http://127.0.0.1:<port>/"), while
// Kea waits on it (core/connect/connectFlow.cjs). Nothing else on this PC or the local network is ever reachable.
const backOk = new Set();
/** Let pages reach one return address on this PC until the function it gives back is called. */
function allowBack(prefix) {
  const p = String(prefix || '');
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+\//.test(p)) return () => {};
  backOk.add(p);
  return () => backOk.delete(p);
}
const tabs = new Map(); // id -> { win, id, made }
let nextId = 1;
let prepared = false;

function session() {
  const { session: S } = require('electron');
  const ses = S.fromPartition(PART);
  if (prepared) return ses;
  prepared = true;
  const net = require('../connect/net.cjs');
  ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on('will-download', (e) => e.preventDefault());
  // (Nothing on this PC or the local network; only web pages. Then ads and trackers: one filter for both, because a
  // session keeps only one: adblock.cjs.)
  require('./adblock.cjs').filter(ses, (d) => {
    const u = new URL(d.url);
    if (/^(file|ftp|chrome|devtools):$/.test(u.protocol)) return false;
    // (A sign-in Kea started comes back to this PC, to the one address Kea is waiting on: allowBack.)
    if (/^https?:$/.test(u.protocol) && ![...backOk].some((b) => d.url.startsWith(b))) net.checkUrl(d.url, { allowLocal: allowLocal() });
    return true;
  });
  // (The user agent is left as it is: it names Kea and Electron. Kea never passes as another browser, so a site
  // that refuses an app's own browser, as Google's sign-in does, refuses this one: docs/contracts/realbrowser.md.)
  // (Kea's own script in every page of this browser: a sign-in the person types, and Kea's line: browserPreload.cjs.)
  try {
    ses.registerPreloadScript({ type: 'frame', id: 'kea-browser', filePath: require('path').join(__dirname, 'browserPreload.cjs') });
  } catch {}
  const { ipcMain } = require('electron');
  const tabFor = (e) => [...tabs.values()].find((t) => !t.win.isDestroyed() && t.win.webContents === e.sender && e.senderFrame && e.senderFrame === e.sender.mainFrame) || null;
  ipcMain.on('keaBrowser:seen', (e, m) => {
    const t = tabFor(e);
    if (t && m && typeof m === 'object') noteSeen(t, m);
  });
  ipcMain.on('keaBrowser:answer', (e, id) => {
    const t = tabFor(e);
    if (t && t.strip && t.strip.choice && String(id) === String(t.strip.choice.id)) t.answered = String(id);
  });
  // (A frame asks whether its tab is hidden, where nothing plays: browserPreload.cjs. Any frame of a tab may ask.)
  // (Answered to the frame that asked, and only with whether its own tab is hidden.)
  ipcMain.on('keaBrowser:isHidden', (e) => {
    const t = [...tabs.values()].find((x) => !x.win.isDestroyed() && x.win.webContents === e.sender);
    try {
      e.reply('keaBrowser:hidden', !!t && quietTab(t));
    } catch {}
  });
  return ses;
}

// ---------- A sign-in the person typed in a window ----------
// The page's script sends what was in the boxes when the form went off ('keaBrowser:seen': the user name on one page
// and the password on the next, for a two-page sign-in). It is kept in the vault once the tab has moved on to a page
// that isn't a sign-in page any more (so a wrong password is never kept). What Kea filled in itself is not sent back
// to the vault (`filling`).
function noteSeen(t, m) {
  if (t.filling) return;
  let host = '';
  try {
    host = new URL(t.win.webContents.getURL()).hostname;
  } catch {}
  if (!host) return;
  const username = String(m.username || '').trim().slice(0, 200);
  const password = String(m.password || '').slice(0, 500);
  t.seen = { host, username: username || (t.seen && t.seen.host === host ? t.seen.username : ''), password: password || (t.seen && t.seen.host === host ? t.seen.password : ''), at: Date.now() };
}
async function keepSeen(t) {
  const s = t.seen;
  if (!s || !s.username || !s.password || Date.now() - s.at > 5 * 60_000) return;
  try {
    const r = await call(t, PAGE.read(0));
    if (r.signIn) return; // (still asking: the password was wrong, or there is more to type)
    t.seen = null;
    const saved = logins().save(siteOf(s.host), s.username, s.password);
    for (const f of [...keptListeners]) f({ tab: t.id, ...saved });
  } catch {}
}
// ---------- A hidden tab plays nothing ----------
// A tab the person can't see has no one watching it: videos and adverts that start by themselves there are paused
// (browserPreload.cjs, in every frame). A window that is showing, and the person's own windows, are left alone.
const quietTab = (t) => !t.own && !t.win.isDestroyed() && !t.win.isVisible();
function sendQuiet(t) {
  const hidden = quietTab(t);
  for (const f of framesOf(t)) {
    try {
      f.send('keaBrowser:hidden', hidden);
    } catch {}
  }
}
/** What a tab's last page load came back with: the site's HTTP status, or why the page never arrived. */
function watchLoads(t) {
  const wc = t.win.webContents;
  wc.on('did-navigate', (_e, _url, code) => {
    t.status = Number(code) || 0;
    t.failed = '';
    t.feed = null;
  });
  wc.on('did-fail-load', (_e, code, desc, _url, isMain) => {
    if (isMain !== false && code !== -3) t.failed = String(desc || code);
  });
}
const keptListeners = new Set();
/** Hear when a sign-in the person typed was kept: f({ tab, site, username }). → a function that stops listening. */
const onKept = (f) => (keptListeners.add(f), () => keptListeners.delete(f));

function makeTab() {
  const { BrowserWindow } = require('electron');
  const mine = [...tabs.values()].filter((t) => !t.own);
  if (mine.length >= MAX_TABS) {
    // (The tab used longest ago makes room. The person's own windows are never closed for it.)
    close(mine.sort((a, b) => a.used - b.used)[0].id);
  }
  const win = new BrowserWindow({ show: false, width: 1280, height: 900, title: 'Kea browser', autoHideMenuBar: true, webPreferences: { session: session(), sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: true, backgroundThrottling: false } });
  // (`nodeIntegrationInSubFrames`: Kea's own page script runs in the page's frames too, still sandboxed and in a
  // world of its own, so a video in a frame, an embedded player or an advert, is paused in a hidden tab as well.)
  win.webContents.setAudioMuted(true);
  const id = nextId++;
  const t = { id, win, used: Date.now(), front: 0, strip: null, seen: null, filling: false, answered: '', hidden: [] };
  tabs.set(id, t);
  inFront(t);
  watchLoads(t);
  win.on('show', () => sendQuiet(t));
  win.on('hide', () => sendQuiet(t));
  // (Every new page: Kea's line again, and a sign-in the person just typed is kept if it worked.)
  win.webContents.on('dom-ready', () => {
    if (t.strip) sendStrip(t);
    if (t.seen) setTimeout(() => keepSeen(t), 1200);
  });
  win.webContents.on('did-navigate-in-page', () => t.seen && setTimeout(() => keepSeen(t), 1200));
  // (A link that opens a new window opens a new tab instead.)
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) setImmediate(() => open(url).catch(() => {}));
    return { action: 'deny' };
  });
  // (Closing a shown tab hides it: the person is done there. The AI closes tabs with `close`. When Kea itself is
  // quitting, the tab closes: a tab that only hid would keep Kea from ever ending.)
  win.on('close', (e) => {
    if (!t.closing && !global.keaQuitting) {
      e.preventDefault();
      win.hide();
      t.personDone = true;
    }
  });
  require('../connect/pageGuard.cjs').watch(win);
  return t;
}

// ---------- The person's own pages, and the page in front ----------
/** When the person last had a tab's window in front of them. */
function inFront(t) {
  const bump = () => (t.front = Date.now());
  t.win.on('focus', bump);
  t.win.on('show', bump);
}
/**
 * Take in a window Kea shows that isn't one of the browser's own tabs (a class-site page, the school library), so
 * the same tools read it and work in it. `label`: what it is, in a word or two ("class site"). → its tab number.
 */
function adopt(win, label) {
  if (!win || win.isDestroyed()) return 0;
  const had = [...tabs.values()].find((t) => t.win === win);
  if (had) return had.id;
  const id = nextId++;
  // (`used: 0`: a call that names no tab never lands here ahead of a tab the AI opened itself.)
  const t = { id, win, used: 0, front: 0, own: String(label || 'Kea').slice(0, 40), strip: null, seen: null, filling: false, answered: '', hidden: [] };
  tabs.set(id, t);
  inFront(t);
  watchLoads(t);
  win.once('closed', () => tabs.delete(id));
  require('../connect/pageGuard.cjs').watch(win);
  return id;
}
const showing = (t) => !t.win.isDestroyed() && t.win.isVisible() && !t.win.isMinimized();
/**
 * The page the person has in front of them: the window with a web page in it that they used last and that is
 * showing (their own class-site or library window, or a tab of the browser that Kea brought up).
 * → { tab, own, url, title } or null.
 */
function front() {
  const t = [...tabs.values()].filter(showing).sort((a, b) => b.front - a.front || b.used - a.used)[0];
  if (!t) return null;
  const url = t.win.webContents.getURL();
  return /^https?:\/\//i.test(url) ? { tab: t.id, own: t.own || '', url, title: t.win.webContents.getTitle() } : null;
}
/**
 * Which tab a tool call means. `own`: the caller may work in the person's own windows (a chat the person is in;
 * never a background job or a pipeline's step). `showing`: only pages that are showing (an app outside Kea).
 * With no number: the tab used last, then the one in front. → the tab's number; plain words when there is none.
 */
function pick(id, { own = false, showing: only = false } = {}) {
  const live = [...tabs.values()].filter((t) => !t.win.isDestroyed() && (own || !t.own) && (!only || showing(t)));
  const none = id === undefined || id === null || id === '';
  const t = none ? live.sort((a, b) => b.used - a.used || b.front - a.front)[0] : live.find((x) => x.id === Number(id));
  if (!t) throw new Error(none ? 'No tab is open. Open a page with browser_open first.' : `There’s no tab ${id}. Use browser_tabs to see the open ones.`);
  return t.id;
}
/** What a tab is when it is the person's own window ("class site"); '' for the browser's own tabs. */
const ownOf = (id) => (tabs.get(Number(id)) || {}).own || '';

const lim = () => require('../connect/pageGuard.cjs').limits({ callSeconds: 10, pageSeconds: 30 });
// (Opening: until the page holds still, at most OPEN_SETTLE_MS after its HTML is ready.)
const openOpts = { quiet: true, capMs: OPEN_SETTLE_MS };
const tabOf = (id) => {
  // (No number: the browser's own tab used last. The person's own windows are only ever named: `pick`.)
  const t = tabs.get(Number(id)) || (id === undefined || id === null || id === '' ? [...tabs.values()].filter((x) => !x.own).sort((a, b) => b.used - a.used)[0] : null);
  if (!t || t.win.isDestroyed()) throw new Error(id ? `There’s no tab ${id}. Use browser_tabs to see the open ones.` : 'No tab is open. Open a page with browser_open first.');
  t.used = Date.now();
  return t;
};
// (The person's own window answers within 8 s or is said to be stuck; it is never loaded again for them.)
const call = (t, js) => require('../connect/pageGuard.cjs').call(t.win, js, t.own ? 8_000 : 10_000);
/** A page that stopped answering: its renderer is ended and the page loaded again, once. → whether it came back. */
async function refresh(t) {
  const g = require('../connect/pageGuard.cjs');
  const url = t.win.webContents.getURL();
  if (!/^https?:/i.test(url)) return false;
  try {
    await g.endRenderer(t.win);
  } catch {}
  try {
    const r = await g.load(t.win, url, lim());
    return r.outcome === 'ready';
  } catch {
    return false;
  }
}
/** What a tab never says back: the passwords Kea made, authenticator secrets and codes it typed there. */
const hide = (t, value) => {
  const v = String(value || '');
  if (v.length >= 4 && !t.hidden.includes(v)) t.hidden.push(v);
  if (t.hidden.length > 40) t.hidden.shift();
};
/** An authenticator's setup key, however the page spaces it ("ABCD EFGH…", "abcd-efgh-…"). */
const hideKey = (t, secret) => {
  const src = String(secret || '').split('').join('[\\s-]?');
  t.hiddenKeys ||= [];
  if (secret && !t.hiddenKeys.some((re) => re.source === src)) t.hiddenKeys.push(new RegExp(src, 'gi'));
  if (t.hiddenKeys.length > 8) t.hiddenKeys.shift();
  hide(t, secret);
};
const scrub = (t, text) => {
  let s = String(text ?? '');
  for (const v of t.hidden) if (s.includes(v)) s = s.split(v).join('[hidden]');
  for (const re of t.hiddenKeys || []) s = s.replace(re, '[hidden]');
  return s;
};
/** A control by its number from the last read ("12" or 12), or by its name. */
const targetOf = (x) => (typeof x === 'number' || /^\s*\d+\s*$/.test(String(x)) ? Number(x) : String(x || '').trim().slice(0, 120));

// Until the page holds still: its text, its elements and its requests, for about a second (pageGuard.settle,
// `quiet`). (2026-12-28: a video page read 2.5 s after it opened was only the advert before the video.)
async function settle(t, capMs = ACT_SETTLE_MS) {
  const g = require('../connect/pageGuard.cjs');
  try {
    await g.settle(t.win, lim(), Date.now(), capMs, { quiet: true });
  } catch {}
}
/**
 * A page that is a feed (RSS or Atom) read as its items, not as the browser's drawing of the XML: the title, the
 * address, the date and a line of each (jobs/feeds.cjs). → the text, or '' when the page isn't a feed.
 */
async function feedText(t, url) {
  if (t.feed && t.feed.url === url) return t.feed.text;
  let text = '';
  try {
    // (What the site sent; when the page can't be asked for it again, what the page shows of it.)
    const src = await call(t, PAGE.source()).catch(() => call(t, PAGE.text()));
    const f = require('../jobs/feeds.cjs').parseFeed(src, url);
    text = feedWords(f);
  } catch {}
  t.feed = { url, text };
  return text;
}
function feedWords(f) {
  const day = (s) => (/^\d{4}-\d\d-\d\d/.exec(String(s || '')) || [''])[0];
  const items = (f.items || []).map((it, i) => {
    const facts = [day(it.published), it.author, it.views !== undefined ? `${Number(it.views).toLocaleString('en-US')} views` : '', it.traffic ? `${it.traffic} searches` : '', (it.categories || []).slice(0, 5).join(', ')].filter(Boolean).join(' · ');
    const summary = String(it.summary || '').replace(/\s+/g, ' ').trim();
    const news = (it.news || []).slice(0, 3).map((n) => `   In the news: ${n.title}${n.source ? ` (${n.source})` : ''}${n.url ? ` ${n.url}` : ''}`);
    return [`${i + 1}. ${it.title || '(no title)'}`, it.url ? `   ${it.url}` : '', facts ? `   ${facts}` : '', summary ? `   ${summary.length > 300 ? `${summary.slice(0, 300)}…` : summary}` : '', ...news].filter(Boolean).join('\n');
  });
  return `Feed: ${f.title || '(no title)'}${f.link ? ` (${f.link})` : ''}, ${items.length} item${items.length === 1 ? '' : 's'}\n\n${items.join('\n')}`;
}
/**
 * Read a tab. `offset`: where in the page's text to start. `links`: the page's links with their addresses, not its
 * text and controls (`match`: only the ones with these words in their name or address).
 */
async function read(id, offset = 0, { links = false, match = '' } = {}) {
  const t = tabOf(id);
  const asked = (js) =>
    call(t, js).catch(async (e) => {
      // (A page that hangs: loaded again once, then read. Still stuck: said plainly. The person's own window is
      // never loaded again for them: it may hold work they haven't saved.)
      if (e && e.frozen && t.own) throw new Error(OWN_FROZEN);
      if (!e || !e.frozen || !(await refresh(t))) throw e;
      return call(t, js);
    });
  const load = { ...(t.status ? { status: t.status } : {}), ...(t.failed ? { failed: t.failed } : {}) };
  if (links) {
    const l = await asked(PAGE.links(match));
    return { tab: t.id, ...(t.own ? { own: t.own } : {}), ...load, url: l.url, title: scrub(t, l.title), links: (l.links || []).map((x) => ({ name: scrub(t, x.name), href: scrub(t, x.href) })), linksTotal: l.total, ...(match ? { match: String(match) } : {}) };
  }
  let r = await asked(PAGE.read(offset));
  // (A feed: its items, not the XML. Read from the same text at any offset. The browser shows an RSS or Atom file
  // as an XML tree, or as plain text when the site says it is a feed.)
  if ((/xml/i.test(r.kind || '') && !/xhtml/i.test(r.kind || '')) || (/^text\/plain/i.test(r.kind || '') && /^\s*(<\?xml|<rss|<feed|<rdf:RDF)[\s>]/i.test(r.text))) {
    const words = await feedText(t, r.url);
    const from = Number(offset) || 0;
    if (words) r = { ...r, feed: true, text: words.slice(from, from + TEXT_MAX), more: Math.max(0, words.length - from - TEXT_MAX), total: words.length, controls: [] };
  }
  r = { ...r, ...load };
  // (A page that sets an authenticator up shows its secret: Kea keeps that for the password store, and the read
  // says only that the page is one. browser_verify with "setup" does the rest.)
  if (/authenticator|two[- ]step|two[- ]factor|2fa|setup key|secret key|qr code/i.test(r.text)) {
    const raw = await call(t, PAGE.totpSetup()).catch(() => '');
    const s = raw ? require('./totp.cjs').parse(raw) : null;
    if (s) {
      hideKey(t, s.secret);
      hide(t, String(raw));
      r = { ...r, setup: true };
    }
  }
  // (What Kea typed there itself, a password it made, a code, an authenticator's secret, is never read back.)
  if (t.hidden.length) r = { ...r, text: scrub(t, r.text), title: scrub(t, r.title), controls: (r.controls || []).map((c) => ({ ...c, name: scrub(t, c.name) })) };
  // (A tab Kea filled a card into: while a page in it has boxes for a card, no box's contents are read from it,
  // whatever the site did with the boxes. The card's number is scrubbed from every page of the tab besides.)
  if (t.cardFilled) {
    const b = await call(t, PAGE.cardBoxes()).catch(() => null);
    if (!b || !Array.isArray(b.has) || b.has.some((k) => /^(number|cvc|exp)/.test(k))) r = { ...r, controls: (r.controls || []).map((c) => (/^input|^textbox/.test(c.kind) ? { ...c, name: c.name.replace(/ = ".*"$/, '') } : c)) };
  }
  return { tab: t.id, ...(t.own ? { own: t.own } : {}), ...r, saved: !!(r.signIn && loginFor(r.url)) };
}
async function open(url, id) {
  const net = require('../connect/net.cjs');
  const g = require('../connect/pageGuard.cjs');
  let u = String(url || '').trim();
  if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
  if (/^http:\/\//i.test(u) && !allowLocal()) u = u.replace(/^http:/i, 'https:');
  net.checkUrl(u, { allowLocal: allowLocal() });
  if (id && ownOf(id)) throw new Error(`Tab ${id} is the person’s own window: Kea doesn’t load another address into it. Click a link in it, or leave out \`tab\` to open the address in a new tab.`);
  const t = id ? tabOf(id) : makeTab();
  // (A page that stops answering while it loads: its renderer is ended and the page loaded again, once.)
  const load = async () => {
    try {
      return await g.load(t.win, u, lim(), openOpts);
    } catch (e) {
      if (!e || !e.frozen) throw e;
      try {
        await g.endRenderer(t.win);
      } catch {}
      return g.load(t.win, u, lim(), openOpts);
    }
  };
  t.failed = '';
  let r = await load();
  // (A page that didn't load in time is asked for once more before Kea says so.)
  if (r.outcome === 'timeout') r = await load();
  if (r.outcome === 'timeout') throw new Error(`${siteOf(u)} didn’t load: it took more than ${Math.round((lim().navMs * 2) / 1000)} seconds, twice. The site may be down; try a different page of it, or another way to get this.`);
  // (What the site answered goes with every read of the page, `watchLoads`: a refusal is said, never a blank page.)
  sendQuiet(t);
  return read(t.id);
}
/**
 * Scroll a tab down so a page that loads more as it is scrolled loads more (a feed, comments, search results):
 * `times` screens' worth, each waited on until what it loaded holds still, stopping early when nothing more comes.
 * → { scrolled, grew, page }: the read starts where the page's text first differs from before the scroll.
 */
async function scroll(id, times = 1) {
  const t = tabOf(id);
  const n = Math.max(1, Math.min(10, Math.round(Number(times)) || 1));
  const before = String(await call(t, PAGE.text()));
  let len = before.length;
  let height = 0;
  let idle = 0;
  let scrolled = 0;
  for (let i = 0; i < n && idle < 2; i++) {
    const s = await call(t, PAGE.scrollDown());
    scrolled++;
    await settle(t);
    const now = String(await call(t, PAGE.text())).length;
    idle = now === len && s.height === height ? idle + 1 : 0;
    // (Nothing moved and nothing came: the end of the page.)
    if (!s.moved && now === len) break;
    len = now;
    height = s.height;
  }
  const after = String(await call(t, PAGE.text()));
  let same = 0;
  const most = Math.min(before.length, after.length);
  while (same < most && before.charCodeAt(same) === after.charCodeAt(same)) same++;
  // (From the start of the line the first new text is on.)
  const from = same >= after.length ? after.length : Math.max(0, after.lastIndexOf('\n', same - 1) + 1);
  return { scrolled, grew: after.length - before.length, was: before.length, page: await read(t.id, before === after ? after.length : from) };
}
/** All of a tab's text as a read gives it, uncut (Kea's own tools compare two of these to find what a click added). */
const fullText = async (id) => scrub(tabOf(id), String(await call(tabOf(id), PAGE.text())));
/**
 * Ask a tab's page something with a script of Kea's own (a reader for one site: builtin/youtube.cjs). Never an AI's
 * script. Text comes back with what Kea typed there hidden, like every read.
 */
async function inPage(id, js) {
  const t = tabOf(id);
  const clean = (v) => (typeof v === 'string' ? scrub(t, v) : Array.isArray(v) ? v.map(clean) : v);
  return clean(await call(t, String(js)));
}
/** A link named like the last step of a purchase is never followed for an AI, whatever it is. */
const FINAL = /\b(pay now|buy now|place (your |my )?order|complete (your |my )?(purchase|order)|confirm (and|&) pay|confirm (your |my )?(purchase|order|payment))\b/i;
async function click(id, target, { approved = false } = {}) {
  const t = tabOf(id);
  target = targetOf(target);
  const d = await call(t, PAGE.describe(target));
  if (!d.ok) return { error: `Nothing on the page matches “${target}”. Read the page again (browser_read) to see its numbered controls.` };
  const act = acts(d) || (mayPay(d) ? acts(d, await payContext(t, d.name)) : '');
  // (A click that pays is never an AI's: Kea presses it itself, after the person approved the purchase: checkout.cjs.
  // A plain link with such a name, "Upgrade to Pro", only goes to another page: Kea opens its address itself, so
  // no script of the page runs with the click and nothing is sent. That is how an AI reaches a checkout.)
  if (act === 'pay') {
    if (!d.href || t.own || FINAL.test(String(d.name || ''))) return { refused: 'pay', error: PAYS_AFTER_APPROVAL };
    return { clicked: d.name, page: await open(d.href, t.id) };
  }
  if (act === 'big-delete' && !approved) return { ask: { what: `click “${d.name || target}” (it can’t be undone)`, where: t.win.webContents.getURL() } };
  if (t.own && !approved && handsIn(d)) return { ask: { what: `click “${d.name || target}” in your ${t.own} window`, where: t.win.webContents.getURL(), act: OWN_ACTS } };
  const r = await call(t, PAGE.click(target));
  await settle(t);
  return { clicked: r.name, page: await read(t.id) };
}
async function type(id, target, text, { enter = false, approved = false } = {}) {
  const t = tabOf(id);
  target = targetOf(target);
  const d = await call(t, PAGE.describe(target));
  if (!d.ok) return { error: `No box on the page matches “${target}”. Read the page again to see its numbered controls.` };
  if (d.type === 'password') return { error: 'Kea never types into a password box for the AI. Use browser_sign_in: Kea fills in the saved password itself.' };
  // (Enter in a box of a form whose button pays would pay: refused like the click.)
  if (enter && !d.search) {
    const sent = { name: d.sends, submits: true, inForm: d.inForm, cardForm: d.cardForm, get: d.get, search: d.search };
    if ((acts(sent) || (d.inForm && mayPay(sent) ? acts(sent, await payContext(t, d.sends)) : '')) === 'pay') return { refused: 'pay', error: PAYS_AFTER_APPROVAL };
  }
  if (t.own && enter && !approved && handsIn(d, { enter: true })) return { ask: { what: `fill in “${d.name || target}” in your ${t.own} window and send the form`, where: t.win.webContents.getURL(), act: OWN_ACTS } };
  const r = await call(t, PAGE.type(target, String(text ?? '').slice(0, 5000), enter));
  if (!r.ok) return { error: r.refused ? 'Kea never fills in password or file boxes for the AI.' : r.options ? `No choice like that. The choices are: ${r.options.join(' | ')}` : 'That box couldn’t be filled in.' };
  if (enter) await settle(t);
  return { filled: r.name, ...(enter ? { page: await read(t.id) } : {}) };
}

/**
 * What a page shows that makes an unnamed button ("Continue") the one that pays: boxes for a card in any of its
 * frames, a card the site has on file, and a total Kea can read. Only read for a click that could be that button.
 */
async function payContext(t, button) {
  const r = await call(t, PAGE.payText()).catch(() => null);
  const text = scrub(t, (r && r.text) || '');
  let cards = false;
  for (const f of framesOf(t)) {
    const b = await inFrame(f, PAGE.cardBoxes(), 3000);
    if (b && b.has && b.has.some((k) => /^(number|cvc|exp)/.test(k))) cards = true;
    if (cards) break;
  }
  const savedCard = SAVED_CARD.test(text);
  return { cards, savedCard, total: (cards || savedCard) && !!require('./price.cjs').totalOf({ text, button: String(button || '') }) };
}

// ---------- Saved sign-ins ----------
const logins = () => require('./vault.cjs').main();
function loginFor(url) {
  try {
    const host = new URL(url).hostname;
    return logins().list().find((l) => siteMatches(l.site, host)) || null;
  } catch {
    return null;
  }
}
/** Sign in with the saved user name and password for the tab's site (two-page sign-ins too). */
async function signIn(id) {
  const t = tabOf(id);
  const url = t.win.webContents.getURL();
  const host = (() => {
    try {
      return new URL(url).hostname;
    } catch {
      return '';
    }
  })();
  const saved = logins().secretFor(host);
  // (A page that only asks for a code: the sign-in itself is done, on this page or the one before.)
  const first = await read(t.id);
  if (first.code && !first.signIn) {
    const v = await verify(t.id, 'code');
    return { signedIn: v.done && !v.page.signIn && !v.page.code && !v.page.captcha, page: v.page, ...(v.done ? {} : { needsCode: true }) };
  }
  if (!saved) return { needsLogin: siteOf(host) };
  let filledAny = false;
  t.filling = true;
  try {
    for (let step = 0; step < 3; step++) {
      const r = await call(t, PAGE.signIn(saved.username, saved.password)).catch(() => ({ ok: false }));
      if (!r.ok) break;
      filledAny = true;
      await new Promise((res) => setTimeout(res, 1500));
      await settle(t);
      if (r.filled.includes('password')) break;
    }
  } finally {
    t.filling = false;
  }
  let page = await read(t.id);
  if (!filledAny) return { error: 'Kea couldn’t find the sign-in boxes on this page. Open the site’s sign-in page first (its Sign in or Log in link).', page };
  // (A two-step code next: Kea types it itself, from the account's authenticator or the person's email.)
  let needsCode = false;
  if (page.code && !page.captcha) {
    const v = await verify(t.id, 'code');
    page = v.page;
    needsCode = !v.done;
  }
  // (Still a password box or a check, or a code Kea has no way to get: the person takes it from here.)
  return { signedIn: !page.signIn && !page.code && !page.captcha, page, ...(needsCode ? { needsCode: true } : {}) };
}

// ---------- Two-step codes and confirmation links, by Kea itself ----------
const codes = () => require('./mailCodes.cjs').main();
/**
 * Get a tab past what a site asks to prove it is the person, without the person:
 *   'code'   the page has a code box: the account's authenticator code when Kea has its secret, else the code the
 *            site emailed (read from the person's connected email);
 *   'link'   the site emailed a link to confirm the address: Kea opens it in this tab.
 * → { done, how: 'authenticator' | 'email' | '', page }. Not done: no secret and no mailbox Kea can read, or no such
 * email came; the caller hands that one thing to the person. The code and the link stay in the main process.
 */
async function verify(id, what = 'code', { maxMs = 90_000, isStopped } = {}) {
  const t = tabOf(id);
  const url = t.win.webContents.getURL();
  const host = (() => {
    try {
      return new URL(url).hostname;
    } catch {
      return '';
    }
  })();
  const since = Date.now() - 3 * 60_000;
  const typeIn = async (code) => {
    hide(t, code);
    t.filling = true;
    try {
      const r = await call(t, PAGE.fillCode(code)).catch(() => ({ ok: false }));
      if (!r.ok) return false;
      await new Promise((res) => setTimeout(res, 1200));
      await settle(t);
      return true;
    } finally {
      t.filling = false;
    }
  };
  if (what === 'code') {
    const saved = logins().secretFor(host);
    const totp = require('./totp.cjs');
    const secret = saved && saved.totp ? totp.parse(saved.totp) : null;
    if (secret) {
      hide(t, secret.secret);
      // (A code about to change is waited out: the site would get it a moment too late.)
      if (totp.left(secret) < 2500) await new Promise((res) => setTimeout(res, totp.left(secret) + 200));
      if (await typeIn(totp.code(secret))) {
        const page = await read(t.id);
        if (!page.code) return { done: true, how: 'authenticator', page };
      }
    }
  }
  const hit = await codes().waitFor({ host, since, want: what === 'link' ? 'link' : 'any', maxMs, isStopped });
  if (hit && hit.code && (await typeIn(hit.code))) {
    const page = await read(t.id);
    return { done: !page.code, how: 'email', page };
  }
  if (hit && hit.link) {
    const page = await open(hit.link, t.id);
    return { done: true, how: 'email', page };
  }
  return { done: false, how: '', page: await read(t.id) };
}
/** Whether Kea can read a code or a link from the person's email now (a mailbox is connected with reading allowed). */
const canReadCodes = () => codes().available();

/**
 * On a page that sets an authenticator up (a QR code, or a setup key to type in by hand): keep the secret with the
 * site's sign-in in the password store and type the first code. From then on Kea signs in there with no one's help.
 * → { ok, username } or { error }. The secret goes from the page to the store, and nowhere else.
 */
async function setUpTwoStep(id) {
  const t = tabOf(id);
  const host = (() => {
    try {
      return new URL(t.win.webContents.getURL()).hostname;
    } catch {
      return '';
    }
  })();
  const saved = logins().secretFor(host);
  if (!saved) return { error: `Kea has no saved sign-in for ${siteOf(host)} to keep an authenticator with. Sign in first (browser_sign_in).` };
  const totp = require('./totp.cjs');
  const raw = await call(t, PAGE.totpSetup()).catch(() => '');
  const secret = totp.parse(raw);
  if (!secret) return { error: 'Kea couldn’t find an authenticator setup key on this page. If the page only shows a QR code, look for its “can’t scan?” or “enter the key by hand” link, click it, and call this again.' };
  hideKey(t, secret.secret);
  hide(t, String(raw));
  logins().setTotp(saved.site, saved.username, /^otpauth:/i.test(String(raw)) ? String(raw) : secret.secret);
  t.filling = true;
  let filled = false;
  try {
    const code = totp.code(secret);
    hide(t, code);
    const r = await call(t, PAGE.fillCode(code)).catch(() => ({ ok: false }));
    filled = !!r.ok;
    if (filled) {
      await new Promise((res) => setTimeout(res, 1200));
      await settle(t);
    }
  } finally {
    t.filling = false;
  }
  return { ok: true, username: saved.username, filled, page: await read(t.id) };
}

/**
 * Open a new account's boxes on the sign-up page a tab shows: the email (or user name) and a password Kea makes,
 * kept in the vault at once as an account Kea opened. The page's own button is left for the caller to press.
 * → { filled: [...], username } or { error }. The password goes to the page and the vault, and nowhere else.
 */
async function signUp(id, email) {
  const t = tabOf(id);
  const host = (() => {
    try {
      return new URL(t.win.webContents.getURL()).hostname;
    } catch {
      return '';
    }
  })();
  const user = String(email || '').trim();
  if (!user) return { error: 'There’s no email to open the account with.' };
  if (!logins().available()) return { error: 'Windows can’t protect saved passwords on this PC right now, so Kea won’t make an account it couldn’t sign in to again.' };
  const password = logins().generate();
  t.filling = true;
  let r;
  try {
    r = await call(t, PAGE.signUp(user, password)).catch(() => ({ ok: false }));
  } finally {
    // (The page's button is pressed next, by Kea: what goes off with it is Kea's own filling too.)
    setTimeout(() => (t.filling = false), 8000);
  }
  if (!r.ok) return { error: 'Kea couldn’t find a password box on this page. Open the site’s sign-up page first (its Sign up or Create account link).' };
  // (A "show password" box would put it in the page's text: it is never read back.)
  hide(t, password);
  const saved = logins().save(siteOf(host), r.user || user, password, { made: true });
  return { filled: r.filled, username: saved.username, site: saved.site };
}

// ---------- A checkout, for Kea's own code (checkout.cjs) ----------
// Nothing here is a tool: an AI reaches a purchase only through browser_checkout, which shows the person the
// approval card. These run in the main process, before the card (the look) and after the person's Approve (the rest).
/** Every frame of a tab's page, the main one first: a checkout often keeps its card boxes in frames of their own. */
// Where on a checkout page Kea may type a card (2026-12-25): the page itself, a frame of the page's own site, and
// a frame of a payment provider on this short fixed list (the hosts their card boxes are served from). Any other
// frame gets nothing, whatever boxes it shows: an advert or an embedded page that draws card boxes is not paid.
// (Stripe's and Square's are the frame hosts their own Content Security Policy pages name; Braintree's hosted
// fields are served from assets.braintreegateway.com.)
const CARD_PROVIDERS = ['js.stripe.com', '.js.stripe.com', '.braintreegateway.com', '.adyen.com', '.paypal.com', 'pay.google.com', '.squareup.com', 'web.squarecdn.com'];
let standInProviders = []; // (tests: a stand-in provider's host on this PC)
const hostIn = (host, list) => list.some((p) => (p.startsWith('.') ? host.endsWith(p) && host.length > p.length : host === p));
/**
 * May a card go into a frame of `frameOrigin` on a page of `topOrigin`? → 'site' (the page's own site: its host,
 * or a subdomain of it, over the same kind of connection), 'provider', or '' (no).
 */
function cardFrameKind(topOrigin, frameOrigin) {
  let top;
  let f;
  try {
    top = new URL(String(topOrigin));
    f = new URL(String(frameOrigin));
  } catch {
    return '';
  }
  // (Only over https, the page and the frame both. A development copy's own stand-in pages on this PC are plain
  // http: `plainOk`.)
  const plain = plainOk(top) && plainOk(f);
  if (!plain && (f.protocol !== 'https:' || top.protocol !== 'https:')) return '';
  const host = f.hostname.toLowerCase();
  const own = top.hostname.toLowerCase().replace(/^www\./, '');
  if (f.protocol === top.protocol && (host === own || host === `www.${own}` || host.endsWith(`.${own}`))) return 'site';
  if (f.protocol === 'https:' && hostIn(host, CARD_PROVIDERS)) return 'provider';
  if (standInProviders.length && testing() && hostIn(host, standInProviders)) return 'provider';
  return '';
}
/** A checkout page on plain http that Kea's own checks may use: a development copy with local pages allowed, on this PC only. */
function plainOk(url) {
  try {
    const u = url instanceof URL ? url : new URL(String(url));
    return u.protocol === 'http:' && /^(127\.0\.0\.1|localhost)$/.test(u.hostname) && testing();
  } catch {
    return false;
  }
}
// The pages a checkout may go on to for the card, besides the site that was approved: the payment providers above,
// and the checkout pages they host for a shop.
const CHECKOUT_PROVIDERS = ['checkout.stripe.com'];
/** Is `host` a payment provider's? (The second page of a purchase may be there: checkout.cjs.) */
const payHost = (host) => {
  const h = String(host || '').toLowerCase();
  return hostIn(h, CARD_PROVIDERS) || hostIn(h, CHECKOUT_PROVIDERS) || (standInProviders.length > 0 && testing() && hostIn(h, standInProviders));
};
/**
 * A tab's frames with which of them a card may go into: [{ frame, ok }]. The page itself is first. A frame is
 * allowed when it is the page's own site's or a payment provider's (cardFrameKind) AND every frame it sits in, up to
 * the page, is the page's own site's: a provider's frame inside an advert's frame gets nothing.
 */
const cardFrames = (t) => {
  const all = framesOf(t);
  const main = all[0];
  const top = main ? String(main.origin || '') : '';
  return all.map((frame, i) => {
    let ok = i === 0;
    try {
      // (A frame's true origin, not its address: an empty or made-up frame has none of its own and gets nothing.)
      if (i > 0) {
        ok = !!cardFrameKind(top, String(frame.origin || ''));
        let p = frame.parent;
        for (let n = 0; ok && p !== main; p = p.parent, n++) if (!p || n > 20 || cardFrameKind(top, String(p.origin || '')) !== 'site') ok = false;
      }
    } catch {
      ok = false;
    }
    return { frame, ok };
  });
};
const framesOf = (t) => {
  try {
    const main = t.win.webContents.mainFrame;
    return [main, ...main.framesInSubtree.filter((f) => f !== main)].slice(0, 30);
  } catch {
    return [];
  }
};
const inFrame = (frame, js, ms = 6000) => {
  let timer;
  return Promise.race([Promise.resolve().then(() => frame.executeJavaScript(js, true)), new Promise((res) => (timer = setTimeout(() => res(null), ms)))])
    .catch(() => null)
    .finally(() => clearTimeout(timer));
};
/**
 * A checkout page as code reads it: its pay button (`target`: the one an AI named, or none for the page's own), the
 * text the price is read from, and which card boxes it shows.
 * → { ok, tab, url, button, link, near, text, cardBoxes: [kinds], cardEmpty } or { ok: false, url }.
 */
async function checkoutLook(id, target) {
  const t = tabOf(id);
  if (t.own) throw new Error(`Tab ${t.id} is the person’s own ${t.own} window: paying there is theirs to do.`);
  const r = await call(t, PAGE.checkout(target === undefined || target === null || target === '' ? '' : targetOf(target)));
  if (!r || !r.ok) return { ok: false, tab: t.id, url: (r && r.url) || t.win.webContents.getURL() };
  const has = new Set();
  let empty = false;
  // (Card boxes in a part of the page Kea doesn't recognise: never counted, never filled. The person is told.)
  let elsewhere = false;
  for (const { frame, ok } of cardFrames(t)) {
    const b = await inFrame(frame, PAGE.cardBoxes());
    if (!ok) {
      if (b && b.has && b.has.some((k) => /^(number|cvc|exp)/.test(k))) elsewhere = true;
      continue;
    }
    for (const k of (b && b.has) || []) has.add(k);
    if (b && b.has && b.has.includes('number') && b.empty) empty = true;
  }
  return { ok: true, tab: t.id, url: r.url, title: scrub(t, r.title), button: r.button, buttonText: scrub(t, r.buttonText || ''), link: !!r.link, near: scrub(t, r.near), text: scrub(t, r.text), typed: Array.isArray(r.typed) ? r.typed : [], cardBoxes: [...has], cardEmpty: empty, cardElsewhere: elsewhere };
}
/**
 * Fill the person's card into the checkout's boxes, in whichever frames they are. `card`: a whole line of the
 * store (vault.cjs cards.secret); `cvc`: the security code for this purchase. What is typed is never read back from
 * the tab. → { filled: [kinds] }.
 */
async function checkoutFill(id, card, cvc) {
  const t = tabOf(id);
  const [mm, yy] = String(card.exp || '').split('/');
  const a = card.address || {};
  const values = { number: card.number, cvc: String(cvc || ''), exp: `${mm}/${yy}`, expMonth: mm, expYear: yy, expYear4: `20${yy}`, name: card.name, line1: a.line1 || '', line2: a.line2 || '', city: a.city || '', region: a.region || '', postal: a.postal || '', country: a.country || '' };
  hideKey(t, card.number);
  if (String(cvc || '').length >= 4) hide(t, cvc);
  t.cardFilled = true;
  // (What goes off with the form is Kea's own filling: nothing of it is kept as a sign-in the person typed.)
  t.filling = true;
  t.seen = null;
  clearTimeout(t.fillingOff);
  t.fillingOff = setTimeout(() => (t.filling = false), 30_000);
  const filled = new Set();
  // (Only the page itself, a frame of its own site and a known payment provider's frame: cardFrames.)
  for (const { frame, ok } of cardFrames(t)) {
    if (!ok) continue;
    const r = await inFrame(frame, PAGE.fillCard(values));
    for (const k of (r && r.filled) || []) filled.add(k);
  }
  return { filled: [...filled] };
}
/** Empty the card boxes Kea filled: a purchase that ended unpaid leaves no card behind in the page. */
async function checkoutClear(id) {
  const t = tabs.get(Number(id));
  if (!t || t.win.isDestroyed()) return false;
  for (const f of framesOf(t)) await inFrame(f, PAGE.clearCard());
  return true;
}
/** Press the pay button the checkout was read with. Only checkout.cjs calls this, after the person's Approve. → the page after. */
async function checkoutPress(id, button) {
  const t = tabOf(id);
  const r = await call(t, PAGE.pressPay(button));
  if (!r || !r.ok) return { ok: false, disabled: !!(r && r.disabled) };
  await settle(t);
  t.seen = null;
  return { ok: true, pressed: r.name, page: await read(t.id).catch(() => null) };
}
/** Whether a tab is still there. */
const alive = (id) => {
  const t = tabs.get(Number(id));
  return !!t && !t.win.isDestroyed();
};

// ---------- Kea's line in a window, and handing over ----------
const testing = () => {
  try {
    return !require('electron').app.isPackaged && allowLocal();
  } catch {
    return false;
  }
};
function sendStrip(t) {
  try {
    if (!t.win.isDestroyed()) t.win.webContents.send('keaBrowser:strip', t.strip ? { ...t.strip, ...(testing() ? { trust: 'test' } : {}) } : null);
  } catch {}
}
/** Kea's line at the bottom of a tab: { text } (what Kea is doing), or { need, choice? } (what the person does). null: none. */
function setStrip(id, strip) {
  const t = tabOf(id);
  t.strip = strip && (strip.text || strip.need) ? { text: String(strip.text || '').slice(0, 160), need: String(strip.need || '').slice(0, 160), ...(strip.choice ? { choice: { id: String(strip.choice.id), label: String(strip.choice.label).slice(0, 60) } } : {}) } : null;
  sendStrip(t);
  const words = t.strip ? (t.strip.need ? `Kea needs you: ${t.strip.need}` : t.strip.text) : '';
  if (!t.win.isDestroyed()) t.win.setTitle(words ? `Kea: ${words}`.replace(/^Kea: Kea needs you/, 'Kea needs you') : 'Kea browser');
}
/**
 * Hand a tab to the person for one thing, and wait until it is done.
 *   what    'signin' | 'code' | 'captcha' | 'consent' | a control's number or name | 'page' (anything on this page)
 *   need    the words for Kea's line ("type the code from your email")
 *   choice  { id, label }: one button on Kea's line (e.g. "Make me an account")
 *   back    the line to go back to after ({ text })
 * → { page, done, choice?, closed? }: `choice` when the button was pressed, `closed` when the person shut the window.
 */
async function handOver(id, { what = 'page', need = '', choice = null, back = null, maxMs = 10 * 60_000, isStopped, keepOpen = false } = {}) {
  const t = tabOf(id);
  const wasShown = t.win.isVisible();
  t.personDone = false;
  t.answered = '';
  const startUrl = t.win.webContents.getURL();
  const mark = async () => (await call(t, PAGE.highlight(what === 'page' ? '' : what)).catch(() => ({ found: false }))).found;
  let outlined = await mark();
  setStrip(id, { need: need || 'this page needs you', ...(choice ? { choice } : {}) });
  t.win.show();
  t.win.focus();
  const t0 = Date.now();
  let out = { done: false };
  let loops = 0;
  while (Date.now() - t0 < maxMs && !t.win.isDestroyed()) {
    if (t.personDone) {
      out = { done: false, closed: true };
      break;
    }
    if (t.answered) {
      out = { done: true, choice: t.answered };
      break;
    }
    if (isStopped && isStopped()) break;
    await new Promise((res) => setTimeout(res, 700));
    loops++;
    const r = await call(t, PAGE.read(0)).catch(() => null);
    if (!r) continue;
    const moved = r.url !== startUrl;
    const still = what === 'signin' ? r.signIn : what === 'code' ? r.code : what === 'captcha' ? r.captcha : !moved && (outlined ? await call(t, PAGE.outlined()).catch(() => true) : true);
    if (!still && loops > 1) {
      out = { done: true };
      break;
    }
    // (A new page that still needs the same thing: outline it again there.)
    if (moved && still && !(await call(t, PAGE.outlined()).catch(() => true))) outlined = await mark();
  }
  if (!t.win.isDestroyed()) {
    await call(t, PAGE.highlight('')).catch(() => {});
    setStrip(id, back);
    if (!wasShown && !keepOpen) t.win.hide();
    await settle(t);
  }
  t.answered = '';
  return { ...out, page: t.win.isDestroyed() ? null : await read(t.id).catch(() => null) };
}

/** Bring a tab up where the person can watch Kea work in it (a connecting run's window). */
function show(id) {
  const t = tabOf(id);
  t.personDone = false;
  t.win.show();
  t.win.focus();
  return { shown: t.id };
}
function list() {
  return [...tabs.values()].filter((t) => !t.win.isDestroyed()).map((t) => ({ tab: t.id, own: t.own || '', url: t.win.webContents.getURL(), title: t.win.webContents.getTitle(), showing: t.win.isVisible() }));
}
/** Close a tab of the browser. The person's own window is theirs to close: → false. */
function close(id) {
  const t = tabs.get(Number(id));
  if (!t || t.own) return false;
  tabs.delete(t.id);
  t.closing = true;
  try {
    if (!t.win.isDestroyed()) t.win.destroy();
  } catch {}
  return true;
}
/** Sign out of every site in the Kea browser (Settings): its cookies and storage go. */
async function signOutAll() {
  for (const id of [...tabs.keys()]) close(id);
  await session().clearStorageData();
  return true;
}

function register() {
  const { ipcMain } = require('electron');
  const { handleApp } = require('../ipc/ipcGuard.cjs');
  handleApp(ipcMain, 'keaBrowser:op', async (_e, op, a = {}) => {
    try {
      a = a || {};
      switch (op) {
        // (Only Settings → AI & tools → Kea browser: the person's own clicks. The window can't drive the browser:
        // its tools run in the main process, logins/browserTools.cjs.)
        case 'logins':
          return { ok: true, value: logins().list() };
        case 'removeLogin':
          return { ok: true, value: logins().remove(a.site, a.username) };
        // (Saved passwords from Chrome, Edge or Firefox: the person picks the file the browser exported.)
        case 'importPasswords': {
          const { dialog, shell, BrowserWindow } = require('electron');
          const pick = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow() || undefined, { title: 'Choose the passwords file your browser exported', properties: ['openFile'], filters: [{ name: 'Passwords file', extensions: ['csv'] }] });
          if (pick.canceled || !pick.filePaths[0]) return { ok: true, value: null };
          return { ok: true, value: await require('./passwordImport.cjs').importFile(pick.filePaths[0], { store: logins(), trash: (f) => shell.trashItem(f) }) };
        }
        case 'syncStatus': {
          const s = require('./vaultSync.cjs').main();
          if (a.now) await s.pass();
          return { ok: true, value: s.status() };
        }
        case 'syncCode':
          return { ok: true, value: require('./vaultSync.cjs').main().code() };
        case 'syncUseCode': {
          const r = await require('./vaultSync.cjs').main().useCode(a.code);
          if (!r.ok) throw new Error(r.error);
          return { ok: true, value: require('./vaultSync.cjs').main().status() };
        }
        case 'signOutAll':
          return { ok: true, value: await signOutAll() };
        // (Payment cards, in the same store: only the brand and the last four digits come back, ever.)
        case 'cards':
          return { ok: true, value: logins().cards.list() };
        case 'saveCard':
          return { ok: true, value: logins().cards.save(a.card && typeof a.card === 'object' ? a.card : {}, String(a.id || '')) };
        case 'removeCard':
          return { ok: true, value: logins().cards.remove(String(a.id || '')) };
        // (The page in front of the person, for the chat they are typing in: frontPage.cjs. Its address only.)
        case 'front':
          return { ok: true, value: require('./frontPage.cjs').context() };
        default:
          throw new Error(`Unknown Kea browser operation “${op}”.`);
      }
    } catch (e) {
      return { ok: false, error: String(e?.message || e).replace(/^Error: /, '') };
    }
  });
}

/** Outline one thing in a tab ('code', 'captcha', 'signin', 'consent', a control; '' takes it away). → whether it was found. */
const outline = (id, what) => call(tabOf(id), PAGE.highlight(what)).then((r) => !!(r && r.found), () => false);
/** A tab's window (the connect flow's own checks and screenshots; null when it is gone). */
const windowOf = (id) => {
  const t = tabs.get(Number(id));
  return t && !t.win.isDestroyed() ? t.win : null;
};
/** Whether the person shut a tab's window (it hides; the tab stays until it is closed). */
const shutByPerson = (id) => !!(tabs.get(Number(id)) || {}).personDone;

module.exports = { _test: { cardProviders: (list) => (standInProviders = Array.isArray(list) ? list.map(String) : []), cardFrames }, cardFrameKind, CARD_PROVIDERS, CHECKOUT_PROVIDERS, payHost, plainOk, mayPay, register, PAGE, acts, handsIn, adopt, front, pick, ownOf, PAYS_AFTER_APPROVAL, checkoutLook, checkoutFill, checkoutClear, checkoutPress, alive, siteOf, siteMatches, MAX_TABS, PART, open, read, scroll, fullText, inPage, click, type, signIn, signUp, verify, canReadCodes, setUpTwoStep, show, handOver, setStrip, close, list, loginFor, windowOf, shutByPerson, onKept, logins, allowBack, outline, session };
