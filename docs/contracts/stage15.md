# Stage 15 contract: Kea acts on its own

What signing in, two-step codes, reading sites, time limits and the rules on acting are since Stage 15, for the code
that builds on them (pipelines that work the person's accounts, voice, the phone). If the code and this file disagree,
the code is right and this file gets fixed in the same commit.

| Part | Where |
|---|---|
| The password store (one store, encrypted on the PC, merges between PCs) | `electron/core/logins/vault.cjs` |
| Its sync through the Kea account (end to end encrypted) | `electron/core/logins/vaultSync.cjs` |
| Passwords from Chrome, Edge or Firefox | `electron/core/logins/passwordImport.cjs` |
| Authenticator codes (RFC 6238) | `electron/core/logins/totp.cjs` |
| Codes and confirmation links from the person's email | `electron/core/logins/mailCodes.cjs` |
| The Kea browser (tabs, sign-in, verify, hand-over, what a click does) | `electron/core/logins/keaBrowser.cjs` |
| The AI's browser tools (`browser_*`), in the main process | `electron/core/logins/browserTools.cjs` |
| `read_site`, the access order as a tool, and site adapters that repair themselves | `electron/core/logins/siteAccess.cjs` (the order itself: `ladder.cjs`) |
| Outside text never next to secrets | `electron/core/tools/outsideText.cjs`, enforced in `tools/gate.cjs` |
| Time limits and one retry for every tool call | `electron/core/tools/index.cjs` (`runGuarded`) |
| The watchdog | `electron/core/engine/watchdog.cjs`, with `again` and `giveUp` in `engine/adapter.cjs` |
| Ad-blocking in every Kea browser | `electron/core/logins/adblock.cjs` |

## 1. One password store

Every website sign-in Kea keeps is in `logins-vault.bin` (Windows' own protection; nothing is ever kept in plain
text). The Kea browser, the connect flow and School's class-site window all sign in from it.

- A line is `{ site, username, password, saved, updated, made?, totp? }`. A removed sign-in leaves
  `{ site, username, gone }` for 180 days, so a removal reaches the person's other PCs.
- `main()` → `{ list, save, setTotp, remove, secretFor, addMany, snapshot, mergeIn, onChange, generate, available }`.
  `list()` gives site, user name, `made` and `twoStep` only. Nothing hands a password, an authenticator secret or a
  code to the window or to an AI; only the main process uses one, and only on the site it was saved for.
- `merge(mine, theirs)` is pure: per site and user name, the line that changed last wins, a removal included.
- Cookies are separate from passwords and stay per browser: the Kea browser's (`persist:kea-browser`, every AI tab
  and Connect window), one per class-site profile (`persist:class-site-<profile>`: two schools, or two students on one
  PC, must not share a session) and one per pipeline that reads signed-in pages with its web step
  (`persist:pipeline-<profile>`). A run on any engine works in the Kea browser with `browser_*`, and stays signed in
  there between runs.

## 2. The store between the person's PCs

`vaultSync.cjs`. The Kea account server keeps one file in the person's Kea storage, `passwords/store.bin`, through
the file routes every KeaC has (`GET`/`PUT /v1/files/<path>` with `If-Match`); **no server change**. It is outside
`kea/`, so the file sync never touches it.

- The file is `{ kea: 'passwords', v: 1, salt, nonce, tag, data }`: the whole list sealed with AES-256-GCM. The
  server never gets the key, the code, a site, a user name or a password
  (`test/browser/passwordStore.test.mjs` reads everything a real KeaC wrote to disk).
