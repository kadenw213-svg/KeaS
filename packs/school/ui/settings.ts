import type { Section } from '../../../src/core/packs/api/settings';

export const scholar: Section = {
  id: 'scholar',
  label: 'Classes and study',
  icon: 'GraduationCap',
  blurb: 'Your classes, their chapters and calendar. Classes from your class sites are kept up to date by scans that run in the background through your Kea account (or your own Claude plan, under Advanced).',
  fields: [
    {
      key: 'scholar.scanEvery',
      group: 'Checking your classes',
      label: 'Check my classes',
      type: 'select',
      default: '1',
      options: [['1', 'Every day'], ['2', 'Every 2 days'], ['3', 'Every 3 days'], ['7', 'Once a week'], ['0', 'Only when I ask (Scans → Check my classes now)']].map(([value, label]) => ({ value, label })),
      help: 'Anything that needs you, missed work, and any new class (scanned in full). Kea checks first by itself and only uses AI for classes where something changed.'
    },
    {
      key: 'scholar.scanTime',
      label: 'Run the checks after',
      type: 'select',
      default: '05:00',
      options: ['03:00', '04:00', '05:00', '06:00', '07:00', '08:00', '12:00', '18:00'].map((t) => ({ value: t, label: new Date(`2000-01-01T${t}`).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) })),
      help: 'If Kea is closed then, the check runs the next time it opens.'
    },
    {
      key: 'scholar.inboxMinutes',
      label: 'Look for new announcements, grades, feedback and messages every',
      type: 'select',
      default: '30',
      options: [['15', '15 minutes'], ['30', '30 minutes'], ['60', 'Hour'], ['180', '3 hours'], ['720', '12 hours'], ['1440', 'Day'], ['0', 'Only with the class check']].map(([value, label]) => ({ value, label })),
      help: 'A quick look done by Kea itself (no AI usage). Each new thing shows in Notifications as its own item, with a notification.'
    },
    {
      key: 'scholar.weeklyDay',
      label: 'Update links, chapters and class changes',
      type: 'select',
      default: 'daily',
      options: [{ value: 'daily', label: 'Every day' }, ...['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'].map((d) => ({ value: d, label: `Every ${d[0].toUpperCase() + d.slice(1)}` }))],
      help: 'Kea compares each class with last time by itself; its AI only reads a class when something moved, so checking daily rarely costs anything.'
    },
    {
      key: 'scholar.fullCheckDays',
      label: 'Full check (outside platforms like ALEKS) every',
      type: 'select',
      default: '1',
      options: [['1', 'Day'], ['2', '2 days'], ['3', '3 days'], ['7', 'Week']].map(([value, label]) => ({ value, label })),
      help: 'Outside platforms’ gradebooks can’t be checked without AI, so on the other days only classes with something new are read. Every day uses a little more of your AI limits.'
    },
    { key: 'scholar.pagePictures', label: 'Look at pictures on class pages when a page is mostly a picture', type: 'toggle', default: true, advanced: true, help: 'For a schedule or due-date table posted as a picture. Class scans then also see that page’s biggest pictures (at most 3, made small, only from your class site), and copy every date, point value and due time from them. Uses a little more of your AI limits on those pages only.' },
    { key: 'scholar.addressMap', label: 'Remember the addresses of pages Kea keeps opening', type: 'toggle', default: true, advanced: true, help: 'Class scans open pages they read last time (a week’s module, a topic) straight from their address instead of clicking through again, which uses less of your AI limits. Each class’s home page, announcements and content list are still read fresh every time, and anything new there is clicked through as usual. An address that stops working is dropped and found again.' },
    { key: 'scholar.readingBeside', label: 'Read class pages on my own AI, beside the class scan', type: 'toggle', default: false, advanced: true, help: 'A second way of reading your class pages that works on any AI you connect: Kea fetches each changed page, your AI points at the lines that name work, and Kea reads and checks every date itself. It runs next to the class scan and changes nothing on your calendar; each class shows one line when a date needs a look. It uses a little of your own AI’s limits, never Kea’s included AI.' },
    { key: 'scholar.curriculumCheck', label: 'Match chapters to each syllabus', type: 'toggle', default: true, help: 'Every day Kea compares each class’s chapters with its syllabus outcomes and topical outline by itself; its AI only fixes a class when something doesn’t match. Shown under each class → Readings → Syllabus.' },
    { key: 'scholar.hidePastClasses', label: 'Hide classes that have ended', type: 'toggle', default: true, help: 'Only your current classes show in School’s class list. A finished class keeps its work, grades and files: open it from Past classes at the bottom of the list, where you can also delete it.' },
    { key: 'scholar.pastClassDays', label: 'Keep a finished class in the list for', type: 'number', default: 0, min: 0, max: 120, step: 1, unit: 'days', advanced: true, when: (v) => v['scholar.hidePastClasses'] !== false, help: 'Days after its end date, for example to watch for a final grade. 0 hides it the day after it ends.' },
    { key: 'scholar.checkEndedDays', label: 'Keep checking a finished class for', type: 'number', default: 14, min: 0, max: 120, step: 1, unit: 'days', advanced: true, help: 'Days after its end date that Kea still checks the class site for it (final grades, feedback). After that its checks stop and it uses none of your AI limits.' },
    { key: 'gcal.dueAs', group: 'Google Calendar', label: 'Work that’s due shows in Google Calendar as', type: 'select', default: 'day', advanced: true, options: [{ value: 'day', label: 'An item on its due day, with the time in its title (like Kea’s calendar)' }, { value: 'block', label: 'A half-hour block ending at the due time' }], help: 'For the Kea calendar that Settings, Calendar link and sharing, Google Calendar keeps up to date. Classes, labs and exams with a start time are always at their time.' },
    { key: 'gcal.openLinks', label: 'Add “Open in Kea” to each item in Google Calendar', type: 'toggle', default: true, advanced: true, help: 'A link in the item’s details that opens it in Kea (its guide, the class site and studying). It goes through a page on your Kea account server, since Google Calendar keeps only web links.' },
    { key: 'gcal.readings', label: 'Put each week’s readings in Google Calendar', type: 'toggle', default: false, advanced: true, help: 'A class’s readings for the week, as an all-week banner. Off, as on Kea’s own calendar, where they show on the class’s week instead of on days.' },
    { key: 'scholar.notifyMessages', group: 'Notifications', label: 'Notify me of new messages', type: 'toggle', default: true, help: 'With who sent it and the whole message. Click it to answer in Kea with the reply box open.' },
    { key: 'scholar.notifyAnnouncements', label: 'Notify me of announcements', type: 'toggle', default: true },
    { key: 'scholar.notifyGrades', label: 'Notify me of new grades and feedback', type: 'toggle', default: true, help: 'A grade under 95% and any grade with your instructor’s comment pop up. A grade of 95% or more with no comment arrives quietly in Notifications.' },
    { key: 'scholar.quietGradeAt', label: 'Grades this high (or higher) with no comment arrive quietly', type: 'number', default: 95, min: 50, max: 101, step: 1, unit: '%', advanced: true, when: (v) => v['scholar.notifyGrades'] !== false, help: '101 makes every grade pop up.' },
    { key: 'scholar.notifyMissing', label: 'Notify me of missing and late work', type: 'toggle', default: true, help: 'Once for each piece of work that passes its due time without being checked off.' },
    { key: 'scholar.gapAttempts', label: 'Times Kea looks for missing instructions or a rubric before telling you', type: 'number', default: 1, min: 1, max: 3, step: 1, advanced: true, help: 'For upcoming work Kea has no instructions or rubric for. Each look uses some of your AI limits; the same gap is never looked for again after this.' },
    { key: 'library.url', label: 'School library', type: 'text', default: '', help: 'Your school library’s web address (for example library.myschool.edu). The assignment bar’s Library button opens it in its own Kea window, where you sign in with your school account and find sources.' },
    { key: 'scholar.notifyQuietClasses', label: 'Classes to keep quiet', type: 'text', default: '', advanced: true, help: 'Class codes, separated by commas (BIO101, ENG102). Their news still goes to Notifications.' },
    { key: 'scholar.notifyQuietFrom', label: 'Quiet hours from', type: 'text', default: '', advanced: true, help: 'Like 22:00. Notifications in the quiet hours come without a sound.' },
    { key: 'scholar.notifyQuietTo', label: 'Quiet hours until', type: 'text', default: '', advanced: true, help: 'Like 07:00.' },
    { key: 'scholar.background', label: 'Keep checking when Kea’s window is closed', type: 'toggle', default: true, help: 'Closing the window leaves Kea in the notification area (by the clock), so the class checks and paused scans still run. Quit from its icon there.' },
    { key: 'scholar.guides', group: 'Assignments', label: 'Write a step-by-step guide for every assignment', type: 'toggle', default: true, help: 'Once a day, Kea reads everything it has on each assignment that’s coming up or missing (its instructions and rubric, lab handouts, the syllabus, discussions, announcements and messages) and writes each step in order (with any supplies to get), what to hand in and how it’s graded. Written once, and again only when the teacher changes the assignment.' },
    {
      key: 'scholar.lookupModel',
      group: 'Assignments',
      label: 'Model for class lookups (your own Claude only)',
      type: 'select',
      default: 'sonnet',
      advanced: true,
      options: [
        { value: 'sonnet', label: 'Sonnet (quick, lighter on your plan)' },
        { value: 'opus', label: 'Opus (most thorough)' }
      ],
      help: 'When you ask the chat about class work Kea doesn’t have yet (a lab’s procedure on an outside platform), Kea reads your class site for it, read-only. What it finds is kept for next time.'
    },
    {
      key: 'scholar.guidesModel',
      label: 'Model for guides (your own Claude only)',
      type: 'select',
      default: 'opus',
      options: [
        { value: 'opus', label: 'Opus (most thorough)' },
        { value: 'sonnet', label: 'Sonnet (lighter on your plan)' }
      ],
      advanced: true,
      help: 'Opus is better at not missing a requirement buried in a long lab manual or rubric.'
    },
    {
      key: 'scholar.directGuidesModel',
      label: 'Model for guides (on your Claude API key)',
      type: 'select',
      default: 'claude-opus-5-5',
      options: [
        { value: 'claude-opus-5-5', label: 'Opus (most thorough)' },
        { value: 'claude-sonnet-5-5', label: 'Sonnet (about a third of the cost)' }
      ],
      advanced: true,
      help: 'In a side-by-side check on real assignments, Sonnet’s guides were thinner and missed requirements more often, so Opus is the default.'
    },
    { key: 'scholar.questionBanks', label: 'Keep a question bank for every chapter', type: 'toggle', default: true, help: 'Each chapter gets saved practice questions, and more are written when you run low. Written once, then free to take on every device.' },
    {
      key: 'scholar.bankSize',
      label: 'Questions per chapter',
      type: 'select',
      default: '25',
      options: ['25', '50', '75', '100'].map((n) => ({ value: n, label: n })),
      advanced: true,
      help: 'How many each chapter starts with. When only 5 are left that you haven’t seen or last got wrong, Kea writes 20 more.'
    },
    { key: 'scholar.instructorHints', label: 'Write practice when the instructor points something out', type: 'toggle', default: true, help: 'When a message or announcement says the test will have problems like something ("practice these, the practical will have more like them"), Kea always keeps it word for word for every practice set it writes for that class. With this on, it also writes 25 questions in that style for the next test right away (at most one set per class every three days).' },
    { key: 'scholar.pictureQuestions', label: 'Keep picture questions in every chapter', type: 'toggle', default: true, help: 'Every set already mixes in picture questions (at least 15%: diagrams, graphs, maps, structures, specimens). With this on, Kea also tops up each chapter’s saved questions in the background until at least 15% show a picture (25% for classes with lab practicals or identification). Pictures come from Wikimedia Commons and are saved with the questions, so they work offline.' },
    { key: 'scholar.guideSets', label: 'Make practice when a study guide is posted', type: 'toggle', default: true, help: 'When your teacher posts a study guide, review sheet, answer key or study focus for a test in the next three weeks (a midterm or final too), Kea makes a practice set for that test from it. At most one new set per test every two days.' },
    { key: 'scholar.library', label: 'Collect every class file', type: 'toggle', default: true, advanced: true, help: 'After each check, Kea saves every file your class site shows (slides, readings, review sheets, attachments) and turns it into text, and saves the review of quizzes you have already handed in. It is done by Kea itself and uses none of your AI limits. Kea never starts a quiz.' },
    { key: 'scholar.libraryPerCheck', label: 'Files collected per check', type: 'number', default: 40, min: 5, max: 200, step: 5, unit: 'files', advanced: true, when: (v) => v['scholar.library'] !== false, help: 'Only new or changed files are downloaded. A class with more new files than this finishes over the next checks.' },
    { key: 'scholar.conceptMaps', label: 'Build concept maps', type: 'toggle', default: true, advanced: true, help: 'For each chapter, Kea lists what your teacher’s study guides, objectives, vocabulary lists and past tests say you must know, then its AI turns that and the chapter’s files into the concepts studying is built on. A map is written again only when the chapter’s files change. Needs internet.' },
    { key: 'scholar.conceptMapsPerDay', label: 'Concept maps written per day', type: 'number', default: 3, min: 0, max: 20, step: 1, unit: 'chapters', advanced: true, when: (v) => v['scholar.conceptMaps'] !== false, help: 'How many chapters’ maps Kea writes in the background after the daily check, across all your classes. The rest wait for another day. A chapter you open to study is always written at once. 0: only when you open a chapter.' },
    { key: 'scholar.questionsAhead', label: 'Write practice questions ahead', type: 'toggle', default: true, advanced: true, help: 'After the daily check, Kea writes the practice questions for the chapters you are being taught now and for every chapter on a test in the next 21 days, so studying starts without a wait. In a class you made, the part you are on and the next one are kept ready. This uses some AI on questions you may never open. Off: questions are written when you open a chapter to study.' },
    { key: 'scholar.questionsAheadWeeks', label: 'Weeks of chapters written ahead', type: 'number', default: 1, min: 0, max: 4, step: 1, unit: 'weeks ahead', advanced: true, when: (v) => v['scholar.questionsAhead'] !== false, help: 'How far past this week Kea writes questions. 1: this week’s chapters and next week’s. 0: this week’s only. Chapters on a test in the next 21 days are always included.' },
    { key: 'scholar.questionsAheadPerDay', label: 'Ideas whose questions are written ahead per day', type: 'number', default: 40, min: 0, max: 200, step: 5, unit: 'ideas', advanced: true, when: (v) => v['scholar.questionsAhead'] !== false, help: 'The most must-know ideas Kea writes questions for in one day’s background run, across all your classes, the nearest dates first. The rest wait for another day. An idea whose saved questions are still right is never written again.' },
    { key: 'scholar.variantsAhead', label: 'Write new versions of questions ahead', type: 'toggle', default: true, advanced: true, help: 'Kea never asks the same question twice while it has another. Once you have answered a question, Kea writes a new version of it for practice and one for tests in the background (the other side of it, another case, or new numbers), so the next round and the next practice test ask something different. This uses some AI as you study. Off: only the versions Kea can make by itself (a calculation with new numbers, a matching question the other way round).' },
    { key: 'scholar.variantsPerLine', label: 'Versions kept of one question', type: 'number', default: 8, min: 2, max: 8, step: 1, unit: 'versions', advanced: true, help: 'The most versions Kea keeps of one question, the first one included. When you have seen them all, the one you answered longest ago comes back, with its choices in a new order.' },
    // (Does nothing since 2026-12-14, when depth reviews were retired: kept so a saved value still loads, never shown.)
    { key: 'scholar.weekStart', group: 'Calendar', label: 'Weeks start on', type: 'select', default: '0', options: [['0', 'Sunday'], ['1', 'Monday'], ['2', 'Tuesday'], ['3', 'Wednesday'], ['4', 'Thursday'], ['5', 'Friday'], ['6', 'Saturday']].map(([value, label]) => ({ value, label })), help: 'The first day of each week in the calendar. Kea on your phone has its own setting (Settings → Calendar).' },
    { key: 'scholar.parallelRuns', group: 'Practice questions', label: 'Question sets written at once', type: 'number', default: 3, min: 1, max: 20, step: 1, help: 'When you write questions for several chapters, this many are written at the same time (each chapter is its own run). More is faster and uses your AI limits sooner; the same total either way. Class checks still run one at a time.' },
    { key: 'scholar.maxTurns', label: 'Most steps in one AI run', type: 'number', default: 400, min: 10, max: 2000, step: 10, unit: 'steps', advanced: true, help: 'A run that takes more steps than this stops (each page read, file saved or command is a step), so a run that goes in circles can’t use up your AI limits. A big class’s first scan takes a few hundred.' },
    { key: 'scholar.ownAgent.maxTokens', label: 'Most tokens in one scan on another AI', type: 'number', default: 8000000, min: 100000, max: 50000000, step: 100000, unit: 'tokens', advanced: true, help: 'When another AI you connected runs School (Settings → AI & tools → Your own AI), a scan that reads more than this stops, so it can’t run up your bill with that provider.' },
    { key: 'scholar.ownAgent.contextChars', label: 'How much a scan on another AI keeps in view', type: 'number', default: 360000, min: 40000, max: 2000000, step: 20000, unit: 'characters', advanced: true, help: 'Older steps of a scan are shortened past this, so each step costs less. Raise it for an AI with a very large context; lower it for a small one.' },
    { key: 'hub.relayMinutes', group: 'Scans through your Kea account', label: 'Let a Kea account scan read my class site for at most', type: 'number', default: 60, min: 10, max: 480, step: 5, unit: 'minutes', advanced: true, help: 'While a scan you asked for runs through your Kea account, it reads your class site through this Kea (read-only), and Kea shows a notification. After this long, Kea stops answering it, and the scan ends.' },
    { key: 'hub.workerMinutes', label: 'Kea owner: longest a job for a Kea account may take', type: 'number', default: 45, min: 10, max: 240, step: 5, unit: 'minutes', advanced: true, help: 'Only on the Kea owner’s computer. A job still running then is stopped, with Claude and everything it started, and reported as over time.' },
    { key: 'hub.teachWorker', label: 'Kea owner: write Teach lessons for others', type: 'toggle', default: true, advanced: true, help: 'Only on the Kea owner’s computer. While Kea runs, it writes the lessons asked for through the Kea accounts you marked, on your Claude plan (Sonnet, within each account’s daily limits).' },
    { key: 'hub.workerMaxTurns', label: 'Kea owner: most steps in one job for a Kea account', type: 'number', default: 200, min: 10, max: 2000, step: 10, unit: 'steps', advanced: true, help: 'Only on the Kea owner’s computer. Each Claude run in a job stops after this many steps.' },
    { key: 'study.mix.mc', group: 'Mix of question kinds', label: 'Multiple choice', type: 'range', default: 5, min: 0, max: 10, advanced: true, help: 'How often each kind of question comes up in a practice exam, compared with the others (0 leaves it out). Kea uses what each chapter has: when there aren’t enough of one kind, the others fill in.' },
    { key: 'study.mix.blank', label: 'Fill in the blank', type: 'range', default: 3, min: 0, max: 10, advanced: true },
    { key: 'study.mix.match', label: 'Matching', type: 'range', default: 2, min: 0, max: 10, advanced: true },
    { key: 'study.mix.multi', label: 'Select all that apply', type: 'range', default: 2, min: 0, max: 10, advanced: true },
    { key: 'study.mix.num', label: 'Calculations', type: 'range', default: 3, min: 0, max: 10, advanced: true, help: 'Only in chapters that have calculations.' },
    { key: 'study.mix.tf', label: 'True or false', type: 'range', default: 1, min: 0, max: 10, advanced: true },
    { key: 'study.mix.short', label: 'Written answers', type: 'range', default: 1, min: 0, max: 10, advanced: true, help: 'You mark these yourself against the model answer.' },
    { key: 'study.keyCheck', group: 'Checking new questions', label: 'Check every answer key independently', type: 'toggle', default: true, advanced: true, help: 'After a set is written, a second, separate pass solves each question without seeing the answers. Where it disagrees, the answer is rechecked and fixed, or marked doubtful. Adds a little to each set’s cost.' },
    { key: 'study.sound', group: 'Studying', label: 'Soft sounds for right and wrong answers', type: 'toggle', default: false, help: 'A gentle rising tone when you’re right, a single low one when you’re not.' },
    { key: 'study.teachOnWrong', label: 'Start a lesson when I get a question wrong', type: 'toggle', default: true, help: 'The question folds into a strip at the top and the lesson takes its place: where it went wrong, the idea behind it, then one question to try. Questions you get right never start a lesson; Teach me is still there if you want one.' },
    { key: 'study.markWithClaude', label: 'Kea marks typed answers', type: 'toggle', default: true, help: 'Kea reads what you wrote and decides if it’s right, judging the meaning, not the exact words. You mark it yourself only when you’re offline or the AI can’t be reached.' },
    {
      key: 'study.mark.model',
      label: 'Model that marks typed answers (your own Claude only)',
      type: 'select',
      default: 'claude-sonnet-5-5',
      advanced: true,
      options: [
        { value: 'claude-haiku-5-5', label: 'Haiku 5.5 (fastest)' },
        { value: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
        { value: 'claude-opus-5-5', label: 'Opus 5.5 (most careful)' }
      ],
      help: 'Marking is a quick check, so it uses little thinking whichever you pick.'
    },
    { key: 'study.teachOnDontKnow', label: 'Start a lesson when I press I don’t know', type: 'toggle', default: true, help: 'The lesson takes the question’s place and explains the idea behind it straight away. The question still counts as missed and comes back later.' },
    { key: 'study.dontKnowFirst', label: 'I don’t know: learn first, then show the answer', type: 'toggle', default: true, advanced: true, help: 'The lesson teaches the idea without giving the answer away; Show the answer is one click. Off: the answer and its worked solution show at once.' },
    { key: 'study.lesson.tutor', label: 'Teach me this: the lesson beside the question', type: 'toggle', default: true, advanced: true, help: 'Kea teaches each idea of a chapter as a chat beside the question, live: a short message at a time, written as you get to it, with one multiple-choice question between messages and a box for your own questions. The questions never count. It picks up where you left off. Off: the older lesson written for the one question.' },
    { key: 'study.lesson.model', label: 'Teaching model', type: 'select', default: 'claude-opus-5-5', advanced: true, options: [{ value: 'claude-opus-5-5', label: 'Opus 5.5 (most careful)' }, { value: 'claude-sonnet-5-5', label: 'Sonnet 5.5 (faster)' }], when: (v) => v['study.lesson.tutor'] !== false, help: 'The model that writes Kea’s messages in a lesson, as you read. Opus 5.5 is the more careful; Sonnet 5.5 writes sooner.' },
    { key: 'study.lesson.askModel', label: 'Model for “Ask about this”', type: 'select', default: 'claude-sonnet-5-5', advanced: true, options: [{ value: 'claude-sonnet-5-5', label: 'Sonnet 5.5 (faster)' }, { value: 'claude-opus-5-5', label: 'Opus 5.5 (most careful)' }], when: (v) => v['study.lesson.tutor'] !== false, help: 'The model that answers a question you type in the box under a lesson. Sonnet 5.5 starts answering sooner.' },
    { key: 'study.teachWidth', label: 'Lesson panel width', type: 'number', default: 0, min: 0, max: 760, step: 10, unit: 'px', advanced: true, when: (v) => v['study.lesson.tutor'] !== false, help: '340 to 760. 0 fits the window. You can also drag the panel’s left edge; double-click it to fit the window again.' },
    { key: 'study.legacyBanks', label: 'Study the old question banks', type: 'toggle', default: false, advanced: true, help: 'Kea writes practice questions for the must-know ideas of each chapter when you study them. The question banks it wrote before are kept but not shown. Turn this on to study from those banks instead (classes from a class site only).' },
    { key: 'study.stream.missGap', label: 'A missed question comes back after', type: 'number', default: 4, min: 2, max: 20, step: 1, unit: 'questions', advanced: true, help: 'Give or take one. Answering it then doesn’t count as learned: right just after the explanation isn’t the same as knowing it.' },
    { key: 'study.stream.reviewShare', label: 'Share of questions from chapters already learned', type: 'range', default: 0.25, min: 0, max: 0.6, step: 0.05, advanced: true, help: 'When every chapter of a class is ticked, Kea goes through them in order. Chapters you’ve learned keep coming up this often (0.25 is about 1 in 4).' },
    { key: 'study.stream.learnedAt', label: 'A chapter counts as learned at', type: 'number', default: 80, min: 50, max: 100, step: 5, unit: '%', advanced: true, help: 'Of its questions right the last time you answered them. Then the next chapter joins.' },
    { key: 'study.practiceTest.count', group: 'Practice tests', label: 'Questions in a practice test', type: 'number', default: 20, min: 5, max: 200, step: 5, unit: 'questions', advanced: true, help: 'Drawn from the test’s chapters, spread over its topics. You see how you did when you finish.' },
    { key: 'study.practiceTest.timer', label: 'Time practice tests', type: 'toggle', default: false, advanced: true, help: 'A countdown while you take one. When it runs out, the test finishes.' },
    { key: 'study.practiceTest.minutes', label: 'Time allowed', type: 'number', default: 0, min: 0, max: 300, step: 5, unit: 'minutes', advanced: true, help: '0: one and a half minutes a question.' },
    { key: 'study.notebook.side', group: 'Notebook', label: 'Notebook opens on the', type: 'select', default: 'left', options: [{ value: 'left', label: 'Left of the questions' }, { value: 'right', label: 'Right of the questions' }], advanced: true, help: 'The Notebook button while you study opens a notebook beside the questions. Each notebook is a .md file you name.' },
    { key: 'study.notebook.folder', label: 'Notebook folder', type: 'folder', default: '', advanced: true, help: 'Where notebooks are saved. Empty: the Notebooks folder in your study folder.' },
    { key: 'scholar.mailSignature', group: 'Messages', label: 'Message signature', type: 'text', default: '', help: 'Added under every new message you write in Messages (edit it there, under Signature).', advanced: true },
    { key: 'scholar.mailSignatureReplies', label: 'Add the signature to replies too', type: 'toggle', default: true, advanced: true },
    {
      key: 'scholar.pcSync',
      group: 'Your devices',
      label: 'Keep your other computers in step',
      type: 'toggle',
      default: true,
      advanced: true,
      help: 'Kea on another computer that syncs to the same place shows the same classes, checkmarks, notifications and study sets. Only the primary device (Scans → Devices) ever checks the class site or uses AI for it.'
    },
    { key: 'scholar.deviceName', label: 'This device’s name', type: 'text', default: '', advanced: true, help: 'Shown to your other devices. Empty: the computer’s own name.' },
    {
      key: 'scholar.pcTakeover',
      label: 'If the primary hasn’t been on for a while, this device takes over scanning after',
      type: 'select',
      default: '0',
      options: [['0', 'Never (I choose the primary in Scans → Devices)'], ['24', 'A day'], ['48', '2 days'], ['72', '3 days'], ['168', 'A week']].map(([value, label]) => ({ value, label })),
      advanced: true
    }
  ]
};
