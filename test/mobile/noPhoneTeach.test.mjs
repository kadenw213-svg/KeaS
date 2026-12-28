// The phone never teaches (owner, 2026-12-28): lessons need the person's own AI (Claude Code or Codex), which runs only
// on the computer. A miss or "I don't know" on the phone shows the answer and its explanation, nothing more.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

test('the phone has no tutor: no lesson code, no Teach me this, no lesson sheet', () => {
  assert.ok(!existsSync(new URL('../../mobile/src/teachPhone.ts', import.meta.url)), 'teachPhone.ts is gone');
  const study = read('mobile/src/ui/Study.tsx');
  for (const gone of ['teachPhone', 'LessonSheet', 'Teach me this', 'hubRequest', 'LessonDoc', 'LessonEnvContext']) assert.ok(!study.includes(gone), `Study.tsx still has ${gone}`);
  assert.ok(!/\.lsheet/.test(read('mobile/src/app.css')), 'no lesson sheet styles left');
  assert.ok(!/saveLesson|lessonsOf/.test(read('mobile/src/data/study.ts')), 'the phone writes no lessons');
});

test('a miss on the phone still shows the answer and its explanation', () => {
  const study = read('mobile/src/ui/Study.tsx');
  assert.match(study, /<div className="kicker">Answer<\/div>/);
  assert.match(study, /\{q\.explain && \(/);
});
