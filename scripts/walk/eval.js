// The harness walk's page script (scripts/walk.cjs runs it through KEA_EVAL, with window.__walkCfg set first).
// It opens the chat home and the bar, every workspace and place on the left side, notes, each School view, each editor
// (one with its chat and the Context panel) and every Settings page,
// and asks the main process for a screenshot of each (electron/core/app/devWalk.cjs). It only clicks what a person can click
// and uses the hooks the app already leaves for harnesses (window.__kea, window.__keaScholar), so it works on a built
// copy. A place that can't be opened is recorded in `failed` and the walk goes on.
(async () => {
  const cfg = window.__walkCfg || {};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (fn, ms = 15000) => {
    const t = Date.now();
    while (Date.now() - t < ms) {
      try {
        const v = fn();
        if (v) return v;
      } catch {}
      await sleep(100);
    }
    return null;
  };
  const q = (s) => document.querySelector(s);
  const qa = (s) => [...document.querySelectorAll(s)];
  const shown = (e) => !!e && e.getClientRects().length > 0;
  const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const tabs = () => window.__kea.useTabs().getState();

  const failed = [];
  const done = [];
  const waiting = new Map();
  window.__walkShot = (name) => waiting.get(name)?.();
  /** Wait for spinners to go, then have the main process save <name>.png. */
  const shot = async (name, settle = 600) => {
    await sleep(settle);
    await waitFor(() => !qa('.spinner').some(shown), 8000);
    await sleep(150);
    await new Promise((res) => {
      waiting.set(name, res);
      console.debug(`[walk:shot] ${name}`);
      setTimeout(res, 20000);
    });
    done.push(name);
  };
  /** One place: do what opens it, then take its screenshot. What went wrong is kept; the screenshot is taken anyway. */
  const step = async (name, open, settle) => {
    try {
      await open();
    } catch (e) {
      failed.push(`${name}: ${String(e?.message || e)}`);
    }
    await shot(name, settle);
  };
  const need = (v, what) => {
    if (!v) throw new Error(`${what} not found`);
    return v;
  };
  const esc = async () => {
    for (let i = 0; i < 3 && q('.scrim, .popover'); i++) {
      (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await sleep(200);
    }
  };
  const tid = (id) => q(`[data-testid="${id}"]`);
  const tids = (prefix) => qa(`[data-testid^="${prefix}"]`);

  need(await waitFor(() => window.__kea && tid('left-side') && tid('chat'), 30000), 'the app (window.__kea, the left side and the chat home)');

  let n = 1;
  const num = () => String(n++).padStart(2, '0');

  // ---------- Setting up an AI of the person's own (scripts/walk.cjs --setup; docs/contracts/stage3.md 3C and stage15.md 10) ----------
  // (Stand-ins for the downloads, the program, its maker's site and shop and the AI that works the pages; a card
  // network's test number. Nothing real is downloaded, signed in to or charged.)
  if (cfg.setup) {
    const asked = new Map();
    let askN = 0;
    window.__walkPage = (id, r) => asked.get(id)?.(r);
    const main = (o) =>
      new Promise((res) => {
        const id = `setup${++askN}`;
        asked.set(id, res);
        console.debug(`[walk:page] ${JSON.stringify({ id, ...o })}`);
        setTimeout(() => res({ ok: false, error: 'the main process did not answer' }), 20000);
      });
    const typeIn = (el, text) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, text);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const line = () => tid('connect-line')?.textContent || '';
    // No AI of their own yet: the chat's first card offers to set one up.
    await step(`${num()}-setup-no-ai`, async () => {
      const card = need(await waitFor(() => tid('ai-setup'), 15000), 'the set-up card in the chat');
      if (!/Kea needs an AI of your own/.test(card.textContent)) throw new Error(`the card says “${card.textContent}”`);
      if (/never pays/i.test(card.textContent)) throw new Error('the card still says Kea never pays');
    });
    // Claude: Kea gets the program and signs in by itself.
    await step(`${num()}-setup-connecting`, async () => {
      need(tid('ai-setup-claude-code'), 'Claude on the set-up card').click();
      need(await waitFor(() => /Getting Claude Code|Setting Claude Code up|Signing in/.test(line()), 30000), `Kea getting Claude Code (the line says “${line()}”)`);
    }, 200);
    // The account has no plan Claude Code runs on: one line asks, over the approval card.
    await step(`${num()}-setup-plan-needed`, async () => {
      need(await waitFor(() => tid('purchase-card') && /Set it up\?/.test(line()), 90000), `the approval card under the question (the line says “${line()}”)`);
      if (line() !== 'Claude Code needs Claude Pro, $20/month. Set it up?') throw new Error(`the line says “${line()}”`);
      const text = tid('purchase-card').textContent;
      for (const re of [/Claude Pro/, /\$20\.00/, /a month/, /to 127\.0\.0\.1/]) if (!re.test(text)) throw new Error(`the approval card says “${text}”: no ${re}`);
      if (tid('connect-plans') || /See .* plans|Check again|never pays/i.test(tid('ai-setup').textContent)) throw new Error('the old “See plans / Check again” card is still there');
      if ((await window.api.pay.history()).value.length) throw new Error('something was paid before the person approved');
    }, 700);
    // No card saved yet, and the plan's own page has no boxes for one: the first Approve goes on to the checkout,
    // which asks for a card, and the card is added on the approval card itself. Nothing is paid yet.
    await step(`${num()}-setup-card-added`, async () => {
      // (A script's click is not the person's: nothing happens.)
      tid('purchase-approve').click();
      await sleep(500);
      if (tid('card-form') || (await window.api.pay.history()).value.length) throw new Error('a script’s click on Approve was taken');
      const first = await main({ press: '[data-testid="purchase-approve"]' });
      need(first?.ok, `a real click on Approve (${first?.error || ''})`);
      need(await waitFor(() => tid('card-form'), 30000), 'the card form on the approval card');
      if ((await window.api.pay.history()).value.length) throw new Error('something was paid with no card');
      for (const [k, v] of Object.entries({ number: '4242 4242 4242 4242', exp: '12/30', name: 'Sam Rivera', line1: '1 Test Street', city: 'Testville', region: 'CA', postal: '90210', country: 'United States', cvc: '737' })) if (tid(`card-${k}`)) typeIn(tid(`card-${k}`), v);
      need(tid('card-save'), 'Save card').click();
      need(await waitFor(() => !tid('card-form') && /Visa ending 4242/.test(tid('purchase-card')?.textContent || ''), 8000), 'the saved card on the approval card');
      if (tid('purchase-cvc') && !tid('purchase-cvc').value) typeIn(tid('purchase-cvc'), '737');
      await sleep(200);
      if (/4242 ?4242 ?4242|Sam Rivera|Test Street/.test(tid('ai-setup').textContent)) throw new Error('the card shows more than its brand and last four digits');
    }, 500);
    // The person's own click on Approve: paid once, the program asked again, Claude connected.
    await step(`${num()}-setup-approved`, async () => {
      const r = await main({ press: '[data-testid="purchase-approve"]' });
      need(r?.ok, `a real click on Approve (${r?.error || ''})`);
      need(await waitFor(() => tid('purchase-card')?.getAttribute('data-state') === 'paid' || !tid('ai-setup'), 30000), `the card saying it was bought (it says: ${tid('purchase-card')?.textContent})`);
    }, 100);
    await step(`${num()}-setup-ready`, async () => {
      need(await waitFor(() => !tid('ai-setup'), 60000), `the set-up card gone once Claude is connected (it says: ${tid('ai-setup')?.textContent})`);
      const hist = (await window.api.pay.history()).value;
      if (hist.length !== 1 || hist[0].amount !== '$20.00' || hist[0].every !== 'month' || hist[0].card !== 'Visa ending 4242') throw new Error(`the purchase log has ${JSON.stringify(hist)}`);
      const st = await window.api.aiEngine.status?.('claude-code');
      if (st && !(st.installed && st.loggedIn)) throw new Error(`Claude Code’s status is ${JSON.stringify(st)}`);
    }, 900);
    const out = { shots: done.length, failed, goTimes: {} };
    console.debug(`[walk:done] ${JSON.stringify(out)}`);
    await sleep(300);
    return out;
  }

  // ---------- Where work needs an AI of the person's own (scripts/walk.cjs --own-ai) ----------
  // (No AI is set up and none is asked. With an account server: the walk's account is one the owner marked.)
  if (cfg.ownAi) {
    const an = num();
    // (Words from before the included AI only set things up. Spelled in pieces, so the repo's own check for them,
    // test/repo/noOldAiWords.test.mjs, doesn't find them in this file.)
    const OLD = new RegExp(['shared' + ' Claude', 'Use my own' + ' Claude(?! plan)', 'Kea' + ' Plus', 'or your own Claude plan[)]', 'Ask for 25' + ' more questions', 'Included with' + ' your Kea account'].join('|'));
    const clean = (el, what) => {
      const said = OLD.exec(el?.textContent || '');
      if (said) throw new Error(`${what} still says “${said[0]}”`);
    };
    const until = async (fn, ms) => {
      const t = Date.now();
      while (Date.now() - t < ms) {
        const v = await fn().catch(() => null);
        if (v) return v;
        await sleep(200);
      }
      return null;
    };
    const fromSchool = async () => {
      window.__keaScholar.openScholar({ name: 'add' });
      need(await waitFor(() => qa('.add-card').find((b) => shown(b) && /From your school/.test(b.textContent)), 10000), '“From your school” in Add a class').click();
      return need(await waitFor(() => qa('.gate').find((g) => shown(g) && /from your school|Scan your classes/i.test(g.querySelector('h2')?.textContent || '')), 8000), 'what “From your school” opens');
    };
    const settingsPage = async (page) => {
      if (!q('.snav-item')) {
        need(tid('account-menu'), 'the account menu').click();
        need(await waitFor(() => tid('menu-settings'), 3000), 'Settings in the account menu').click();
        need(await waitFor(() => q('.snav-item'), 8000), 'Settings');
      }
      for (const cat of qa('.snav-item')) {
        cat.click();
        await sleep(250);
        const tab = qa('.stab').find((b) => b.textContent.trim() === page);
        if (tab) return tab.click(), sleep(500);
      }
      throw new Error(`no Settings page called ${page}`);
    };
    await step(`${an}-school-add-no-ai`, async () => {
      const gate = await fromSchool();
      need(tid('link-class-site'), 'the class site’s address and Connect (no AI needed)');
      const offer = need(tid('school-needs-ai'), 'the offer to set an AI up');
      if (!/Kea needs an AI of your own for this\. Set one up now\?/.test(offer.textContent)) throw new Error(`the offer says: ${offer.textContent}`);
      if (/Scan your classes with your Kea account|one full scan per class/.test(gate.textContent)) throw new Error('an account the owner did not mark is still offered the scan through the Kea account');
      clean(q('.sch-page'), 'Add a class');
      gate.scrollIntoView({ block: 'start' });
    }, 900);
    await step(`${an}-school-set-up-ai`, async () => {
      need(tid('school-set-up-ai'), '“Set one up”').click();
      need(await waitFor(() => shown(tid('ai-setup')), 8000), 'the chat’s set-up card');
    }, 900);
    await step(`${an}-make-class-no-ai`, async () => {
      window.__keaScholar.openScholar({ name: 'add' });
      need(await waitFor(() => qa('.add-card').find((b) => /Make your own class/.test(b.textContent)), 10000), '“Make your own class”').click();
      const setup = need(await waitFor(() => tid('mk-setup'), 8000), 'what making a class needs');
      if (!/Kea needs an AI of your own for this\. Set one up now\?/.test(setup.textContent)) throw new Error(`it says: ${setup.textContent}`);
      if (q('.mk-setup-ways')) throw new Error('the old list of Claude ways is still there');
      setup.scrollIntoView({ block: 'center' });
    }, 900);
    await step(`${an}-settings-ai`, async () => {
      await settingsPage('AI');
      clean(q('.dialog'), 'Settings → AI');
    }, 700);
    await step(`${an}-settings-ai-advanced`, async () => {
      const more = need(q('.dialog .more-adv'), 'the link that shows the page’s advanced settings');
      more.click();
      await sleep(600);
      clean(q('.dialog'), 'Settings → AI, Advanced');
      if (qa('.dialog select option').some((o) => /^Kea’s AI$|Kea account$/.test(o.textContent.trim()))) throw new Error('Kea’s included AI is still a choice in Settings → AI');
    }, 700);
    await step(`${an}-settings-pipelines-ai`, async () => {
      await settingsPage('Pipelines');
      const pick = need(await waitFor(() => qa('.dialog select').find((s) => [...s.options].some((o) => o.textContent.trim() === 'The AI chosen in Kea')), 5000), 'the AI a pipeline’s builder runs on');
      const names = [...pick.options].map((o) => o.textContent.trim());
      if (names.some((x) => /Kea account|Kea’s AI|included/i.test(x))) throw new Error(`Kea’s included AI is still a choice: ${names.join(', ')}`);
      pick.scrollIntoView({ block: 'center' });
      console.debug(`[walk] the pipeline builder’s AI choices: ${names.join(', ')}`);
    }, 700);
    await esc();
    const open = async (as) => {
      const f = need((cfg.files || []).find((x) => x.as === as), `the walk’s ${as} file`);
      const entry = await window.api.readFile(f.path);
      const id = tabs().addTab({ kind: f.kind, name: entry.name, path: entry.path, data: entry.data });
      need(await waitFor(() => window.__kea.editorRegistry.get(id), 30000), `the ${f.kind} editor`);
      await sleep(1500);
      return id;
    };
    await step(`${an}-sheet-tools-menu`, async () => {
      await open('sheet');
      need(await waitFor(() => qa('button').find((b) => b.textContent.trim() === 'Tools' && shown(b)), 8000), 'the spreadsheet’s Tools menu').click();
      const item = need(await waitFor(() => qa('.menu-item').find((b) => /Ask the AI about the selected cells/.test(b.textContent)), 3000), '“Ask the AI about the selected cells”');
      if (qa('.menu-item').some((b) => /Claude/.test(b.textContent))) throw new Error(`the Tools menu names Claude: ${item.parentElement.textContent}`);
    }, 600);
    await esc();
    await step(`${an}-doc-selection-menu`, async () => {
      await open('doc');
      const para = need(await waitFor(() => qa('.ProseMirror p, [contenteditable="true"] p').find((p) => p.textContent.length > 20), 8000), 'a paragraph in the document');
      const range = document.createRange();
      range.selectNodeContents(para);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      const r = para.getBoundingClientRect();
      for (const type of ['mouseup', 'pointerup']) para.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: r.left + 40, clientY: r.top + 8 }));
      document.dispatchEvent(new Event('selectionchange'));
      const btn = need(await waitFor(() => q('.selm-ai'), 5000), 'the menu above highlighted text');
      if (!/Ask the AI/.test(btn.textContent) || /Claude/.test(btn.textContent + btn.title)) throw new Error(`its AI button says: ${btn.textContent} (${btn.title})`);
    }, 600);
    await esc();
    if (cfg.account) {
      await step(`${an}-school-add-marked-account`, async () => {
        need(tid('account-menu'), 'the account menu').click();
        const signIn = need(await waitFor(() => qa('.menu-item').find((x) => /Sign in with Google/.test(x.textContent)), 3000), 'Sign in with Google in the account menu');
        if (signIn.disabled) throw new Error(`Sign in with Google is off: ${signIn.title}`);
        signIn.click();
        need(await until(async () => (await window.api.hub.status()).value?.signedIn, 20000), 'the walk’s account signed in');
        const me = need(await until(async () => (await window.api.hub.status()).value?.me, 10000), 'the account, from its server');
        if (me.account.accountJobs !== true) throw new Error(`the account server did not say this account is marked: ${JSON.stringify(me.account).slice(0, 300)}`);
        const skip = await waitFor(() => qa('.dialog button, .scrim button').find((b) => b.textContent.trim() === 'Skip'), 3000);
        if (skip) skip.click();
        await sleep(400);
        await esc();
        const gate = await fromSchool();
        need(await waitFor(() => /Scan your classes with your Kea account/.test(gate.textContent), 8000), `the scan through the Kea account, offered to a marked account (it says: ${gate.textContent.slice(0, 300)})`);
        if (tid('school-needs-ai')) throw new Error('a marked account is told it needs an AI of its own');
        clean(q('.sch-page'), 'Add a class, on a marked account');
        gate.scrollIntoView({ block: 'start' });
      }, 1200);
    }
    const out = { shots: done.length, failed, goTimes: {} };
    console.debug(`[walk:done] ${JSON.stringify(out)}`);
    await sleep(300);
    return out;
  }

  // ---------- Paying, after the person approved it (scripts/walk.cjs --pay; docs/contracts/stage15.md, section 10) ----------
  // (The stand-in checkout on this PC, the stand-in engine and a card network's test number: no AI, no real site,
  // no real card, nothing charged.)
  if (cfg.pay) {
    const pn = num();
    const asked = new Map();
    let askN = 0;
    window.__walkPage = (id, r) => asked.get(id)?.(r);
    const main = (o) =>
      new Promise((res) => {
        const id = `pay${++askN}`;
        asked.set(id, res);
        console.debug(`[walk:page] ${JSON.stringify({ id, ...o })}`);
        setTimeout(() => res({ ok: false, error: 'the main process did not answer' }), 20000);
      });
    /** Type into a box the way a person's typing reaches React. */
    const typeIn = (el, text) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, text);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    // (What Kea bought, by its own purchase log; scripts/walk.cjs checks what the stand-in shop took at the end.)
    const bought = async () => (await window.api.pay.history()).value;
    const cardIn = (root) => root && [...root.querySelectorAll('[data-testid="purchase-card"]')].pop();
    // A card, added in Settings → AI & tools → AI → Kea browser → Advanced.
    await step(`${pn}-pay-add-card`, async () => {
      need(tid('account-menu'), 'the account menu').click();
      need(await waitFor(() => tid('menu-settings'), 3000), 'Settings in the account menu').click();
      need(await waitFor(() => qa('.snav-item').find((b) => b.textContent.trim() === 'AI & tools'), 8000), 'the AI & tools category').click();
      const page = await waitFor(() => qa('.stab').find((b) => b.textContent.trim() === 'AI'), 3000);
      if (page) page.click();
      need(await waitFor(() => tid('kea-browser-panel'), 8000), 'the Kea browser panel').open = true;
      need(await waitFor(() => tid('kea-browser-advanced'), 3000), 'its Advanced part').open = true;
      need(await waitFor(() => tid('kea-card-add'), 3000), 'Add a card').click();
      need(await waitFor(() => tid('card-form'), 3000), 'the card form');
      for (const [k, v] of Object.entries({ number: '4242 4242 4242 4242', exp: '12/30', name: 'Sam Rivera', line1: '1 Test Street', city: 'Testville', region: 'CA', postal: '90210', country: 'United States' })) typeIn(need(tid(`card-${k}`), `the ${k} box`), v);
      tid('card-form').scrollIntoView({ block: 'center' });
    }, 700);
    await step(`${pn}-pay-card-saved`, async () => {
      need(tid('card-save'), 'Save card').click();
      const row = need(await waitFor(() => tid('kea-card'), 8000), 'the saved card in the list');
      if (!/Visa ending 4242/.test(row.textContent)) throw new Error(`the list shows “${row.textContent}”`);
      if (/4242 ?4242|12\/30|Sam Rivera|Test Street/.test(q('.dialog')?.textContent || '')) throw new Error('Settings shows more of the card than its brand and last four digits');
      row.scrollIntoView({ block: 'center' });
    }, 700);
    await esc();
    // The approval card, in the chat that asked.
    need(tid('new-chat'), 'New chat').click();
    await sleep(500);
    const chat = tabs().activeId;
    const chatEl = () => tid('chat') || document.body;
    await step(`${pn}-pay-approval-card`, async () => {
      void window.__keaAssistant.ask(chat, `SCENARIO:buy OPEN:${cfg.pay}/site/brightwave/checkout ITEM:Brightwave-Pro Get me Brightwave Pro.`);
      const card = need(await waitFor(() => cardIn(chatEl()), 60000), 'the approval card in the chat');
      need(await waitFor(() => tid('purchase-cvc'), 8000), 'the security code box (this card doesn’t keep its code)');
      const text = card.textContent;
      for (const re of [/Brightwave Pro/, /\$22\.00/, /a month/, /to 127\.0\.0\.1/, /Visa ending 4242/]) if (!re.test(text)) throw new Error(`the approval card says “${text}”: no ${re}`);
      if (/4242 ?4242|Sam Rivera/.test(text)) throw new Error('the approval card shows more of the card than its brand and last four digits');
    }, 700);
    // "Add a card", from the approval card itself.
    await step(`${pn}-pay-approval-add-card`, async () => {
      need(tid('purchase-add-card'), 'Add a card on the approval card').click();
      need(await waitFor(() => cardIn(chatEl())?.querySelector('[data-testid="card-form"]'), 3000), 'the card form on the approval card');
      if (!tid('purchase-approve').disabled) throw new Error('Approve can be pressed while a card is being added');
    }, 500);
    need(qa('[data-testid="card-form"] button').find((b) => b.textContent.trim() === 'Cancel'), 'Cancel on the card form').click();
    await sleep(300);
    // Typed in the chat, said out loud, a script's click, a script's own call: none of them approves.
    await step(`${pn}-pay-not-approved-by-words`, async () => {
      typeIn(need(tid('purchase-cvc'), 'the security code box'), '737');
      await sleep(200);
      const id = (await window.api.pay.list()).value[0]?.id;
      need(id, 'the purchase waiting');
      need(tid('purchase-approve'), 'Approve').click();
      await sleep(600);
      const direct = await window.api.pay.decide(id, { approve: true, card: (await window.api.keaBrowser('cards')).value[0].id, cvc: '737' });
      if (direct.ok || !direct.notUser) throw new Error(`an Approve with no click of the person’s was taken: ${JSON.stringify(direct)}`);
      if ((await bought()).length) throw new Error('something was paid before the person approved');
      if (cardIn(chatEl())?.getAttribute('data-state') !== 'waiting') throw new Error('the card stopped waiting');
    }, 500);
    // The person's own click on Approve: paid once.
    await step(`${pn}-pay-approved`, async () => {
      const r = await main({ press: '[data-testid="purchase-approve"]' });
      need(r?.ok, `a real click on Approve (${r?.error || ''})`);
      need(await waitFor(() => cardIn(chatEl())?.getAttribute('data-state') === 'paid', 30000), `the card saying it was bought (it says: ${cardIn(chatEl())?.textContent})`);
      need(await waitFor(() => !window.__keaAssistant.chatOf(chat).busy, 60000), 'the chat’s answer');
      const said = JSON.stringify(window.__keaAssistant.chatOf(chat).items);
      if (/4242424242424242|"737"|12\/30/.test(said)) throw new Error('the chat holds the card');
      const hist = await bought();
      if (hist.length !== 1 || hist[0].card !== 'Visa ending 4242' || hist[0].amount !== '$22.00' || hist[0].every !== 'month' || !/their own press on Approve/.test(hist[0].approvedBy)) throw new Error(`the purchase log has ${JSON.stringify(hist)}`);
    }, 900);
    // A background job can only queue: its purchase waits under "Waiting for you", in Alerts.
    await step(`${pn}-pay-queued-by-a-job`, async () => {
      const j = await window.api.jobs.start({ goal: `SCENARIO:buy OPEN:${cfg.pay}/site/brightwave/checkout ITEM:Brightwave-Pro-for-the-team Renew the plan.`, title: 'Renew the plan', engine: cfg.engine || 'codex', plan: 'none' }, 'walk-pay');
      if (j && j.ok === false) throw new Error(`the job: ${j.error}`);
      need(tid('place-alerts'), 'Alerts').click();
      const card = need(await waitFor(() => cardIn(tid('needs-purchases')), 90000), 'the queued purchase under Purchases to approve');
      if (!/Brightwave Pro for the team/.test(card.textContent) || !/Asked for by/.test(card.textContent)) throw new Error(`the queued card says “${card.textContent}”`);
      if ((await bought()).length !== 1) throw new Error('the job paid');
      card.scrollIntoView({ block: 'center' });
    }, 900);
    await step(`${pn}-pay-queued-declined`, async () => {
      need(cardIn(tid('needs-purchases'))?.querySelector('[data-testid="purchase-decline"]'), 'Don’t').click();
      need(await waitFor(() => !tid('needs-purchases'), 15000), 'the queued purchase gone after Don’t');
      if ((await bought()).length !== 1) throw new Error('Don’t paid');
    }, 700);
    need(tid('new-chat'), 'New chat').click();
    await sleep(300);
    if (cfg.payOnly) {
      const out = { shots: done.length, failed, goTimes: {} };
      console.debug(`[walk:done] ${JSON.stringify(out)}`);
      await sleep(300);
      return out;
    }
  }

  if (cfg.realClaude) {
    // One small real check (scripts/walk.cjs --real-claude): a document, its chat, one message, the changed document.
    const f = cfg.files.find((x) => x.sidebar);
    const entry = await window.api.readFile(f.path);
    const id = tabs().addTab({ kind: f.kind, name: entry.name, path: entry.path, data: entry.data });
    await step('real-01-document', async () => {
      need(await waitFor(() => window.__kea.editorRegistry.get(id), 30000), 'the editor');
      if (!q('.file-chat')) window.dispatchEvent(new KeyboardEvent('keydown', { key: 'J', ctrlKey: true, shiftKey: true, bubbles: true }));
      need(await waitFor(() => q('.file-chat'), 5000), 'the chat beside the file');
    }, 2000);
    await step('real-02-changed', async () => {
      const read = async () => (await window.__kea.editorRegistry.get(id).ai.getDocument()).full;
      const before = await read();
      void window.__keaAssistant.ask(id, 'In this document, change the word “livable” to “cooler”. Change nothing else.');
      await sleep(3000);
      need(await waitFor(() => !window.__keaAssistant.chatOf(id).busy, 240000), 'the answer');
      const after = await read();
      const items = window.__keaAssistant.chatOf(id).items;
      console.debug(`[walk] real-claude: document ${before === after ? 'UNCHANGED' : /cooler/.test(after) && !/livable/.test(after) ? 'changed as asked' : 'changed'}; items: ${JSON.stringify(items.map((i) => [i.kind, String(i.text || i.label || '').slice(0, 160)]))}`);
      if (!/cooler/.test(after)) throw new Error('the document did not change');
    }, 1500);
    const out = { shots: done.length, failed };
    console.debug(`[walk:done] ${JSON.stringify(out)}`);
    await sleep(300);
    return out;
  }

  // (scripts/walk.cjs --links-only: just the link cards and a workspace's listed documents, a short walk.)
  if (cfg.linksOnly) {
    await linkCards();
    const out = { shots: done.length, failed };
    console.debug(`[walk:done] ${JSON.stringify(out)}`);
    await sleep(300);
    return out;
  }

  // ---------- The chat home, and the bar in both of its uses ----------
  const hn = num();
  await step(`${hn}-home`, async () => need(tid('new-chat'), 'New chat').click(), 1500);
  await step(`${hn}-home-bar-find`, async () => {
    need(tid('side-find'), 'Search or go to').click();
    need(await waitFor(() => tid('bar'), 5000), 'the bar');
  }, 900);
  await esc();
  await step(`${hn}-home-bar-add`, async () => {
    need(tid('chat-add'), 'the + in the message box').click();
    need(await waitFor(() => tid('bar'), 5000), 'the bar');
  }, 900);
  await esc();
  await step(`${hn}-home-context`, async () => {
    need(tid('toggle-context'), 'the Context button').click();
    need(await waitFor(() => tid('context-panel'), 5000), 'the Context panel');
  }, 900);
  tid('toggle-context')?.click();
  await step(`${hn}-home-engine`, async () => {
    need(tid('engine-picker'), 'the engine chip').click();
    need(await waitFor(() => tid('engine-menu'), 5000), 'the engine menu');
  }, 600);
  await esc();
  await step(`${hn}-home-folded`, async () => need(tid('side-fold'), 'the fold button').click(), 600);
  tid('side-fold')?.click();
  await sleep(200);

  // ---------- Workspaces: each one, as it opens ----------
  for (const key of tids('ws-').map((b) => b.dataset.testid).filter((t) => !/^ws-(new|menu)/.test(t))) {
    await step(`${num()}-${slug(key.replace(/^ws-(ws:)?/, '') === 'everything' ? 'ws-home' : key)}`, async () => need(tid(key), key).click(), 1500);
  }
  tid('ws-everything')?.click();
  await sleep(300);

  // ---------- The places ----------
  for (const place of tids('place-').map((b) => b.dataset.testid)) {
    await step(`${num()}-${slug(place)}`, async () => need(tid(place), place).click(), 1500);
    if (place === 'place-files' && tid('files-home-all')) {
      await step(`${num()}-place-files-all`, async () => tid('files-home-all').click(), 1500);
      tid('files-back')?.click();
    }
  }

  // ---------- Notes and what Kea knows about you ----------
  await step(`${num()}-notes`, async () => {
    need(tid('ws-everything'), 'Home').click();
    await sleep(300);
    need(tid('open-notes'), 'Notes').click();
    need(await waitFor(() => tid('notes-page'), 5000), 'the notes page');
  }, 900);
  await step(`${num()}-about-me`, async () => {
    need(tid('account-menu'), 'the account menu').click();
    need(await waitFor(() => tid('menu-about-me'), 3000), 'What Kea knows about you').click();
    need(await waitFor(() => tid('about-me'), 5000), 'the about-me page');
  }, 900);

  // ---------- With something in them: a job that asks, the outbox, the briefing, a playbook, tidied notes ----------
  // (All of it made the way the app makes it, on stand-ins: no AI. Each part that can't be made is recorded.)
  const dn = num();
  const made = async (what, fn) => {
    try {
      return await fn();
    } catch (e) {
      failed.push(`${dn}-data ${what}: ${String(e?.message || e)}`);
      return null;
    }
  };
  const take = async (p) => {
    const r = await p;
    if (r && r.ok === false) throw new Error(r.error || 'refused');
    return r && 'value' in r ? r.value : r;
  };
  need(tid('ws-everything'), 'Home').click();
  need(tid('new-chat'), 'New chat').click();
  await sleep(600);
  const day = (add) => {
    const d = new Date(Date.now() + add * 86_400_000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  await made('today’s events', async () => {
    if (!window.api.personal) return;
    await window.api.personal.save({ title: 'Lifeguard recertification', date: day(0), allDay: false, start: '16:00', end: '17:30', repeat: 'none', remind: [] });
    await window.api.personal.save({ title: 'Pool chemicals order', date: day(2), allDay: true, repeat: 'none', remind: [] });
  });
  await made('a post in the outbox', () => take(window.api.social.add(cfg.postFolder, { platform: 'instagram', format: 'post', title: 'Opening day post', caption: 'The pool opens Saturday at 9. Lessons start Monday: sign up at the front desk.', madeBy: { kind: 'person', name: 'the walk' } })));
  await made('a playbook', () => take(window.api.playbooks.save({ project: '', name: 'Instagram comments', channel: 'Instagram', replyWhen: 'Someone asks about opening hours, lessons or prices.', tone: 'Friendly and short, like the front desk.', never: 'Complaints, refunds, anything about a person’s health.', handOver: 'The same person writes twice, or anyone is upset.' })));
  await made('two notes about the same thing', async () => {
    const body = '- Lessons start on Monday morning.\n- The pool opens at 9 on Saturday.\n- Guards rotate every 30 minutes.';
    await window.api.vault('notes:write', { project: '', title: 'Opening week', body, by: 'kea' });
    await window.api.vault('notes:write', { project: '', title: 'Opening week plan', body: `${body}\n- Swim caps are at the front desk.`, by: 'kea' });
  });
  const chat = tabs().activeId;
  // (No AI is called: both jobs run on the stand-in for Codex's engine.)
  const job = await made('a background job', () => take(window.api.jobs.start({ goal: 'SCENARIO:job Build the January guard schedule.', title: 'Build the January guard schedule', engine: cfg.engine || 'codex', plan: 'none' }, chat)));
  await step(`${dn}-data-job-asks`, async () => {
    need(job, 'the job');
    need(await waitFor(() => q('.as-job-choices button'), 60000), 'the job’s question in the chat');
  }, 900);
  await step(`${dn}-data-job-answered`, async () => {
    need(qa('.as-job-choices button').find((b) => /January/.test(b.textContent)), 'the answer “January” on the job’s line').click();
    need(await waitFor(() => /Built for/.test(q('.as-job')?.textContent || ''), 60000), 'the job’s result');
  }, 900);
  // (A second job, of another chat: its question is what Alerts and the briefing show.)
  await made('a second background job', async () => {
    const j = await take(window.api.jobs.start({ goal: 'SCENARIO:job Draft the swim lesson flyer.', title: 'Draft the swim lesson flyer', engine: cfg.engine || 'codex', plan: 'none' }, 'walk-elsewhere'));
    const asks = async () => (await take(window.api.jobs.list({ all: true }))).some((x) => x.id === j.id && x.waiting);
    for (let i = 0; i < 300 && !(await asks()); i++) await sleep(200);
  });
  // (The approved pipeline, run once on the stand-in: the dashboard and its map have a run with its steps.)
  if (cfg.pipeline && window.api.pipelinesPack) {
    await made('a pipeline run', async () => {
      await take(window.api.pipelinesPack.op('run', { dir: cfg.pipeline }));
      const ended = async () => {
        const g = await take(window.api.pipelinesPack.op('get', { dir: cfg.pipeline }));
        return g.last && g.last.state !== 'running' && g.last.state !== 'paused' ? g.last : null;
      };
      let last = null;
      for (let i = 0; i < 300 && !(last = await ended()); i++) await sleep(200);
      if (!last || last.state !== 'done') throw new Error(last ? `it ended ${last.state}: ${last.error || ''}` : 'it did not end');
    });
    await step(`${dn}-data-pipelines`, async () => {
      need(tid('place-studio'), 'Pipelines').click();
      need(await waitFor(() => tid('pd-run') && qa('[data-testid="pd-row"]').length >= 2, 8000), 'the dashboard with both pipelines and the run');
    }, 1200);
  }
  await step(`${dn}-data-alerts`, async () => {
    need(tids('place-').find((b) => /alerts|notifications/.test(b.dataset.testid)), 'Alerts').click();
    need(await waitFor(() => tid('outbox-item') && tid('needs-jobs'), 8000), 'the job’s question and the post in the outbox');
  }, 1200);
  await step(`${dn}-data-briefing`, async () => {
    need(tid('ws-everything'), 'Home').click();
    need(tid('new-chat'), 'New chat').click();
    need(await waitFor(() => tid('briefing-answer') && tid('briefing-outbox'), 15000), 'the briefing with its buttons (a question, the outbox)');
  }, 1200);
  await step(`${dn}-data-playbook`, async () => {
    need(tid('ws-everything'), 'Home').click();
    await sleep(300);
    need(tid('open-notes'), 'Notes').click();
    need(await waitFor(() => tid('playbook-row'), 8000), 'the playbook in the notes').click();
    need(await waitFor(() => tid('playbook-open'), 5000), 'the playbook');
  }, 900);
  await step(`${dn}-data-notes-tidied`, async () => {
    // (In a narrow window the list and the open note take turns.)
    if (shown(q('.notes-back'))) q('.notes-back').click();
    need(await waitFor(() => shown(tid('brain-tidy')) && tid('brain-tidy'), 5000), 'Tidy now').click();
    need(await waitFor(() => tid('brain-undo'), 60000), 'what was tidied, with Undo');
    q('button.brain-what')?.click();
    await waitFor(() => !q('.toast'), 8000);
  }, 900);
  await esc();

  // ---------- Personal: your own events on the Calendar, a link and a quick note from the bar ----------
  if (tid('place-calendar') && (await window.api.packs?.op('list'))?.value?.some((p) => p.id === 'personal' && p.loaded)) {
    const pn = num();
    const typeInBar = async (text) => {
      need(tid('side-find'), 'Search or go to').click();
      const box = need(await waitFor(() => q('[data-testid="bar"] textarea'), 5000), 'the bar');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, text);
      box.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(400);
    };
    await step(`${pn}-personal-calendar`, async () => {
      need(tid('place-calendar'), 'Calendar').click();
      need(await waitFor(() => shown(tid('calendar-add')), 8000), 'Add event on the Calendar');
    }, 1200);
    await step(`${pn}-personal-event-form`, async () => {
      need(tid('calendar-add'), 'Add event').click();
      need(await waitFor(() => tid('event-form'), 5000), 'the event form');
    }, 700);
    qa('[data-testid="event-form"] button').find((b) => b.textContent.trim() === 'Cancel')?.click();
    await sleep(200);
    await step(`${pn}-personal-bar-save-link`, async () => {
      await typeInBar('Pool supplier https://example.invalid/pool');
      const row = need(tid('bar-personal'), 'Save link, first in the bar');
      if (!/Save link: Pool supplier/.test(row.textContent)) throw new Error(`the bar’s first row is “${row.textContent}”`);
    }, 500);
    await step(`${pn}-personal-bar-open-link`, async () => {
      need(tid('bar-personal'), 'Save link').click();
      need(await waitFor(() => /Link saved/.test(q('.toast')?.textContent || ''), 8000), '“Link saved.”');
      await typeInBar('note: order chlorine before Friday');
      need(tid('bar-personal'), 'Save as a quick note').click();
      need(await waitFor(() => /Note saved/.test(q('.toast')?.textContent || ''), 8000), '“Note saved.”');
      await typeInBar('pool sup');
      need(await waitFor(() => qa('[data-testid="bar-personal"]').find((b) => /Pool supplier/.test(b.textContent) && /example\.invalid/.test(b.textContent)), 5000), 'the saved link, found in the bar by its name');
    }, 500);
    await esc();
    await step(`${pn}-personal-notes`, async () => {
      need(tid('ws-everything'), 'Home').click();
      await sleep(300);
      need(tid('open-notes'), 'Notes').click();
      need(await waitFor(() => /Quick notes/.test(tid('notes-page')?.textContent || '') && /Links/.test(tid('notes-page').textContent), 8000), 'Links and Quick notes among Home’s notes');
    }, 900);
  }

  // ---------- "Take me to …": a sentence in the bar and in a chat lands on the exact place, with no AI ----------
  // (docs/contracts/stage18.md. Each is timed from Enter to the place showing; the times are in the walk's summary.)
  const goTimes = {};
  {
    const gn = num();
    const barType = async (text) => {
      if (!tid('bar')) need(tid('side-find'), 'Search or go to').click();
      const box = need(await waitFor(() => q('[data-testid="bar"] textarea'), 5000), 'the bar');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, text);
      box.dispatchEvent(new Event('input', { bubbles: true }));
      return box;
    };
    const enter = (box) => box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    const active = () => tabs().tabs.find((x) => x.id === tabs().activeId);
    const firstRow = (re) => waitFor(() => (re.test(q('[data-testid="bar"] .bar-item')?.textContent || '') && q('[data-testid="bar"] .bar-item')?.dataset.testid === 'bar-go' ? q('[data-testid="bar"] .bar-item') : null), 6000);
    const timed = async (name, go, there) => {
      const t0 = performance.now();
      go();
      need(await waitFor(there, 10000), `${name}: the place`);
      goTimes[name] = Math.round(performance.now() - t0);
    };
    const file = cfg.files.find((x) => x.as === 'pdf');
    await step(`${gn}-go-bar-file`, async () => {
      await barType('bring up the walk handbook');
      need(await firstRow(/Walk handbook\.pdf/), '“Walk handbook.pdf” as the bar’s first row, under Take me to');
    }, 400);
    await step(`${gn}-go-bar-file-opened`, async () => {
      const box = q('[data-testid="bar"] textarea');
      await timed('bar: bring up the walk handbook', () => enter(box), () => active()?.path === file.path);
    }, 1500);
    await step(`${gn}-go-bar-several`, async () => {
      // (Two files fit: both are listed, the person picks or Enter lets the AI pick. Not pressed here: no AI in the walk.)
      await barType('open the walk schedule');
      need(await waitFor(() => qa('[data-testid="bar-go"]').length >= 2, 6000), 'both “Walk schedule” files under Take me to');
    }, 400);
    await step(`${gn}-go-bar-date`, async () => {
      // (Whatever is on the Calendar today or later: a stored School profile's work, or the event added above.)
      await barType('take me to what is due this week');
      await sleep(500);
    }, 400);
    await esc();
    await step(`${gn}-go-bar-place`, async () => {
      const box = await barType('take me to my alerts');
      need(await firstRow(/Alerts/), '“Alerts” as the bar’s first row');
      await timed('bar: take me to my alerts', () => enter(box), () => active()?.kind === 'alerts');
    }, 900);
    await step(`${gn}-go-chat`, async () => {
      // (Typed in the chat: it goes straight there and says so in one line. No engine runs.)
      need(tid('new-chat'), 'New chat').click();
      await sleep(400);
      const chat = tabs().activeId;
      await timed('chat: take me to the calendar', () => void window.__keaAssistant.ask(chat, 'take me to the calendar'), () => active()?.kind === 'calendar');
      const items = window.__keaAssistant.chatOf(chat).items.map((i) => [i.kind, i.text]);
      if (JSON.stringify(items) !== JSON.stringify([['user', 'take me to the calendar'], ['added', 'Opened Calendar']])) throw new Error(`the chat shows ${JSON.stringify(items)}`);
      tabs().setActive(chat);
    }, 900);
    for (const [name, ms] of Object.entries(goTimes)) {
      console.debug(`[walk] take me to, ${name}: ${ms} ms`);
      if (ms > 3000) failed.push(`take me to (${name}) took ${ms} ms: over 3 seconds`);
    }
  }

  // ---------- The page in front of the person is the chat's context (scripts/walk.cjs --page; docs/contracts/stage17.md) ----------
  // (A stand-in site on this PC and the stand-in engine: no AI, no real site. The chat is Kea's one chat; the pages
  // are a class-site page in a window of the person's own and a sheet-like page in a Kea browser tab.)
  if (cfg.page) {
    const gn = num();
    const asked = new Map();
    let pageN = 0;
    window.__walkPage = (id, r) => asked.get(id)?.(r);
    const page = (o) =>
      new Promise((res) => {
        const id = `p${++pageN}`;
        asked.set(id, res);
        console.debug(`[walk:page] ${JSON.stringify({ id, ...o })}`);
        setTimeout(() => res({ ok: false, error: 'the main process did not answer' }), 45000);
      });
    const pageShot = async (name) => {
      const r = await page({ shot: name });
      if (!r?.ok) failed.push(`${name}: ${r?.error || 'no picture of the page'}`);
      else done.push(name);
    };
    const newChat = async () => {
      need(tid('new-chat'), 'New chat').click();
      await sleep(500);
      return tabs().activeId;
    };
    const saidIn = (chat) => window.__keaAssistant.chatOf(chat).items.filter((i) => i.kind === 'assistant' || i.kind === 'error').map((i) => i.text).join(' | ');
    const answered = async (chat, re, what) => {
      need(await waitFor(() => !window.__keaAssistant.chatOf(chat).busy, 90000), 'the answer');
      const said = saidIn(chat);
      console.debug(`[walk] page: ${what}: the chat said: ${said.slice(0, 240)}`);
      if (!re.test(said)) throw new Error(`${what}: the chat said: ${said.slice(0, 240)}`);
    };
    await step(`${gn}-page-class-find`, async () => {
      const r = await page({ open: `${cfg.page}/site/ridgeview/class`, own: 'class site' });
      need(r?.ok, `the class-site page (${r?.error || ''})`);
      const chat = await newChat();
      void window.__keaAssistant.ask(chat, 'SCENARIO:page CLICK:Lab-9 Help me find the Lab 9 instructions on this page.');
      await sleep(1500);
      await answered(chat, /Bring goggles/, 'help me find this');
    }, 900);
    await pageShot(`${gn}-page-class-find-window`);
    await page({ close: true });
    let handin = '';
    await step(`${gn}-page-class-handin-asks`, async () => {
      const r = await page({ open: `${cfg.page}/site/ridgeview/class`, own: 'class site' });
      need(r?.ok, `the class-site page (${r?.error || ''})`);
      handin = await newChat();
      void window.__keaAssistant.ask(handin, 'SCENARIO:handin FILL:pH-4.76 Put my answer in and hand it in.');
      // (Their own window: the hand-in is theirs to say yes to. Kea asks in the chat.)
      need(await waitFor(() => qa('.as-ask-choice, .as-approve button, [data-testid^="approve"]').length > 0, 60000), 'Kea’s question before handing in');
    }, 900);
    await pageShot(`${gn}-page-class-handin-asks-window`);
    await step(`${gn}-page-class-handed-in`, async () => {
      const yes = qa('.as-ask-choice, .as-approve button, [data-testid^="approve"]').find((b) => /^(yes|allow|go ahead|do it)/i.test(b.textContent.trim())) || qa('.as-ask-choice, .as-approve button, [data-testid^="approve"]')[0];
      need(yes, 'the yes').click();
      await answered(handin, /Handed in\. Clicked/, 'hand it in');
    }, 900);
    await pageShot(`${gn}-page-class-handed-in-window`);
    await page({ close: true });
    await step(`${gn}-page-sheet-filled`, async () => {
      const r = await page({ open: `${cfg.page}/site/poolside/schedule` });
      need(r?.ok, `the schedule page (${r?.error || ''})`);
      const chat = await newChat();
      void window.__keaAssistant.ask(chat, 'SCENARIO:sheet FILL:Dana,Eli Fill in the gaps in the schedule.');
      await sleep(1500);
      await answered(chat, /Filled in Wednesday closing: Dana, Friday opening: Eli and saved the schedule\./, 'fill in the gaps');
    }, 900);
    await pageShot(`${gn}-page-sheet-filled-window`);
    await page({ close: true });
    need(tid('new-chat'), 'New chat').click();
    await sleep(300);
  }

  // ---------- Link cards in the message box, and a workspace's listed documents ----------
  // (Stand-ins for the pages and the services, scripts/walk.cjs KEA_LINKS_STANDIN: Google Drive connected, Microsoft
  // 365 and Dropbox not. Nothing is fetched and no service is asked. The one message sent goes to Kea's included
  // AI, which nothing answers for in the walk; only the sent message is looked at.)
  async function linkCards() {
    const ln = num();
    const L = cfg.links;
    const asked = new Map();
    let askN = 0;
    const earlier = window.__walkPage;
    window.__walkPage = (id, r) => (asked.has(id) ? asked.get(id)(r) : earlier?.(id, r));
    const main = (o) =>
      new Promise((res) => {
        const id = `links${++askN}`;
        asked.set(id, res);
        console.debug(`[walk:page] ${JSON.stringify({ id, ...o })}`);
        setTimeout(() => res({ ok: false, error: 'the main process did not answer' }), 20000);
      });
    const box = () => need(qa('[data-testid="chat"] .chat-box textarea').find(shown), 'the message box');
    const type = (text) => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box(), text);
      box().dispatchEvent(new Event('input', { bubbles: true }));
    };
    const cards = () => qa('[data-testid="link-card"]').filter(shown);
    const states = () => cards().map((c) => c.dataset.state).join(',');
    const settled = (n) => waitFor(() => cards().length === n && !/loading/.test(states()), 8000);
    const said = () => cards().map((c) => c.textContent.replace(/\s+/g, ' ').trim()).join(' | ');
    const newChat = async () => {
      need(tid('ws-everything'), 'Home').click();
      await sleep(200);
      need(tid('new-chat'), 'New chat').click();
      await sleep(400);
    };

    // A Google Doc (Drive is connected) and a web page: each a card with its real title and what it is.
    await step(`${ln}-linkcards-connected`, async () => {
      await newChat();
      if (cards().length) throw new Error('a card shows before any link was typed');
      type(`Compare ${L.doc} with ${L.page}`);
      need(await settled(2), `two filled-in cards (${states()})`);
      if (!/Spring trail plan.*Google Doc · Google Drive/.test(said()) || !/Trail care guide.*Web page · example\.com/.test(said())) throw new Error(`the cards say “${said()}”`);
    }, 500);
    // A document in a service that isn't connected: the link, one plain line, and Connect.
    await step(`${ln}-linkcards-not-connected`, async () => {
      type(`What does ${L.word} say about the budget?`);
      need(await settled(1), `one card (${states()})`);
      if (states() !== 'connect' || !/Connect Microsoft 365 to let Kea read this/.test(said()) || !tid('link-connect')) throw new Error(`the card says “${said()}”`);
    }, 500);
    // Several at once, typed mid-sentence, with a file from this PC: none of them holds the typing up.
    await step(`${ln}-linkcards-several`, async () => {
      type(`Use ${L.doc}, the numbers in ${L.sheet} and ${L.page}; also ${L.word} and ${L.dropbox}. The prices are in "${L.file}"`);
      need(await settled(6), `six cards (${states()})`);
      if (states() !== 'ready,ready,ready,connect,connect,ready') throw new Error(`the cards are ${states()}: ${said()}`);
    }, 500);
    // The same in a narrow window, and in the chat beside a document.
    await step(`${ln}-linkcards-narrow`, async () => {
      const r = await main({ size: '900x700' });
      need(r?.ok, `the window made narrow (${r?.error || ''})`);
      await sleep(500);
      const wide = cards().filter((c) => c.getBoundingClientRect().right > box().closest('.chat-box').getBoundingClientRect().right + 1);
      if (wide.length) throw new Error(`${wide.length} cards stick out of the message box`);
    }, 500);
    await main({ size: cfg.size || '1400x900' });
    await sleep(400);
    // And in the narrowest message box there is: the chat beside a document.
    const beside = (cfg.files || []).find((f) => f.sidebar && f.path);
    if (beside) {
      let id = '';
      await step(`${ln}-linkcards-beside-file`, async () => {
        const entry = await window.api.readFile(beside.path);
        id = tabs().addTab({ kind: beside.kind, name: entry.name, path: entry.path, data: entry.data });
        need(await waitFor(() => window.__kea.editorRegistry.get(id), 30000), `the ${beside.kind} editor`);
        if (!q('.file-chat')) window.dispatchEvent(new KeyboardEvent('keydown', { key: 'J', ctrlKey: true, shiftKey: true, bubbles: true }));
        need(await waitFor(() => q('.file-chat [data-testid="chat"] .chat-box textarea'), 5000), 'the chat beside the file');
        type(`Check this against ${L.doc} and ${L.word}`);
        need(await settled(2), `two cards (${states()})`);
        const boxRight = box().closest('.chat-box').getBoundingClientRect().right;
        if (cards().some((c) => c.getBoundingClientRect().right > boxRight + 1)) throw new Error('a card sticks out of the message box');
      }, 500);
      type('');
      await sleep(600);
      if (id) tabs().closeTab(id);
      await sleep(300);
      await newChat();
    }
    // × takes a card off; the link stays in the message as plain text.
    await step(`${ln}-linkcards-removed`, async () => {
      type(`Compare ${L.doc} with ${L.page}`);
      need(await settled(2), `two cards (${states()})`);
      need(q('[data-testid="link-card"] button[title="Remove"]'), '× on a card').click();
      need(await waitFor(() => cards().length === 1, 3000), 'one card left');
      type(`Compare ${L.doc} with ${L.page} for me`);
      await sleep(700);
      if (cards().length !== 1) throw new Error('the card that was taken off came back');
    }, 300);
    type('');
    await sleep(700);
    // Sent: the cards leave the box and show small on the message.
    await step(`${ln}-linkcards-sent`, async () => {
      type(`Summarise ${L.doc} and ${L.page}`);
      need(await settled(2), `two cards (${states()})`);
      const chat = tabs().activeId;
      need(tid('chat-send'), 'Send').click();
      need(await waitFor(() => qa('.lc-sent .lc-chip').length === 2, 10000), 'the two cards on the sent message');
      if (cards().length) throw new Error('the cards are still in the message box');
      const sent = window.__keaAssistant.chatOf(chat).items.find((i) => i.kind === 'user');
      if (JSON.stringify(sent.links.map((l) => l.title)) !== JSON.stringify(['Spring trail plan', 'Trail care guide'])) throw new Error(`the sent message carries ${JSON.stringify(sent.links)}`);
      window.__keaAssistant.stop(chat);
    }, 400);
    {
      const chat = tabs().activeId;
      await waitFor(() => !window.__keaAssistant.chatOf(chat).busy, 15000);
      // (The walk has no AI to answer: the offer to set one up is turned down.)
      qa('button').find((b) => /^Not now$/.test(b.textContent.trim()))?.click();
      await sleep(200);
      // (New chat: the conversation moves to a tab of its own, as when a person starts another.)
      await newChat();
    }

    // A workspace's listed documents: a file that stays where it is and a Google Doc, listed under the workspace.
    await step(`${ln}-listed-files`, async () => {
      for (const a of [
        { kind: 'file', ref: { path: L.file } },
        { kind: 'cloud', ref: { provider: 'google', url: L.doc }, title: 'Spring trail plan', where: 'Google Drive' },
        { kind: 'url', ref: { url: L.page }, title: 'Trail care guide', where: 'Web' }
      ]) {
        const r = await window.api.vault('attach', { project: L.ws, ...a });
        if (!r.ok) throw new Error(r.error);
      }
      need(tid('place-files'), 'Files').click();
      need(await waitFor(() => qa('[data-testid="files-listed-row"]').length === 3, 8000), 'the three listed documents under the workspace');
      if (!(await window.api.readFile(L.file))) throw new Error('the listed file is not where it was');
    }, 900);
    // The ⋯ menu of a file in Files: "Add to workspace", ticked for the workspace it is listed under.
    await step(`${ln}-listed-menu`, async () => {
      const group = need(qa('[data-testid="files-ws"]').find((g) => /Trail crew/.test(g.querySelector('h2')?.textContent || '')), 'Trail crew among the workspaces in Files');
      need(group.querySelector('[data-testid="files-ws-all"]'), 'All files under Trail crew').click();
      need(await waitFor(() => tid('files-listed') && q('button[aria-label="More for Crew roster.csv"]'), 8000), 'the workspace’s files, with its listed documents above them').click();
      need(await waitFor(() => tid('files-list-under'), 4000), '“Add to workspace” in the menu');
      if (!qa('[data-testid="files-list-under"]').some((b) => /Trail crew/.test(b.textContent))) throw new Error('the menu doesn’t offer Trail crew');
    }, 500);
    await esc();
    tid('files-back')?.click();
    await sleep(300);
    // A click on a listed document: that workspace's chat, with the document on the message box as a card.
    await step(`${ln}-listed-to-chat`, async () => {
      need(qa('[data-testid="files-listed-row"]').find((b) => /Spring trail plan/.test(b.textContent)), 'the listed Google Doc').click();
      need(await waitFor(() => tid('chat') && cards().length === 1 && states() === 'ready', 8000), `the card on the message box (${states()})`);
      if (!/Spring trail plan/.test(said())) throw new Error(`the card says “${said()}”`);
    }, 600);
    // The + in the message box lists the workspace's documents first; one more click adds another card.
    await step(`${ln}-listed-bar`, async () => {
      need(tid('chat-add'), 'the + in the message box').click();
      need(await waitFor(() => tid('bar') && /Listed in Trail crew/.test(tid('bar').textContent), 5000), '“Listed in Trail crew” in the bar');
    }, 500);
    await esc();
    type('');
    await newChat();
  }
  if (cfg.links && !cfg.linksOnly) await linkCards();

  // ---------- School's own views ----------
  if (window.__keaScholar) {
    const sn = num();
    for (const name of cfg.schoolViews || []) {
      await step(`${sn}-school-view-${slug(name)}`, async () => window.__keaScholar.openScholar({ name }), 1200);
    }
    await esc();
  }

  // ---------- Calendar and School are separate places ----------
  // (Owner, 2026-12-24: with a School test open, Calendar opens the Calendar, never the test; picking School brings
  // the test back. A stored School profile has a practice set to open: scripts/walk.cjs --profile, or --study <id>.)
  if (window.__keaScholar && cfg.study) {
    const cn = num();
    const testShown = () => shown(q('.scholar.studying'));
    await step(`${cn}-school-test-open`, async () => {
      window.__keaScholar.openScholar({ name: 'school' });
      window.__keaScholar.useScholar.setState({ study: cfg.study });
      need(await waitFor(testShown, 8000), 'the test, open in School');
    }, 1500);
    await step(`${cn}-calendar-while-test`, async () => {
      need(tid('place-calendar'), 'Calendar').click();
      await sleep(800);
      if (testShown()) throw new Error('Calendar showed the School test and not the Calendar');
      need(shown(tid('calendar-place')), 'the Calendar');
      if (tid('place-calendar').getAttribute('aria-current') !== 'page') throw new Error('Calendar is not the place marked as showing');
    }, 1200);
    await step(`${cn}-alerts-while-test`, async () => {
      need(tid('place-alerts'), 'Alerts').click();
      await sleep(800);
      if (testShown()) throw new Error('Alerts showed the School test and not Alerts');
      need(shown(tid('alerts-place')), 'Alerts');
    }, 1200);
    await step(`${cn}-school-test-again`, async () => {
      need(tids('ws-').find((b) => /school/i.test(b.textContent)), 'School on the left').click();
      need(await waitFor(testShown, 8000), 'the test, back when School is picked');
    }, 1200);
    window.__keaScholar.useScholar.setState({ study: null });
    await sleep(300);
  }

  // ---------- Editors: a file of each kind, and a new one where Kea makes them ----------
  const en = num();
  const opened = [];
  for (const f of cfg.files || []) {
    await step(`${en}-editor-${f.as}`, async () => {
      let id;
      if (f.path) {
        const entry = await window.api.readFile(f.path);
        id = tabs().addTab({ kind: f.kind, name: entry.name, path: entry.path, data: entry.data });
      } else id = tabs().addTab({ kind: f.kind, name: f.name, path: null, data: null });
      opened.push(id);
      need(await waitFor(() => window.__kea.editorRegistry.get(id), 30000), `the ${f.kind} editor`);
    }, f.settle || 2000);
    if (f.as === 'pipeline') {
      // (The map by itself, the chat beside it folded, with a step picked: its instructions and what it handed on.)
      await step(`${en}-editor-pipeline-step`, async () => {
        if (q('.file-chat')) window.dispatchEvent(new KeyboardEvent('keydown', { key: 'J', ctrlKey: true, shiftKey: true, bubbles: true }));
        await waitFor(() => !q('.file-chat'), 3000);
        need(tid('pipeline-step'), 'a step on the map').click();
        need(await waitFor(() => tid('pipeline-step-detail'), 5000), 'the step’s instructions');
      }, 900);
    }
    if (f.sidebar) {
      // (The file's chat beside it: Ctrl+Shift+J; then the Context panel beside both.)
      await step(`${en}-editor-${f.as}-chat`, async () => {
        if (!q('.file-chat')) window.dispatchEvent(new KeyboardEvent('keydown', { key: 'J', ctrlKey: true, shiftKey: true, bubbles: true }));
        need(await waitFor(() => q('.file-chat'), 5000), 'the chat beside the file');
      }, 1200);
      if (cfg.chatEdit) {
        // (A message in the file's chat, answered by the stand-in engine: it finds replace_text among Kea's tools and
        // uses it on this document. No AI.)
        await step(`${en}-editor-${f.as}-chat-edit`, async () => {
          const id = opened[opened.length - 1];
          const read = async () => (await window.__kea.editorRegistry.get(id).ai.getDocument()).full;
          const before = await read();
          void window.__keaAssistant.ask(id, 'SCENARIO:edit Say “worth living in” where it says livable.');
          await sleep(1500);
          need(await waitFor(() => !window.__keaAssistant.chatOf(id).busy, 90000), 'the answer');
          const after = await read();
          const said = window.__keaAssistant.chatOf(id).items.filter((i) => i.kind === 'assistant' || i.kind === 'error').map((i) => i.text).join(' | ');
          console.debug(`[walk] chat-edit: document ${before === after ? 'UNCHANGED' : 'changed'}; the chat said: ${said.slice(0, 300)}`);
          if (before === after) throw new Error(`the document did not change (the chat said: ${said.slice(0, 200)})`);
        }, 1200);
      }
      await step(`${en}-editor-${f.as}-context`, async () => need(tid('toggle-context'), 'the Context button').click(), 900);
      tid('toggle-context')?.click();
      await sleep(300);
    }
  }
  for (const id of opened) tabs().closeTab(id);
  await sleep(500);
  await esc();

  // ---------- A call with Claude (docs/contracts/stage19.md): the button, the call's line, a question, hanging up ----------
  // (A stand-in for Claude Code draws the call's screens, test/voice/fakeCall.cjs: no microphone opens and no AI runs.)
  const vn = num();
  const callAsked = new Map();
  let callN = 0;
  const callEarlier = window.__walkPage;
  window.__walkPage = (id, r) => (callAsked.has(id) ? callAsked.get(id)(r) : callEarlier?.(id, r));
  const main = (o) =>
    new Promise((res) => {
      const id = `call${++callN}`;
      callAsked.set(id, res);
      console.debug(`[walk:page] ${JSON.stringify({ id, ...o })}`);
      setTimeout(() => res({ ok: false, error: 'the main process did not answer' }), 20000);
    });
  const pill = () => tid('call-pill');
  const callIs = (look) => pill()?.dataset.call === look;
  await step(`${vn}-call-needs-claude`, async () => {
    // (The walk's AI isn't Claude Code: the button says in one line what a call needs, and nothing starts.)
    need(tid('new-chat'), 'New chat').click();
    const b = need(tid('voice-button'), 'the microphone button in the header');
    if (b.dataset.voice !== 'off') throw new Error(`the button was ${b.dataset.voice} at the start`);
    b.click();
    need(await waitFor(() => qa('.toast').some((t) => /A call runs on your own Claude plan\. Choose Claude Code in Settings → AI, then call again\./.test(t.textContent)), 5000), 'the line saying what a call needs');
    if (pill()) throw new Error('a call started on an AI that has no calls');
  }, 300);
  const before = tabs().tabs.length;
  await step(`${vn}-call-listening`, async () => {
    need(window.__keaVoice, 'the voice hook').call({ standIn: true });
    need(await waitFor(() => callIs('listening'), 20000), `the call listening (it is ${pill()?.dataset.call || 'not on'})`);
    if (tid('voice-button')) throw new Error('the microphone button is still there beside the call’s line');
  }, 200);
  await step(`${vn}-call-question`, async () => {
    // (Claude Code asked on its own screen whether it may send an email: the question shows beside the call.)
    const card = need(await waitFor(() => tid('call-ask'), 30000), 'the question Claude Code asked');
    if (!/send_message/.test(card.textContent) || !tid('call-allow') || !tid('call-deny')) throw new Error(`the card says: ${card.textContent.slice(0, 200)}`);
  }, 300);
  try {
    tid('call-allow').click();
    need(await waitFor(() => !tid('call-ask'), 5000), 'the question gone once answered');
    need(await waitFor(() => callIs('listening'), 20000), 'the call listening again after Allow');
  } catch (e) {
    failed.push(`call, Allow: ${String(e?.message || e)}`);
  }
  await step(`${vn}-call-muted`, async () => {
    need(tid('call-mute'), 'Mute').click();
    need(await waitFor(() => callIs('muted'), 8000), 'the call’s line saying Muted');
  }, 300);
  await step(`${vn}-call-narrow`, async () => {
    const r = await main({ size: '900x700' });
    need(r?.ok, `the window made narrow (${r?.error || ''})`);
    await sleep(500);
    const box = need(pill(), 'the call’s line').getBoundingClientRect();
    if (box.right > window.innerWidth || box.left < 0) throw new Error('the call’s line is cut off in a narrow window');
    for (const id of ['call-mute', 'call-hangup']) if (!shown(tid(id))) throw new Error(`${id} isn’t there in a narrow window`);
  }, 300);
  await main({ size: cfg.size || '1400x900' });
  await sleep(400);
  // (A tab of Kea's browser, shown: the call's button is in it, lit, and pressing it hangs up.)
  await new Promise((res) => {
    const name = `${vn}-call-agent-window`;
    waiting.set(name, res);
    console.debug(`[walk:window] ${name}`);
    setTimeout(res, 40000);
    done.push(name);
  });
  try {
    need(await waitFor(() => !pill() && tid('voice-button')?.dataset.voice === 'off', 10000), 'the microphone button back after hanging up');
    // (A call makes no chat: no tab opened, nothing that was said is on the screen, and the list of chats has no
    // "Call: …" in it.)
    if (tabs().tabs.length !== before) throw new Error('the call opened a tab');
    if (/Open Instagram and log in/.test(document.body.innerText)) throw new Error('what was said is shown on the screen');
    if (/\bCall: /.test(document.body.innerText)) throw new Error('the call left a chat in the list');
  } catch (e) {
    failed.push(`call, hung up: ${String(e?.message || e)}`);
  }

  // ---------- Settings: the first page, then every page of every category ----------
  // (A made-up key with a cap, so Settings → Connections shows what a connection may do and spend. It goes nowhere.)
  try {
    await window.api.credentials.set({ name: 'Walk demo', kind: 'bearer', secret: 'walk-demo-not-a-real-key-0000', allowedHosts: ['example.invalid'] });
    await window.api.connectionLimits?.set('Walk demo', { may: 'change', cap: { usd: 5, per: 'month' } });
  } catch {}
  const tn = num();
  await step(`${tn}-settings-start`, async () => {
    need(tid('account-menu'), 'the account menu').click();
    need(await waitFor(() => tid('menu-settings'), 3000), 'Settings in the account menu').click();
    need(await waitFor(() => q('.snav-item'), 8000), 'the Settings window');
  }, 1000);
  const cats = qa('.snav-item').map((b) => b.textContent.trim()).slice(1);
  const advSwitch = () => qa('.scrim [role=switch], .dialog [role=switch]').find((b) => b.previousElementSibling?.textContent.trim() === 'Advanced');
  // (Twice: each page as it opens, then the pages that have advanced settings with Advanced on.)
  const withAdvanced = new Set();
  for (const advanced of [false, true]) {
    if (advanced && !withAdvanced.size) break;
    for (const cat of cats) {
      try {
        need(qa('.snav-item').find((b) => b.textContent.trim() === cat), `the ${cat} category`).click();
      } catch (e) {
        failed.push(`settings ${cat}: ${e.message}`);
        continue;
      }
      await sleep(500);
      const pages = qa('.stab').map((b) => b.textContent.trim());
      for (const page of pages.length ? pages : ['']) {
        const id = `${tn}-settings-${slug(cat)}${page ? `-${slug(page)}` : ''}`;
        if (advanced && !withAdvanced.has(id)) continue;
        await step(advanced ? `${id}-advanced` : id, async () => {
          if (page) need(qa('.stab').find((b) => b.textContent.trim() === page), `the ${page} page`).click();
          await sleep(300);
          if (!advanced && q('.more-adv')) withAdvanced.add(id);
          if (advanced && advSwitch()?.getAttribute('aria-checked') !== 'true') need(advSwitch(), 'the Advanced switch').click();
        }, 900);
      }
    }
  }
  if (advSwitch()?.getAttribute('aria-checked') === 'true') advSwitch().click();
  await esc();

  // ---------- The terms changed (scripts/walk.cjs --account-server): shown only what changed, agreed once ----------
  if (cfg.account) {
    const an = num();
    await step(`${an}-terms-changed`, async () => {
      // (Signing in as a person does, to the walk's own account on the walk's own account server: its stand-in
      // Google answers, no browser opens.)
      need(tid('account-menu'), 'the account menu').click();
      const signIn = need(await waitFor(() => qa('.menu-item').find((x) => /Sign in with Google/.test(x.textContent)), 3000), 'Sign in with Google in the account menu');
      if (signIn.disabled) throw new Error(`Sign in with Google is off: ${signIn.title}`);
      signIn.click();
      if (!(await waitFor(() => shown(q('.hub-gate')), 20000))) {
        const s = await window.api.hub.status();
        const again = s.value?.signedIn ? null : await window.api.hub.oauthSignIn({ provider: 'google' });
        throw new Error(`the “terms have changed” screen did not open: ${JSON.stringify({ toast: q('.toast')?.textContent, again: again && { ok: again.ok, error: again.error, status: again.status }, ok: s.ok, error: s.error, signedIn: s.value?.signedIn, reachable: s.value?.reachable, providers: s.value?.providers, terms: s.value?.me?.terms })}`);
      }
      if (!/The Kea terms have changed/.test(q('.hub-gate').textContent)) throw new Error('its heading');
      if (/KeaS|Kea Hub/.test(q('.hub-gate .hub-terms-list')?.textContent || '')) throw new Error('the new terms name KeaS or the Kea Hub');
    }, 900);
    await step(`${an}-terms-changed-acting`, async () => {
      const sec = need(q('.hub-gate [data-section="acting"]'), 'the new section, “When Kea acts for you”');
      sec.scrollIntoView({ block: 'start' });
    }, 500);
    await step(`${an}-terms-agreed`, async () => {
      for (const box of qa('.hub-gate input[type=checkbox]')) if (!box.checked) box.click();
      await sleep(300);
      const agree = need(qa('.hub-gate .dialog-actions button').find((b) => /Agree to the updated terms/.test(b.textContent)), 'Agree to the updated terms');
      if (agree.disabled) throw new Error('Agree is still off with every section ticked');
      agree.click();
      need(await waitFor(() => !q('.hub-gate'), 15000), 'the screen closing once agreed');
      const s = await window.api.hub.status();
      if (!s.ok || s.value.me?.terms?.needsAgreement !== false) throw new Error(`after agreeing: ${JSON.stringify(s.value?.me?.terms)}`);
    }, 900);
    // ---------- Kea is free: the coffee link, what Kea recommends, and the included AI's budget used up ----------
    const settingsPage = async (cat, page) => {
      if (!q('.snav-item')) {
        need(tid('account-menu'), 'the account menu').click();
        need(await waitFor(() => tid('menu-settings'), 3000), 'Settings in the account menu').click();
      }
      need(await waitFor(() => qa('.snav-item').find((b) => b.textContent.trim() === cat), 8000), `the ${cat} category`).click();
      need(await waitFor(() => qa('.stab').find((b) => b.textContent.trim() === page), 3000), `the ${page} page`).click();
      await sleep(500);
    };
    // (The "You're in" card a new sign-in gets: skipped, as a person in a hurry would.)
    const skip = await waitFor(() => qa('.dialog button, .scrim button').find((b) => b.textContent.trim() === 'Skip'), 3000);
    if (skip) {
      skip.click();
      await sleep(400);
    }
    await step(`${an}-about-coffee`, async () => {
      await settingsPage('Help & about', 'About & licenses');
      const link = need(await waitFor(() => tid('coffee'), 8000), 'the coffee link in Settings → About');
      if (!/buy me a coffee/.test(link.textContent)) throw new Error(`its words: ${link.textContent}`);
      if (/Kea Plus/.test(q('.dialog')?.textContent || '')) throw new Error('About still names Kea Plus');
    }, 700);
    await step(`${an}-ai-recommended`, async () => {
      await settingsPage('AI & tools', 'AI');
      need(await waitFor(() => /Gemini is free with a Google account/.test(q('.dialog')?.textContent || ''), 8000), 'what Kea recommends, in Settings → AI');
      if (/Kea Plus/.test(q('.dialog').textContent)) throw new Error('Settings → AI still names Kea Plus');
    }, 700);
    await esc();
    await step(`${an}-included-ai-used-up`, async () => {
      need(tid('new-chat'), 'New chat').click();
      const box = need(await waitFor(() => q('[data-testid="chat"] textarea'), 5000), 'the chat box');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, 'What is a kea?');
      box.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(300);
      need(tid('chat-send'), 'Send').click();
      need(await waitFor(() => /used all of this month’s budget/.test(tid('chat')?.textContent || ''), 20000), `the chat saying the month’s budget is used up (it says: ${(tid('chat')?.textContent || '').slice(-300)})`);
      if (!/Gemini/.test(tid('chat').textContent)) throw new Error('it does not name Gemini');
    }, 900);
  }

  const out = { shots: done.length, failed, goTimes };
  console.debug(`[walk:done] ${JSON.stringify(out)}`);
  await sleep(300);
  return out;
})()
