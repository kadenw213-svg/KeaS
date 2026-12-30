<p align="center"><img src="build/icon.png" width="96" alt=""></p>

# Kea School

Kea School keeps up with your classes and helps you study for them. It signs in to your school's class site (Canvas
or D2L Brightspace), puts every piece of graded work on one calendar with the files and pages it belongs to, and
turns your course material into practice questions, guides and lessons. It runs on Windows, with an Android app for
what's due and for handing in paper work.

## Install

**Windows 10 or 11 (64-bit):** download `Kea-Setup-….exe` from the
[latest release](https://github.com/kadenw213-svg/KeaS/releases/latest) and run it. The installer isn't code-signed
yet, so Windows may show a warning; choose **More info → Run anyway**. It updates itself after that.

**Android 6 or later:** download `Kea-Android.apk` from the same release and open it on your phone.

The AI parts run on the AI you connect: Claude Code or Codex on your own plan, or an API key.

## Your classes

- **Class sites.** Kea signs in to your class site in its own browser window and reads it through the site's API,
  with your own signed-in session, not by scraping pages. Several sites can be connected at once and read as one
  list of classes.
- **One calendar.** Every assignment, quiz, discussion and test is placed on the calendar, linked to its files,
  outside platforms and turn-in page. An extension given to you alone is read from your own lists and marked
  Extended. Graded work shows its score; you check it off.
- **A daily check** catches new work, changed dates, grades, messages and announcements, mostly without AI. Only
  what changed is read again.
- **The class library.** Every file a class site shows (slides, readings, review sheets, study guides) is downloaded
  once and turned into text by code, so studying draws on the class's own material.
- **Your own calendar app too.** Calendar → Share gives a private link that Google Calendar, Apple Calendar or
  Outlook can subscribe to.
- **Hand in.** Send an open file to an assignment folder: Kea opens that folder's page with the file already in the
  upload box, and you press Submit. Kea never submits for you and never takes a quiz for you.

## Studying

- **Assignment guides.** Each assignment gets a guide written ahead of time: what it's about and its goal, the steps
  in order, what to hand in and where, and the rubric. The class site's own wording is always there underneath.
- **Practice questions** at exam level, written ahead from the class's own material: near-miss choices, no
  giveaways, real pictures where they help. Review brings back a new version of a question, never the same one word
  for word.
- **Teach me this.** After a question you missed or didn't know, Kea writes a short lesson on it, streamed in as it
  is written, with a check question at the end. Follow-up questions continue the same lesson.
- **Mastery.** Each topic goes from Not started to Learning to Mastered, and only a quiz marks it Mastered. Classes
  are laid out by week, with that week's chapters under each.
- **Practice tests.** A set of questions drawn from a test's chapters, with no feedback until the end; then the
  score by topic and every miss with its explanation.
- **Study sets.** Learn, Match, Test and spaced Review on flashcard sets, including sets pasted in from Quizlet, all
  on your computer with no AI. Listen reads a set aloud, hands-free.
- **Classes you make.** Give a topic, a level and a length in hours, and your AI plans a self-paced class: a class
  map to check first, then chapters in learning order with real open readings and questions for each concept.
- **Kea classes.** Join an instructor's class with a code or link for its sessions, study sets and leaderboards.

## Phone

The Android app shows what's due, your classes, calendar, messages and grades, sends the notifications that matter
(grades come as a quiet digest), and scans paper homework into a PDF to hand in. It gets everything from your Kea
account. Studying with the AI stays on the computer.

## Accounts and sync

Kea School works without an account: everything stays on the computer. A free Kea account (**Sign in with Google**
or Microsoft; there's no Kea password) keeps your classes in step between your computers and your phone through Kea
cloud.

## Built with

Electron, React and TypeScript. A Python engine keeps the class database in SQLite. The phone app is built with
Capacitor. PDFs use pdf.js and pdf-lib, OCR uses Tesseract, and voice typing uses Whisper through Transformers.js.
Small local models (llama.cpp) only choose between options Kea gives them and never write text.

## Developing

```
npm install
npm run dev                                  # hot reload
npm run typecheck
npm run dist                                 # the Windows installer
node scripts/mobile-apk.cjs                  # the Android app
node packs/school/test/canvas/run.cjs        # the Canvas reader end to end, no Canvas school needed
```

The School code is in `packs/school/`: `main/` reads the class sites and writes the questions and guides, `ui/` is
the screens, and `resources/scholar/engine` is the Python engine (`.venv/Scripts/python -m pytest -q` there runs its
tests). The phone app is in `mobile/`. The full map and the release steps are in
[docs/DEVELOPING.md](docs/DEVELOPING.md).

## Feedback

Report bugs and ideas through **Settings → Feedback**, or [open an issue](https://github.com/kadenw213-svg/KeaS/issues).

## License

MIT. Includes content from Wikimedia Commons, and models under the OpenAI Whisper (MIT), Llama 3.2 Community and
Qwen2.5 (Apache 2.0) licences.
