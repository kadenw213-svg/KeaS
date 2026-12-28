// The public terms page (site/terms/index.html, published by .github/workflows/pages.yml). The terms people agree to
// are the Kea account server's (KeaC server/terms/terms.json): the app shows those, and this page is the same text
// for anyone reading on the web. Version 2026-12-25.1: the included AI only sets things up (11, 11b), Kea installs
// and signs in to the AI programs (11d), and Kea pays only after the person approved that one purchase (11e).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const page = fs.readFileSync(path.join(root, 'site', 'terms', 'index.html'), 'utf8').replace(/\r\n/g, '\n');
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

test('the terms page says Kea and the Kea account throughout', () => {
  assert.doesNotMatch(page, /KeaS|Kea Hub|\bHub\b|KeaC/);
  assert.match(page, /<p class="note">Version 2026-12-28\.1\./);
  assert.match(page, /These terms cover your Kea account, the Kea cloud, and the official Kea apps\./);
});

test('the terms page says what Kea does for the person, what stays with them, and whose responsibility it is', () => {
  const at = page.indexOf('<h2 id="acting">11c. When Kea acts for you</h2>');
  assert.ok(at > 0);
  const acting = page.slice(at, page.indexOf('<h2 id="ai-programs">'));
  for (const says of [
    /makes accounts for you on other services/,
    /ticks their terms and agreement boxes\. You are the one agreeing to those terms/,
    /signs in to your accounts/,
    /reads your connected email for verification links and sign-in codes/,
    /A code is used once\. It is not shown to the AI and is not kept\./,
    /It pays for something only after you approve that one purchase in Kea's window \(section 11e\)/,
    /Approving a purchase\. Kea pays only after your own press on Approve for that one purchase/,
    /Kea doesn't solve them/,
    /Captchas/,
    /it asks you once/,
    /You are responsible for following the rules of every service Kea uses for you/,
    /The developer is not responsible or liable for that/
  ])
    assert.match(acting, says);
});

test('the terms page: the included AI only sets things up, Kea installs and signs in to the AI programs, and pays only after an approval', () => {
  assert.doesNotMatch(page, /Kea never pays for anything|never enters payment details|included AI answers instead|small fallback/);
  const part = (id, next) => page.slice(page.indexOf(`<h2 id="${id}">`), page.indexOf(`<h2 id="${next}">`));
  const ai = part('ai', 'shared-claude');
  assert.match(ai, /The chat and every AI feature run on an AI of your own/);
  assert.match(ai, /under your AI provider's terms/);
  const included = part('shared-claude', 'acting');
  for (const says of [/has one job: setting things up for you/, /one-time allowance of set-up help\. It does not refill/, /you finish by hand/]) assert.match(included, says);
  const programs = part('ai-programs', 'purchases');
  assert.ok(programs.startsWith('<h2 id="ai-programs">11d. AI programs Kea installs and signs in to</h2>'));
  for (const says of [/downloads the program from its maker/, /signs in to your account with your Kea account's email address/, /Kea makes one with that email/, /agrees to the maker's terms for you/, /reads your connected email for the sign-in code or link/]) assert.match(programs, says);
  const buying = part('purchases', 'acceptable-use');
  assert.ok(buying.startsWith('<h2 id="purchases">11e. Purchases you approve</h2>'));
  for (const says of [
    /pays for something only after you approve that one purchase/,
    /read from the checkout page by Kea's own code/,
    /If the price has changed, Kea stops and nothing is paid/,
    /It can only leave the purchase waiting for you in Kea/,
    /stored encrypted in Kea's password store on your computer/,
    /sealed on your computer first/,
    /The AI never gets your card details/,
    /A purchase is between you and the seller/
  ])
    assert.match(buying, says);
  assert.match(part('parent-sign-off', 'third-party'), /before Kea's included AI sets anything up for you/);
});

test('the terms page keeps payroll safety as the code has it', () => {
  const payroll = page.slice(page.indexOf('<h2 id="payroll">'), page.indexOf('<h2 id="ai">'));
  assert.match(payroll, /Kea never holds, moves or receives money, and never files taxes for anyone/);
  assert.match(payroll, /Kea won't finalize a pay run on unverified tables/);
  assert.match(payroll, /A pay run is finalized only by a person/);
  assert.match(payroll, /The employer is always the employer of record/);
});

test('the terms page is the Kea account server’s terms, section for section (when KeaC is beside this repo)', (t) => {
  const dirs = [process.env.KEA_COMPAT_KEAC_DIR, process.env.KEAC_DIR, path.join(root, '..', 'KeaC')].filter(Boolean);
  const file = dirs.map((d) => path.join(d, 'server', 'terms', 'terms.json')).find((f) => fs.existsSync(f));
  if (!file) return void t.diagnostic('KeaC is not beside this repo: the page was not compared with the terms people agree to');
  const terms = JSON.parse(fs.readFileSync(file, 'utf8'));
  // (A KeaC that has not taken this version yet has older terms: nothing to compare until both are released.)
  if (terms.label !== /Version ([\d.-]+)\./.exec(page)[1]) return void t.diagnostic(`KeaC there has terms ${terms.label}: the page was not compared`);
  assert.deepEqual([...page.matchAll(/<h2 id="([a-z0-9-]+)">/g)].map((m) => m[1]), terms.sections.map((s) => s.id));
  for (const s of terms.sections) {
    assert.ok(page.includes(`<h2 id="${s.id}">${esc(s.title)}</h2>`), `title of ${s.id}`);
    for (const line of s.body.split('\n').filter((l) => l.trim())) assert.ok(page.includes(`>${esc(line.replace(/^- /, ''))}<`), `${s.id}: ${line.slice(0, 60)}`);
  }
});