- The key is made on the PC from a **sync code** (scrypt, N=2^15, the file's salt). A Kea account has no password
  (it signs in with Google or Microsoft), so there is nothing the server doesn't know to make a key from. The first
  PC makes the code (24 characters, six groups of four); the person types it once on each other PC, in Settings →
  AI → Kea browser → Advanced. Until then that PC keeps its own store and sends nothing (`needs-code`).
- A pass: read, merge, write with `If-Match`; a write that lost the race merges and tries again. Passes run 15 s
  after start, 3 s after the store changes, and every ten minutes. Setting `logins.sync` (default on).
- The code and key are kept in `logins-sync.bin` (Windows' protection), never synced.

## 3. Two-step codes

Kea gets past what a site asks to prove it is the person, itself, with no question (`keaBrowser.verify`):

1. **An authenticator.** When Kea sets an account up and the site offers one, `setUpTwoStep` reads the setup key (or
   the address behind the QR code) from the page, keeps it with the sign-in (`totp`) and types the first code. From
   then on `signIn` types the code after the password.
2. **Email.** Otherwise the code, or the "confirm your email" link, is read from the person's connected email
   (`mailCodes.cjs`): Gmail with reading allowed (asked for when Gmail is connected, while `logins.emailCodes` is on)
   or a Microsoft 365 connection with `Mail.Read`. Only an email that arrived after Kea asked, from that site (its
   sender, or a link back to it); a link is opened only when it goes to that site; each email is used once.
3. **The person**, only when there is no authenticator and no mailbox Kea can read, or no such email came after two
   looks: the tab is handed over with the code box outlined.

A code, a link and a secret never reach an AI: `verify` returns `{ done, how, page }`; a page that shows a setup
key is read with the key hidden (`setup: true` instead), and what Kea typed is scrubbed from later reads of the tab.

## 4. The hand-over

`keaBrowser.handOver(tab, { what, need })`: the window comes up with one thing outlined and Kea's line saying what
is needed. Since Stage 15 it is only for:

- a "prove you're human" check;
- the password of an account Kea doesn't know yet (asked once; what the person types is kept);
- a consent that is theirs (OAuth's Allow);
- a code when Kea has no way to get it (section 3).

A wait lasts at most four minutes per tool call and answers "not yet"; the same call made again goes on waiting. The "not yet" tells the AI to do what doesn't depend on the answer meanwhile and to get it another way if it can. A background job waits for one question three times at most, a pipeline's step once, and a job's Connect card twice; then it is told to go on (`docs/contracts/stage10.md`). A tool's failure that sends the person to Settings for a missing connection is given to the AI with one more sentence: it can connect it itself with `connect_service`.

## 5. The access order, and site adapters

`read_site { url, want?, links?, image? }` gets something from a site the cheapest exact way (`ladder.cjs`):

1. **api**: a saved adapter for the site that calls the site's API;
2. **connector**: a connection Kea has for the site's host, asked with its key (only to its own hosts);
3. **page**: the page as text in the Kea browser, signed in as the person; a saved page adapter turns it into the
   exact answer. The page is read once it holds still, and again before the tab closes when it had drawn almost
   nothing; a feed (RSS, Atom) reads as its items; `links` adds the addresses of the page's links; a site that
   refuses Kea (its HTTP status) is said in those words;
4. **vision**: a picture of the page, only with `image: true`. Text is never read by looking at it.

**Reading when asked** (owner, 2026-12-28: "I want the pages to be opened and scraped"). Any page the person asks
for is opened and read, as many as the task takes. `browser_read` takes `scroll` (load what a page loads as it is
scrolled; the read starts at what is new) and `links` (the page's links with their addresses, `match` to narrow
them). A hidden tab plays no video or sound. `youtube_research` (`tools/builtin/youtube.cjs`) reads YouTube through
its own API, counted against the day's allowance, and through YouTube's pages when the API can't be used; a
transcript always comes from the video's page. **Each person's own API key** (owner, 2026-12-28): Kea makes them a
Google Cloud project with YouTube Data API v3 on and a key for that API only (`connect/googleCloudKey.cjs`,
through Google's Cloud Resource Manager, Service Usage and API Keys services; never Google's console in Kea's
browser, which Google's sign-in refuses: `realbrowser.md`), on a permission asked once in the person's own browser
and not kept, and saves the key encrypted as the connection "YouTube API key" (`connect/youtubeKey.cjs`). It
starts by itself the first time research wants the API, in a chat the person is in, once the Kea account server
lists the feature `youtubeKeySetup`; asked for (`what: "setup"`), it always tries. No billing is set up. Until
the key is there, or when it couldn't be made, the pages answer (and the sign-in on Kea's shared Google app, for
those who have it). A pipeline's own choice of robots.txt and pace is kept by these readers
(`logins/webRules.cjs`, `stage12.md`). What stays fixed: no captcha solving, no disguise, no getting
around a block. A check counts only when it shows (`wall`: it is the page; else a box on a page that reads).

A **site adapter** is a saved tool (`save_tool`) tagged `adapter`, with the site in `hosts`. Tagged `page` too, it
gets `{ want, url, page: { url, title, text, links } }`; otherwise `{ want, url }` and calls the API itself.

**Self-repair.** When an adapter fails or finds nothing, Kea reads the page with the general reader, asks the chosen
engine for the adapter's code and test again from the page as it is now (one call, no tools, the page as data;
feature `site:adapter-repair`), keeps the new version only if its test passes in the sandbox and it answers on the
live page, and uses it. If that fails the caller still gets the page as text with a line saying the adapter needs a
look; a failed repair isn't tried again for six hours.

## 6. Time limits, retries and the watchdog

- **Every tool call** has a limit: 280 s for a read, 15 minutes for a change, or the record's `timeoutMs`. A call
  that passes it is ended with plain words. A **read** that timed out, or threw a passing failure (408, 429, 5xx, a
  dropped connection), is run once more; a change never is.
- **Pages**: a page that stops answering has its renderer ended and is loaded again, once (`open`, `read`); a page
  that doesn't arrive is asked for once more.
- **The watchdog** watches every run of every engine through the adapter's hooks. Nothing from a run for 5 minutes
  (20 while one of the engine's own tools is at work) is a stall. Then: a nudge in the run's own conversation (engines
  that take a message while they work); then `adapter.again`: the engine's program is ended and the same conversation
  starts again in the same run, told to go another way; then `adapter.giveUp`: the run ends with
  `{ error, errorKind: 'stalled' }`, and whoever started it says so. Not stalls: a wait for the person (`hold`), one
  of Kea's own tools at work (`busy`). A run opts out with `spec.watch === false`.

## 7. Ad-blocking

`sites.adblock` (default on) blocks ads and trackers in every Kea browser: the AI's tabs and Connect windows
(`adblock.filter`, which shares the session's one request filter with Kea's own address check), class-site windows
(`adblock.enable`) and the pipelines' web step (`pipelineBlocker`). `browser.outside` (Advanced, default off) opens a
class-site page the person asked to see in their own browser, not Kea's window.

## 8. Outside text never sits next to secrets

Enforced in the gate, for Kea's tools and an engine's own alike; no prompt or setting changes it.

- A **step** is one run of an engine in one chat. A tool that hands the AI text from outside marks the step when it
  is let through: `web`, `mail` or `comments` (a record's `outside`; tools without a record by their names).
- In a marked step:
  - tools that reach the **password store** or give an AI a **sign-in code** are refused (`secret: 'passwords' | 'codes'`);
  - reading the **mailbox** is refused once the step has read a web page or a comment (it is where codes arrive); a
    step that only reads mail reads as much as it needs;
  - **sending email** (`secret: 'mail-send'`) is never automatic: the person is asked in the chat, whatever their
    message or a pipeline's approval said; with no one there it waits in the outbox.
- Kea's own sign-in tools are not secrets: they hand the AI nothing (section 3).
- The next run in the chat starts clean (`gate.endStep`, from the adapter's `after` hook).

A new tool says what it is in its record: `outside: 'web' | 'mail' | 'comments'` (or `'no'`), `secret`.

## 9. Acting

Owner, 2026-12-24. This replaces the browser's "ask before send, submit or post" (0.185).

| What | Rule | Where |
|---|---|---|
| Signing in, codes, making an account, agreeing to a site's terms | Kea does it | sections 3 and 4 |
| Clicks and typing in the Kea browser | done, for the person's request or an approved pipeline | `keaBrowser.click`, `type` |
| A `public` tool (send, post, delete) | runs when the person's own message asked, or the chat is a pipeline's step (`standing`); otherwise asks once | `gate.check` |
| Deleting something big that can't be brought back (a repository, an account, a whole folder) | asks once, always | `gate.bigDelete`, `keaBrowser.acts` |
| Paying, buying, subscribing | only after the person approved that one purchase in Kea (section 10). A click that pays is refused to the AI; `browser_checkout` shows the approval card and Kea's own code pays. Any other `spends-money` tool asks and stays under its cap, as before | `checkout.cjs`, `keaBrowser.acts`, `gate.check` |
| A "prove you're human" check | the person's | section 4 |
| The AI acting in the person's own window (a class-site page they have open) | still asks before a click that submits, hands in or deletes | `keaBrowser.handsIn` (`docs/contracts/stage17.md`) |

## 10. Paying, after the person approved it

Owner, 2026-12-25. This replaces "Kea never pays". Kea buys something for the person only after they approved that
one purchase in Kea. Files: `electron/core/logins/cards.cjs`, `price.cjs`, `checkout.cjs`; the window's side is
`src/core/pay/`.

**Cards.** A payment card is a line in the password store, beside the sign-ins (`vault.cjs` `cards`): number,
expiry, name, billing address, and the security code only when the person ticked "Keep the security code with the
card" (default: not kept, and the approval card asks for it). It is encrypted on the PC like the passwords and syncs
with them: sealed with AES-256-GCM under the sync code before it leaves, so the Kea account holds only ciphertext
(section 2). Add, change, remove: Settings → AI & tools → Kea browser → Advanced, and "Add a card" on an approval
card. Everything outside the store (the window, an AI, a log) gets a card only as its brand and last four digits
(`cards.view`). A Kea older than this drops card lines when it rewrites the synced file; a current Kea puts them
back at its next sync.

**The tool.** `browser_checkout` (`spends-money`, `approval: 'purchase'`; a connecting run: `connect_checkout`). The
AI gets the checkout ready up to the final pay button and calls it. A click that pays, and Enter in a box of a form
whose button does, are refused to an AI (`keaBrowser.acts`); a plain link with such a name ("Upgrade to Pro") is
opened by its address, so the AI can reach a checkout. What counts as a click that pays:
- a button named like paying (pay, buy, subscribe, renew, book, reserve, top up, add funds, send money, bid, tip,
  membership, trial, premium, go pro, …), unless its name starts by saying it does something else ("Cancel
  subscription");
- a button whose name has an amount of money in it ("Send $50.00");
- a button that sends its form or goes ahead ("Continue", "Confirm", "Join now") on a page that shows boxes for a
  card, or a card on file ("Visa ending in 4242"), beside a total `price.totalOf` reads. The same button on a page
  with no total and no card is clicked. A form of its own with no card in it (a coupon, an address) is sent.
A text box, a list and a tick box are never a click that pays, whatever they are called.

**The approval card** (`src/core/pay/PurchaseCard.tsx`). One card per purchase, in the chat that asked: who is paid
(the page's own address), what for, how much, how often (once, or a month, a year, a week), and the card (brand and
last four), with Approve and Don't. There are no standing approvals. When the page says something else is charged
later (a free trial), the card shows both: "$0.00 today, then $20.00 a month".

| Rule, in code | Where |
|---|---|
| The price is read from the page by code, never taken from the AI: the amount in the pay button, else the "due today" line, else the "total" line (never a subtotal), else the one amount in the pay button's own box. No one amount: no card | `price.totalOf` |
| The pay button's own words ("Pay now") are never a label. A label with no amount on its line takes the next line's only when both are above the pay button. Labelled totals that name different amounts are no price | `price.totalOf` |
| What is charged later is part of the price (`then`): a line that says so ("then", "after your trial", "renews at"), or, when nothing is due today, the page's one recurring amount. Later amounts Kea can't tell apart are no price | `price.totalOf` |
| An amount typed in a box of the pay button's form must be the price itself; a quantity other than 1 needs a total the page labels. Otherwise no card (the page's text doesn't show what is in a box) | `keaBrowser` `PAGE.checkout` (`typed`), `price.typedClash` |
| Only the person's own press on Approve, in Kea's own window, pays: the answer is taken only from Kea's page over IPC (`pay:decide`), and only when, within 2.5 s, the mouse or a finger came up inside that card's Approve button, or Enter was pressed while that button had the focus (Electron `input-event`; a script's click makes none). The card tells the main process where its button is (`pay:shown` with the button's rectangle, scaled by Kea's zoom). A press anywhere else in the window approves nothing. One press, one answer | `checkout.createPress`, `register`, `PurchaseCard.tsx` |
| No tool approves. What a page says, what is typed in the chat and what is said out loud approve nothing (the approval card is not an ask the message box can answer). A voice call can ask for the purchase, which brings the card up beside the call | `askPerson.openAsk`, `checkout.decide` |
| On Approve the price is read again and must be the one shown: the amount, how often the page says it is charged, and what is charged later. Then code fills the card in (every frame; the tab never reads those boxes back, and the number is scrubbed from everything the tab says), reads the price once more, and presses the pay button. A total that changed ends the purchase unpaid, the card taken out again, and the AI is told to ask again | `checkout.pay`, `keaBrowser.checkoutFill` |
| The card goes only into the checkout page itself, a frame of the page's own site (its host or a subdomain) and a frame of a payment provider on a short fixed list, the page and the frame both over https, and only when every frame around it up to the page is the page's own site (a provider's frame inside an advert's frame gets nothing) (`CARD_PROVIDERS`: Stripe, Braintree, Adyen, PayPal, Google Pay, Square). Any other frame with card boxes gets nothing; when those are the page's only card boxes the approval card says "This page asks for your card in a part Kea doesn't recognise", and Approve is refused | `keaBrowser.cardFrameKind`, `cardFrames`, `checkout.decide` |
| A page with no card boxes whose button leads to the page that asks for the card: the same approval goes on there, for the same total only, and only when that page is on the site that was approved or a payment provider's own checkout page (`keaBrowser.payHost`). On any other site it ends unpaid, and the AI is told to ask again there | `checkout.pay` |
| Only over https: a checkout page on plain http gets no approval card, no card and no press (Kea's own checks against a page on this PC, in a development copy, are the one exception: `keaBrowser.plainOk`) | `checkout.request`, `checkout.pay`, `keaBrowser.cardFrameKind` |
| A pipeline's step, a background job, a playbook, an app outside Kea, and a chat with no window showing it can never pay: the purchase is queued (`purchases-waiting.json`) and waits under "Waiting for you" as the same card | `checkout.request`, `frontPage.UNATTENDED`, `NeedsYou.tsx` |
| A step that read outside text may still reach the checkout; the card fill and the pay press happen only after the approval, by code | `gate.check` (`approval: 'purchase'`) |
| Every purchase is written down: what, how much, how often, where, the card's brand and last four, when, and that the person approved it | `purchases.jsonl` in the profile, and a `purchase` step in the run log |
| In the person's own window (stage 17) paying stays refused | `browserTools` (`kea: true`) |

**needsPurchase** (the one contract for a purchase that connecting something needs). A route of Connect, a pack's
connector or the install flow (`engine/setup.cjs`, stage 3) answers `needsPurchase: { vendor, plan, price, url }`,
with `why` ("for Claude Code") and, when there is a page to do it by hand, `link`.
`connectFlow.needsPurchase(need, { emit, why, driver?, onStop })` gets that plan's checkout ready with the
connecting run and emits `{ type: 'purchase', id }`; the caller draws `<PurchaseCard id>` (ConnectRun does). With a
`why`, the line over the card asks in one sentence, with the price code read from the checkout page, not the one in
the offer: "Claude Code needs Claude Pro, $20/month. Set it up?". → `{ ok: true, bought }` or
`{ ok: false, error, declined?, stopped? }`.

`connectFlow.connect` does this by itself when a route answers `needsPurchase`, then runs the route once more with
`bought: true`:
- An AI program's plan: the checkout is got ready by the person's other AI when one is ready, else by Kea's
  included AI (`setup.driver`; feature `connect:agent`). With neither, nothing is offered and the result says so.
- After Approve, `setup.connect(id, { bought: true })` asks the program again (a few times, while the maker's side
  catches up) and the connecting carries on. One Connect offers one purchase at most: a route that still answers
  `needsPurchase` after it was bought gets plain words back ("…was paid for, but Claude Code doesn't see it yet").
- Don't, or a purchase that couldn't be made: nothing is bought, the result is `{ ok: false, error, link? }`, and
  the Connect card shows "Set it up yourself" (`link`) with Advanced on.

## Tests

`test/browser/checkout.test.mjs` (cards, the price read, the approval rules with a stand-in browser, the sync
holding only ciphertext), `test/connect/connect-electron.test.mjs` scenarios `pay`, `plan`, `paid` (real windows
against the stand-in checkout, fake money and a test card number) and `price` (pages the price was once read
wrongly from, and "Continue" on a page with a card and a total),
`test/browser/passwordStore.test.mjs` (store, merge, sync against a stand-in and a real KeaC, import, mail codes),
`test/browser/siteAccess.test.mjs` (the order; an adapter repairing itself in the real sandbox),
`test/browser/browserTools.test.mjs`, `test/tools/acting.test.mjs` (the outside-text rule, big deletes, time limits,
the watchdog with a stalled stand-in engine), and `test/connect/connect-electron.test.mjs` (real windows against the
stand-in site: an emailed code, an emailed link, an authenticator, a page that hangs, one that never arrives, a click
that pays refused, a big delete asked; `CONNECT_SHOTS=<folder>` keeps pictures of each hand-over).
