<p align="center">
  <img src="build/icon.png" width="96" alt="Kea logo">
</p>

<h1 align="center">Kea</h1>

<p align="center">
  Ask for it, and Kea does it: files, calendar, school and work in one app, for Windows and Android.
</p>

<p align="center">
  <a href="https://github.com/kadenw213-svg/kea/releases/latest"><b>⬇ Download Kea</b></a>
</p>

---

Kea is one place to ask for things and get them done on your own computer. You talk to it in a chat; it opens,
writes and edits your files, keeps your calendar and notes, and runs longer jobs in the background while you keep
talking. School, Work and Pipelines are packs you turn on when you want them.

## The chat

Every chat can use Kea's tools: your files and their editors, the calendar, your notes, the web, and the services
you connect. Kea runs on the AI you choose: Claude Code, Codex, Gemini CLI or Antigravity CLI on your own plan, an
API key, or the AI included with a Kea account. Anything that sends, posts, pays or submits waits for your say.

## Files

Kea opens and saves Word, Excel, PowerPoint, OpenDocument and PDF files directly on your computer, and Google Docs,
Sheets and Slides from your Drive. The document editor handles tracked changes, comments, citations and equations.
The spreadsheet has a formula engine with 140+ functions, plus charts. The PDF editor can change existing text,
fill in and sign forms, redact, and make scanned pages searchable with OCR. There are editors for photos, video and
code too. Call Claude from any of Kea's windows: you talk, it talks back and does the work in Kea (on your Claude plan). Voice typing runs Whisper on your own machine. The chat beside a file edits that file with the editor's
own tools, each change one Ctrl+Z.

## Calendar, notes and workspaces

One calendar shows everything with a date: your own events, and what the packs add (class work, shifts). Notes are
plain files Kea and you both read and write. Workspaces keep the files, chats and notes of one part of your life
together.

## School

Kea signs in to your class site in its own browser window and reads it through the site's API, not by scraping
pages. Each class's work is placed on the calendar, linked to the files, outside platforms and turn-in pages it
belongs to. A daily check catches new work, changed dates, messages and announcements, mostly without AI. For
studying, Kea writes practice questions from your course material and teaches what you miss. Works with schools
that use Canvas or D2L Brightspace.

## Work

For a team: schedules, availability, a time clock, certifications and payroll preparation, run from the
organization's own computer. You join an organization with its join code.

## Pipelines

Jobs Kea runs for you on a schedule or when something happens, built by describing them in a chat.

## Phone

The Android app shows your classes, calendar, inbox and grades, and scans paper homework into a PDF to turn in.
It gets them from your Kea account.

## Accounts and sync

Kea works without an account: everything stays on the device. A free Kea account (**Sign in with Google** or
Microsoft; there's no Kea password) keeps your things in step between your computers and your phone, through Kea
cloud or a synced folder you choose (Google Drive, OneDrive, Dropbox). Once signed in, you stay signed in on that
device, offline too, until you sign out.

## Install

**Windows 10 or 11 (64-bit):** download `Kea-Setup-….exe` from the
[latest release](https://github.com/kadenw213-svg/kea/releases/latest) and run it. The installer isn't
code-signed yet, so Windows may show a warning; choose **More info → Run anyway**. Kea updates itself after that.

**Android 6 or later:** download `Kea-Android.apk` from the same release and open it on your phone.

## Built with

Electron, React and TypeScript, with pdf.js and pdf-lib for PDFs, TipTap for documents, and CodeMirror for
plain text. A Python engine keeps the class database in SQLite. The phone app is built with Capacitor. Voice
typing uses Whisper through Transformers.js, and OCR uses Tesseract. Small local models (llama.cpp) only choose
between options Kea gives them and never write text. To build Kea from source, see
[docs/DEVELOPING.md](docs/DEVELOPING.md).

## Feedback

Report bugs and ideas through **Settings → Feedback** in Kea, or [open an issue](https://github.com/kadenw213-svg/kea/issues).

---

MIT licensed. Includes content from Wikimedia Commons, and models under the OpenAI Whisper (MIT), Llama 3.2 Community and Qwen2.5 (Apache 2.0) licences.
