import type { Section } from '../types';

export const assistant: Section = {
  id: 'assistant',
  label: 'AI',
  icon: 'Sparkles',
  blurb: 'Press Ctrl+Shift+J in any file (document, PDF, spreadsheet, slides, code, photo or video), or click the ✦ button, to ask about it. It reads the file and makes the changes you ask for with the editor’s own tools; each change is one Ctrl+Z. It runs on the AI you choose below.',
  fields: [
    { key: 'assistant.enabled', group: 'AI in editors', label: 'Show the AI button in editors', type: 'toggle', default: true },
    // Which AI runs Kea: the engine, its model and how hard it thinks are the picker at the top of this page and
    // under the chat's header (components/assistant/EnginePicker.tsx); what each engine was last set to is ai.models.
    // (Settings → AI before the rebuild's Stage 3 had "Run AI features on", two models and a per-message switch:
    // data move 3 turned them into these.)
    {
      key: 'ai.geminiPerMinute',
      label: 'Gemini requests a minute (API key)',
      type: 'number',
      default: 0,
      min: 0,
      max: 600,
      step: 1,
      advanced: true,
      help: 'On Gemini’s free plan only a few requests a minute are allowed. 0: Kea sends them as they come, and when Gemini says to wait it waits and then keeps to the limit Gemini named. Set a number to keep under it from the start.'
    },
    // Background work and the limits (electron/core/governor; docs/contracts/stage10.md). The chat itself is never held back.
    { key: 'governor.maxJobs', group: 'Background work', label: 'Background jobs at once', type: 'number', default: 3, min: 1, max: 8, step: 1, advanced: true, help: 'Work the chat hands off so you can keep talking. More than this many wait their turn.' },
    { key: 'governor.softAt', group: 'Background work', label: 'Stop starting background work at', type: 'number', default: 80, min: 30, max: 100, step: 5, unit: '% of a limit', advanced: true, help: 'When your AI’s 5-hour, weekly or daily limit is this far used, new background jobs wait for the reset. Work you are waiting for still starts.' },
    { key: 'governor.hardAt', group: 'Background work', label: 'Pause running background work at', type: 'number', default: 95, min: 50, max: 100, step: 5, unit: '% of a limit', advanced: true, help: 'Running jobs pause after the step they are on and carry on by themselves when the limit resets, so the chat still has room.' },
    { key: 'governor.refresh', group: 'Background work', label: 'Check my AI’s limits while background work runs', type: 'toggle', default: true, advanced: true, help: 'A reading older than ten minutes is taken again while a job runs or waits to start, so a limit you used up elsewhere is seen before it cuts a job off. On a Claude plan each check is one tiny message.' },
    { key: 'governor.jobTokens', group: 'Background work', label: 'Budget for one background job', type: 'number', default: 500000, min: 50000, max: 10000000, step: 50000, unit: 'tokens', advanced: true, help: 'A medium job. Small ones get about a third, large ones three times as much. At its budget a job pauses and the chat asks you whether it should go on.' },
    { key: 'governor.dailyTokens', group: 'Background work', label: 'Background work a day, at most', type: 'number', default: 0, min: 0, max: 100000000, step: 100000, unit: 'tokens', advanced: true, help: '0: no limit of Kea’s own. Past it, background work waits until tomorrow.' },
    {
      key: 'governor.easy',
      group: 'Background work',
      label: 'Easy background jobs run on',
      type: 'select',
      default: 'same',
      advanced: true,
      options: [
        { value: 'same', label: 'The same model as the chat' },
        { value: 'cheaper', label: 'A cheaper model, when the engine has one' }
      ],
      help: 'Only jobs the AI marks as simple (sorting, renaming, collecting). Everything else stays on your model.'
    },
    { key: 'governor.spill', group: 'Background work', label: 'At a limit, move background work to another AI I connected', type: 'toggle', default: false, advanced: true, help: 'Off: jobs wait for the reset. On: a job that hasn’t started yet may start on another connected AI that has room.' },
    // "Take me to …" (electron/core/goto, src/core/goto; docs/contracts/stage18.md).
    { key: 'goto.chat', group: 'Going places', label: 'In a chat, “take me to …” goes straight there', type: 'toggle', default: true, advanced: true, help: 'A message that only asks to open something (“take me to my exam due tonight”, “bring up the budget spreadsheet”) opens it at once, without waiting for the AI. Off: every message goes to the AI, which can still open things.' },
    { key: 'goto.ai', group: 'Going places', label: 'When more than one thing fits, let the AI pick', type: 'toggle', default: true, advanced: true, help: 'Kea finds where to go by itself. Only when several things fit what you said does it ask your AI one short question: what you said and those few names, nothing else. Off: Kea shows you the few and you pick.' },
    // The project brain (electron/core/brain; docs/contracts/stage11.md): what keeps each project's notes in order by itself.
    { key: 'brain.on', group: 'Notes', label: 'Keep each project’s notes in order by itself', type: 'toggle', default: true, advanced: true, help: 'In the background Kea merges notes that repeat, flags research that has gone old, keeps the brief short, and keeps what you said in a project’s chats that will matter later (a preference, an event, a decision). Every pass is in the run log with Undo. Off: notes change only when you or the chat change them.' },
    { key: 'brain.everyHours', group: 'Notes', label: 'Look at a project’s notes at most every', type: 'number', default: 24, min: 1, max: 336, step: 1, unit: 'hours', advanced: true, when: (v) => v['brain.on'] !== false, help: 'Only projects whose notes or chats changed are looked at. One question to your AI a project a pass.' },
    { key: 'brain.briefSize', group: 'Notes', label: 'A project’s brief stays under', type: 'number', default: 3000, min: 500, max: 6000, step: 100, unit: 'characters', advanced: true, when: (v) => v['brain.on'] !== false, help: 'The brief is read into every chat of the project, so it stays short. What doesn’t fit moves to a note, never away.' },
    { key: 'brain.staleDays', group: 'Notes', label: 'Research counts as maybe out of date after', type: 'number', default: 90, min: 7, max: 730, step: 1, unit: 'days', advanced: true, when: (v) => v['brain.on'] !== false, help: 'A research note older than this is marked, and the AI checks it again before relying on it.' },
    // Kea's browser and the password store (electron/core/logins; docs/contracts/stage15.md).
    { key: 'sites.adblock', group: 'Kea’s browser', label: 'Block ads and trackers', type: 'toggle', default: true, advanced: true, help: 'In every page Kea opens: class sites, the pages the AI works in and the windows that connect a service. Uses the same filter lists as uBlock Origin (EasyList, EasyPrivacy), updated weekly. uBlock Origin itself can’t run inside Kea.' },
    { key: 'logins.emailCodes', group: 'Kea’s browser', label: 'Read sign-in codes and confirmation links from my connected email', type: 'toggle', default: true, advanced: true, help: 'When a site emails a code or a “confirm your email” link while Kea signs in or makes an account for you, Kea reads that one email itself and carries on. The AI never sees the code. Off: Kea hands you the window to type it. Connecting Gmail asks Google for reading only while this is on.' },
    { key: 'logins.sync', group: 'Kea’s browser', label: 'Keep saved sign-ins the same on all my PCs', type: 'toggle', default: true, advanced: true, help: 'Through your Kea account, encrypted on this PC with a sync code only your PCs have: your Kea account keeps them and can’t read them. The code is under “Kea browser: saved sign-ins” below.' },
    { key: 'browser.pages', group: 'Kea’s browser', label: 'The chat works in the page I have open in Kea', type: 'toggle', default: true, advanced: true, help: 'When a class-site page, the school library or another page Kea shows is in front of you, the chat knows which page you mean by “this page”, reads it when you ask about it, and can click and fill things in there. Handing in, sending or deleting in your own window always asks you first. Off: the chat leaves your own windows alone.' },
    { key: 'browser.outside', group: 'Kea’s browser', label: 'Open pages in my own browser, not Kea’s', type: 'toggle', default: false, advanced: true, help: 'A class-site page Kea would show you in its own window opens in your default browser (Firefox, Chrome, Edge) instead, where you sign in yourself. Kea’s own work on websites still happens in Kea’s browser, where it is signed in as you and can work out of sight.' },
    {
      key: 'ai.codexConnectors',
      label: 'Let Codex chats use my own ChatGPT apps and plug-ins',
      type: 'toggle',
      default: false,
      advanced: true,
      help: 'Off: a chat on Codex has Kea’s tools only. On: the apps and plug-ins you set up in ChatGPT and Codex load beside them. Codex runs a tool of theirs that calls itself read-only without asking, so turn this on only for apps you trust.'
    },
    // (electron/core/engine/setup.cjs, install.cjs: Kea gets the AI programs itself and signs them in.)
    { key: 'ai.signInForMe', label: 'Sign in to my AI plan for me', type: 'toggle', default: true, advanced: true, help: 'When you connect Claude or Codex, Kea works the sign-in page itself in a hidden window: your email, the code from your connected mailbox, a saved password. Off: the sign-in page opens in your own browser and you do it there. Google’s sign-in always opens in your own browser.' },
    { key: 'ai.engineUpdates', label: 'Keep the AI programs Kea installed up to date', type: 'toggle', default: true, advanced: true, help: 'Claude Code, Codex and Gemini CLI copies that Kea installed (in Kea’s own folder, about 0.3 to 0.6 GB each) are checked once a day and updated quietly; a new version that doesn’t start or loses your sign-in is put back. A copy you installed yourself is never touched. To install one by hand instead, see its maker’s page: code.claude.com/docs/en/setup, developers.openai.com/codex/cli, antigravity.google/docs/cli/install.' },
    { key: 'assistant.usageBars', label: 'Show my plan’s 5-hour and weekly usage in the AI tab', type: 'toggle', default: true, when: (v) => v['ai.engine'] === 'claude-code' },
    // (electron/core/connect/claudeConnectors.cjs. On by default; the switch and the list of connectors found are under Advanced.)
    {
      key: 'assistant.connectors',
      label: 'Use my Claude connectors',
      type: 'toggle',
      default: true,
      advanced: true,
      when: (v) => v['ai.engine'] === 'claude-code',
      help: 'The connectors and tools you set up for Claude on this PC (for example Gmail, Google Drive or Notion) work in Kea’s AI too. Looking things up, drafts and ordinary changes just happen; before anything is sent, posted, deleted or paid for, Kea asks you in the chat. Nothing from them goes through Kea’s servers.'
    },
    // (electron/core/connect/claudeChrome.cjs: Claude Code's --chrome, every call asked of Kea's gate. Off by default.)
    {
      key: 'assistant.claudeChrome',
      label: 'Let Claude use your Chrome (Claude in Chrome extension)',
      type: 'toggle',
      default: false,
      advanced: true,
      when: (v) => v['ai.engine'] === 'claude-code',
      help: 'For sites that refuse sign-in in Kea’s own browser, such as Google: in a chat, the AI can work in the Chrome you already use, where you are signed in. It needs the Claude in Chrome extension (claude.ai/chrome), signed in to the same Claude account; without it the AI tells you so. Looking at pages, clicking and typing just happen; before one of your files is put on a site, Kea asks you in the chat. Kea can’t see which button a click presses there, so paying and “prove you’re human” checks are left to you by the AI’s instructions and the extension’s own rules.'
    },
    // (electron/core/engine/sessionRules.cjs: what a Claude Code or Codex run in a project's folder is given.)
    {
      key: 'assistant.sessionRules',
      label: 'Project guidelines for Claude Code and Codex',
      type: 'toggle',
      default: true,
      advanced: true,
      when: (v) => v['ai.engine'] === 'claude-code' || v['ai.engine'] === 'codex',
      help: 'Work in a project’s folder follows the project’s brief and progress note, is checked with the project’s own check before it is called done (a test or build command, or a file that must open; the AI notes it when it learns it), and can’t read secrets files such as .env or Kea’s own store. On Claude Code Kea runs the check itself when the work stops and sends it back, twice at most, if it fails.'
    },
    {
      key: 'design.style',
      group: 'Design',
      label: 'Your house style (optional)',
      type: 'text',
      default: '',
      help: 'A line the AI follows in every design, e.g. “clean editorial, navy and warm orange, Bahnschrift headlines, lots of white space”. Overrides Kea’s defaults; leave empty for Kea’s own high standard.'
    },
    {
      key: 'design.guidelinesFolder',
      group: 'Design',
      label: 'Your own design guidelines',
      type: 'folder',
      default: '',
      help: 'A folder of Markdown or text files (brand rules, style guides, research). The AI reads them before designing and they take priority over Kea’s built-in guide.'
    },
    {
      key: 'assistant.buildEffort',
      label: 'How hard the AI thinks while planning and building',
      when: (v) => v['ai.engine'] !== 'kea-account',
      type: 'select',
      default: 'xhigh',
      advanced: true,
      options: [
        { value: 'medium', label: 'Medium' },
        { value: 'high', label: 'High' },
        { value: 'xhigh', label: 'Extra high (recommended, like a coding session)' },
        { value: 'max', label: 'Maximum (slowest, most tokens)' }
      ],
      help: 'Building a pipeline, or any chat where you asked it to build something. Other messages use “How hard the AI thinks”.'
    },
    { key: 'assistant.autoLook', label: 'Show the AI a picture of photos, slides and video frames with each message', type: 'toggle', default: true, help: 'Off: the AI looks only when it decides to (or when you press the eye button). Each picture costs about 1,600 tokens.' },
    { key: 'assistant.track', label: 'Make the AI’s document edits as suggestions', type: 'toggle', default: true, help: 'Edits show as tracked changes you accept or reject one by one (or all at once), instead of changing the text directly. Off: the AI edits the text directly (each change is still one Ctrl+Z).' },
    {
      key: 'assistant.problemReports',
      label: 'Send anonymous problem reports',
      type: 'toggle',
      default: true,
      help: 'When the AI can’t do something you asked, gets something wrong, or something in Kea seems broken, it can send Kea’s developer a short note about that request so it gets fixed. The note says what was asked and what went wrong, never your name, account, files or what you wrote; emails, links, file paths and numbers are taken out before it’s sent. Notes the AI writes show in the chat. Kea also sends one by itself, in the background, when a request ends in an error, a tool keeps failing, or the AI says it can’t do what you asked (on your own Claude plan: only the kind of problem and the tools’ names, no words from the chat).'
    },
    // (Its switch is in Settings → Connections, beside the list of what Kea couldn't do (components/connections/
    // Limits.tsx): declared here for its default, never drawn here.)
    {
      key: 'assistant.gapReports',
      label: 'Share what Kea couldn’t do with Kea’s developer',
      type: 'toggle',
      default: false,
      advanced: true,
      when: () => false,
      help: 'When a request ends with the AI unable to do it, Kea keeps a note of what was missing (a tool, a connection, access) on this PC. On: the note is also sent to Kea’s developer so the missing piece gets built, with emails, links, file paths, numbers and names of open files taken out. Off: it stays on this PC.'
    },
    { key: 'assistant.placeholderComments', label: 'Turn placeholders the AI leaves into margin comments', type: 'toggle', default: true, advanced: true, help: 'Things like “[insert source]” or “TODO” that the AI adds get a comment saying what’s still needed. Placeholders you typed yourself are left alone.' },
    { key: 'assistant.flashEdits', label: 'Briefly highlight what the AI changes', type: 'toggle', default: true, help: 'The AI edits in the background: your cursor, selection, scroll and focus stay where they are, and you can keep typing. Each change is one Ctrl+Z.' },
    { key: 'assistant.flashSeconds', label: 'Highlight the AI’s changes for', type: 'number', default: 2.4, min: 0.5, max: 10, step: 0.1, unit: 'seconds', advanced: true, when: (v) => v['assistant.flashEdits'] !== false },
    { key: 'assistant.followEdits', label: 'Scroll to the AI’s changes as they happen', type: 'toggle', default: false, advanced: true, help: 'Only while you aren’t typing or moving around yourself. Off: the page and slide you’re on stay put.' },
    { key: 'assistant.web', label: 'Let the AI search the web (to find and check sources)', type: 'toggle', default: true, help: 'The AI can look things up and open web pages, for example to verify a source before citing it. On your own Claude plan, searches count toward your plan’s usage.' },
    { key: 'assistant.showThinking', label: 'Show the AI’s reasoning (folded)', type: 'toggle', default: false, advanced: true },
    // (Kea 0.161: notes that fill in by themselves, lib/contextNotes.ts.)
    { key: 'assistant.trimHistory', label: 'Don’t re-send old file reads and pictures', type: 'toggle', default: true, advanced: true, help: 'Each step of a reply re-sends the whole conversation. With this on, a file the AI read or a picture it took in an earlier message is replaced by a one-line note (it reads it again if it needs it), which uses far less of your AI limits. Turn off only to compare.' },
    {
      key: 'assistant.planWarm',
      label: 'Keep your Claude plan ready in the background',
      type: 'toggle',
      default: true,
      advanced: true,
      help: 'Pipeline steps on your Claude plan (AI presets, Search the web, judging, directing a video) answer about a second sooner: Kea starts the next one ahead of time, only when a run you started has more steps of that kind to come (never on a schedule or another trigger). It uses none of your plan’s usage while it waits, and each one answers a single request, so nothing carries over between requests. Each waiting one takes about 230 MB of memory.'
    },
    { key: 'assistant.planWarmMinutes', label: 'Stop keeping it ready when unused for', type: 'number', default: 5, min: 1, max: 60, step: 1, unit: 'minutes', advanced: true, when: (v) => v['assistant.planWarm'] !== false },
    { key: 'assistant.planWarmCount', label: 'Most kinds of request kept ready at once', type: 'number', default: 2, min: 1, max: 4, step: 1, advanced: true, when: (v) => v['assistant.planWarm'] !== false, help: 'One for each kind of step that ran recently (for example sorting mail and searching the web).' },
    // (Kea 0.152: each document's sidebar conversation kept on this PC, lib/docChats.ts; how it goes on, docChatCore.ts.)
    { key: 'assistant.docChats', label: 'Keep each document’s AI conversation', type: 'toggle', default: true, help: 'Reopen a document (even after Kea restarts) and its AI chat is there, ready to go on. Each document has its own; one never sees another’s. They stay in Kea on this PC and are never synced.' },
    {
      key: 'assistant.docChatStart',
      label: 'On your Claude plan, a document’s conversation goes on by',
      type: 'select',
      default: 'auto',
      advanced: true,
      when: (v) => v['assistant.docChats'] !== false,
      options: [
        { value: 'auto', label: 'Whichever uses less of your plan (recommended)' },
        { value: 'resume', label: 'Always continuing the whole conversation' },
        { value: 'fresh', label: 'Always starting over from a short recap' }
      ],
      help: 'Continuing is cheap while your plan still has the conversation ready (about an hour after the last message). After that, a long conversation would be sent again in full, so it starts over from a short recap of the chat and the document as it is now.'
    },
    { key: 'assistant.compactAtK', label: 'Summarise a conversation’s older part once it passes', type: 'number', default: 150, min: 20, max: 900, step: 10, unit: 'thousand tokens', advanced: true, help: 'On another AI, an API key or Kea’s AI: the older part becomes a summary and the newest turns stay whole, like a coding session. (On your Claude plan, Claude Code does this itself.)' },
    {
      key: 'assistant.planChatStart',
      label: 'Pipeline, project and building chats go on by',
      type: 'select',
      default: 'resume',
      advanced: true,
      when: (v) => v['assistant.docChats'] !== false,
      options: [
        { value: 'resume', label: 'Always continuing the whole conversation, like a coding session (recommended)' },
        { value: 'same', label: 'The same rule as other documents' }
      ],
      help: 'The whole conversation goes on, however long ago it was; when it grows very long, older parts are summarised. It uses more of your plan after a long break than a recap would.'
    },
    { key: 'assistant.docChatWarmMinutes', label: 'Continue the whole conversation up to', type: 'number', default: 55, min: 0, max: 600, step: 5, unit: 'minutes after its last message', advanced: true, when: (v) => v['assistant.docChats'] !== false && (v['assistant.docChatStart'] || 'auto') === 'auto' },
    { key: 'assistant.docChatMaxWarmK', label: '…while it’s at most', type: 'number', default: 120, min: 5, max: 1000, step: 5, unit: 'thousand tokens', advanced: true, when: (v) => v['assistant.docChats'] !== false && (v['assistant.docChatStart'] || 'auto') === 'auto' },
    { key: 'assistant.docChatMaxColdK', label: 'After that, still continue a conversation of at most', type: 'number', default: 15, min: 0, max: 1000, step: 1, unit: 'thousand tokens', advanced: true, when: (v) => v['assistant.docChats'] !== false && (v['assistant.docChatStart'] || 'auto') === 'auto', help: 'Smaller ones cost about the same either way, and continuing keeps every detail.' },
    { key: 'assistant.showSteps', label: 'List every step the AI takes', type: 'toggle', default: false, advanced: true, help: 'Off: the steps fold into one line you can open. On: each step is listed as it happens.' },
    { key: 'assistant.showUsage', label: 'Show tokens used under the conversation', type: 'toggle', default: true, advanced: true },
    { key: 'assistant.assignmentBar', group: 'Assignments', label: 'Show the assignment bar in documents and presentations', type: 'toggle', default: true, help: 'Only on a file linked to an assignment: what it’s for, an estimated grade, the checklist and Make suggestions. Link a file from its menu or the chat.' },
    { key: 'assistant.gradeEstimate', label: 'Show an estimated grade', type: 'toggle', default: true, when: (v) => v['assistant.assignmentBar'] !== false, help: 'Kea compares the rubric with your file when you press Refresh. It’s a draft estimate, not a grade.' },
    { key: 'assistant.gradeAutoFirst', label: 'Estimate once when the bar first appears', type: 'toggle', default: false, advanced: true, when: (v) => v['assistant.assignmentBar'] !== false && v['assistant.gradeEstimate'] !== false, help: 'Off: only when you press Refresh.' },
    { key: 'assistant.gradeFromInstructions', label: 'Without a rubric, offer a rough estimate from the instructions', type: 'toggle', default: true, advanced: true, when: (v) => v['assistant.assignmentBar'] !== false && v['assistant.gradeEstimate'] !== false },
    {
      key: 'assistant.gradeModel',
      label: 'Model for grade estimates',
      type: 'select',
      // (Opus 5.5 by name, 2026-12-14: grading follows the sidebar's model only when the person picks that here.)
      default: 'claude-opus-5-5',
      advanced: true,
      when: (v) => v['assistant.assignmentBar'] !== false && v['assistant.gradeEstimate'] !== false,
      options: [
        { value: 'claude-opus-5-5', label: 'Claude Opus 5.5 (recommended)' },
        { value: '', label: 'The same as the chat’s model' },
        { value: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
        { value: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (quickest)' },
        { value: 'claude-fable-5-2', label: 'Claude Fable 5.2' }
      ]
    },
    {
      key: 'assistant.gradeEffort',
      label: 'How hard the AI thinks about grade estimates',
      type: 'select',
      default: 'low',
      advanced: true,
      when: (v) => v['assistant.assignmentBar'] !== false && v['assistant.gradeEstimate'] !== false,
      options: [
        { value: 'low', label: 'Low (quickest)' },
        { value: 'medium', label: 'Medium' },
        { value: 'high', label: 'High (most careful)' }
      ]
    },
    { key: 'assistant.nameFromAssignment', label: 'Name a file after the assignment it’s for', type: 'toggle', default: true, help: 'A new, empty file, or a saved one that still has a name Kea gave it (“Document 2”, “MLA essay”), is named after the assignment. Files you named keep their name, and an existing file is never overwritten.' },
    { key: 'templates.classFormat', label: 'Start new documents in the class’s format', type: 'toggle', default: true, help: 'When a new document is linked to an assignment, Kea sets the citation style, font, size, spacing and margins its syllabus asks for (only what the syllabus says).' },
    { key: 'templates.fillClass', label: 'Fill in the class and instructor in a template’s heading', type: 'toggle', default: true, help: 'When a document made from the MLA, APA or Chicago template is linked to an assignment, its “Instructor Name” and “Course Name” lines become the real ones.' },
    // (Claude Code and Codex sessions, 2026-12-10: a feature you turn on; only it names the two tools. Code:
    // electron/sessions/, src/components/sessions/, pipeline step "Ask Claude Code".)
    { key: 'sessions.enabled', group: 'Claude Code and Codex sessions', label: 'Claude Code and Codex sessions', type: 'toggle', default: false, advanced: true, help: 'Adds Sessions to the left: every Claude Code and Codex session on this PC, any project, to search, name, describe, link to a folder and continue in Kea; background agents with a queue; and an “Ask Claude Code” pipeline step. It runs your own Claude Code and Codex with your own accounts and settings. Kea never signs in for you or reads your keys. The conversations stay on this PC, except a project you set to travel with its folder: then its conversations are copied into that folder (Sessions → Projects; you’re asked first).' },
    { key: 'sessions.concurrent', label: 'Background sessions at once', type: 'number', default: 2, min: 1, max: 8, step: 1, advanced: true, when: (v) => v['sessions.enabled'] === true, help: 'More wait in the queue. Pipeline “Ask Claude Code” steps count too.' },
    {
      key: 'sessions.defaultMode',
      label: 'Continue Claude Code sessions with',
      type: 'select',
      default: '',
      advanced: true,
      when: (v) => v['sessions.enabled'] === true,
      options: [
        { value: '', label: 'Your Claude Code settings (asks you in Kea)' },
        { value: 'acceptEdits', label: 'Accept file edits without asking' },
        { value: 'plan', label: 'Plan only (no changes)' }
      ],
      help: 'Kea never approves anything by itself. Modes that skip permission checks can only be picked for one session you start yourself, with a warning. A pipeline’s “Ask Claude Code” step never skips or auto-approves them: it asks you, plans only, or refuses.'
    },
    { key: 'sessions.notify', label: 'Windows notifications for permission requests and finished background sessions', type: 'toggle', default: true, advanced: true, when: (v) => v['sessions.enabled'] === true, help: 'Only when Kea isn’t the window in front. Inside Kea they show as cards in the corner either way.' },
  ]
};
