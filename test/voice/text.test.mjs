// Voice typing's rules about words (src/core/voice/text.ts; Stage 19): what the speech model heard is tidied, and the
// spoken commands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bundleWith, src } from '../stubBundle.mjs';

const T = await bundleWith("export * from './text';", {}, src('src/core/voice'));

test('what was heard is tidied, and a short noise is nothing', () => {
  assert.equal(T.clean('  Um, open the   budget [music] spreadsheet. ', 3), 'open the budget spreadsheet.');
  assert.equal(T.clean('Um, open it', 3, false), 'Um, open it', 'fillers stay when the person wants them');
  // (What Whisper writes for a cough, a click or silence.)
  for (const noise of ['Thank you.', 'Thanks for watching!', 'you', 'Bye.', '...', '(coughs)', '[BLANK_AUDIO]', ' ']) assert.equal(T.clean(noise, 1.2), '', noise);
  // (The same words said at length are the person's.)
  assert.equal(T.clean('Thank you.', 3), 'Thank you.');
  // (One real word is a real answer: "yes" to a job's question.)
  assert.equal(T.clean('Yes.', 0.8), 'Yes.');
  assert.equal(T.clean('Stop.', 0.8), 'Stop.');
  assert.equal(T.clean('?!', 5), '');
});

test('while Kea types: "new line", "new paragraph" and "stop listening" are commands', () => {
  assert.deepEqual(T.typingParts('Dear Sam, new line thanks for the notes. New paragraph. See you Monday stop listening'), ['Dear Sam,', { cmd: 'line' }, 'thanks for the notes.', { cmd: 'para' }, 'See you Monday', { cmd: 'stop' }]);
  assert.deepEqual(T.typingParts('a new line of code', false), ['a new line of code'], 'switched off: typed as said');
});
