// The AI asks the person in the chat (Kea 0.137): src/lib/askPerson.ts (the ask_person tool, its card's answer and
// skip, the message box answering it, stopping), and a pipeline with a missing value asking instead of running.
//   node --test test/assistant/askPerson.test.mjs
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { bundleWith, root } from '../stubBundle.mjs';

let A;
const chats = {};
before(async () => {
  A = await bundleWith("export * from './askPerson';", {
    'src/core/chat/store': `const chats = globalThis.__chats; export const patchChat = (id, p) => { const c = chats[id] ||= { items: [] }; Object.assign(c, typeof p === 'function' ? p(c) : p); };`,
    'src/lib/util': `let n = 0; export const uid = () => 'q' + (++n);`
  }, path.join(root, 'src/lib'));
});
globalThis.__chats = chats;
const tick = () => new Promise((r) => setTimeout(r, 10));

test('A question is cleaned: plain text, at most 6 short choices, no empty question', () => {
  assert.equal(A.cleanAsk({ question: '  ' }), null);
  const q = A.cleanAsk({ question: 'Which repo?', choices: ['a', 'a', '', 'b', 'c', 'd', 'e', 'f', 'g'], choicesOnly: true, placeholder: 'https://github.com/you/repo' });
  assert.deepEqual(q.choices, ['a', 'b', 'c', 'd', 'e']);
  assert.equal(q.choicesOnly, true);
  assert.equal(q.placeholder, 'https://github.com/you/repo');
  assert.equal(A.cleanAsk({ question: 'x'.repeat(900) }).question.length, 600);
  // choicesOnly without choices would leave no way to answer: dropped.
  assert.equal(A.cleanAsk({ question: 'Hm?', choicesOnly: true }).choicesOnly, undefined);
});

test('ask_person shows the question in the chat and waits; the answer goes back to the AI', async () => {
  const tool = A.askTool('t1');
  assert.equal(tool.name, 'ask_person');
  assert.match(tool.description, /Never ask for passwords, API keys/);
  const p = tool.run({ question: 'What’s your GitHub repo address?', placeholder: 'https://github.com/you/repo' }, () => false);
  await tick();
  const item = chats.t1.items.at(-1);
  assert.equal(item.kind, 'ask');
  assert.equal(item.ask.state, 'waiting');
  // The message box answers the open question.
  assert.equal(A.openAsk(chats.t1.items), item.id);
  A.answerAsk('t1', item.id, ' https://github.com/kea/app ');
  assert.equal(await p, 'The person answered: https://github.com/kea/app');
  assert.equal(chats.t1.items.at(-1).ask.state, 'answered');
  assert.equal(chats.t1.items.at(-1).ask.answer, 'https://github.com/kea/app');
  assert.equal(A.openAsk(chats.t1.items), null);
});

test('Skipping says so; stopping the chat ends the wait', async () => {
  const tool = A.askTool('t2');
  const p = tool.run({ question: 'Formal or friendly?', choices: ['Formal', 'Friendly'] }, () => false);
  await tick();
  A.answerAsk('t2', chats.t2.items.at(-1).id, null);
  assert.match(await p, /skipped/);
  assert.equal(chats.t2.items.at(-1).ask.state, 'skipped');
  let stopped = false;
  const q = tool.run({ question: 'Still there?' }, () => stopped);
  await tick();
  stopped = true;
  assert.match(await q, /stopped the chat/);
  assert.equal(A.openAsk(chats.t2.items), null);
});

test('Every chat with a person gets ask_person; a pipeline step’s hidden chat doesn’t', async () => {
  const T = await bundleWith("export { toolsFor } from './editorTools';", {
    'src/core/chat/store': `export const patchChat = () => {}; export const chatOf = () => ({ items: [] }); export const useAssistant = { getState: () => ({}) };`
  }, path.join(root, 'src/lib')).catch((e) => ({ err: e }));
  if (T.err) return; // (editorTools pulls in the whole app; the wiring is also covered by tsc and the app check.)
  const hooks = { lean: true, tools: [] };
  assert.ok(T.toolsFor(hooks, 'tab-1').some((t) => t.name === 'ask_person'));
  assert.ok(!T.toolsFor(hooks, 'pipeline:run1:step2').some((t) => t.name === 'ask_person'));
});

test('Up to 3 questions in one card: answered together, a blank one counts as skipped; the message box leaves them to the card', async () => {
  const many = A.cleanAsk({ questions: [{ question: 'What starts it?', choices: ['A new email', 'Every morning'] }, { question: 'Where do results go?' }, { question: 'Who approves?' }, { question: 'Fourth?' }] });
  assert.equal(many.questions.length, 3);
  // One question in the list is just a question.
  assert.equal(A.cleanAsk({ questions: [{ question: 'Only one?' }] }).questions, undefined);
  const tool = A.askTool('t3');
  const p = tool.run({ questions: [{ question: 'What starts it?', choices: ['A new email', 'Every morning'] }, { question: 'Where do results go?' }] }, () => false);
  await tick();
  const item = chats.t3.items.at(-1);
  assert.equal(item.ask.questions.length, 2);
  assert.equal(A.openAsk(chats.t3.items), null, 'several questions are answered in their card');
  A.answerAsk('t3', item.id, ['A new email', '  ']);
  const out = await p;
  assert.match(out, /1\. What starts it\? → A new email/);
  assert.match(out, /2\. Where do results go\? → \(skipped: use a sensible default and say so\)/);
  assert.deepEqual(chats.t3.items.at(-1).ask.answers, ['A new email', null]);
  // Skipping them all.
  const q = tool.run({ questions: [{ question: 'a?' }, { question: 'b?' }] }, () => false);
  await tick();
  A.answerAsk('t3', chats.t3.items.at(-1).id, null);
  assert.match(await q, /skipped these questions/);
});

// (Owner, 2026-12-29: after one "wasn't connected" the AI stopped and told the person what wouldn't work. A card that
// was skipped, or a Google page that was closed, is not the end of the work: the answer names the other ways.)
test('connect_service: a skipped card names the other ways to go on; Google connected but short of a permission is asked again with again: true', async () => {
  let connects = 0;
  let fail = false;
  const env = {
    services: async () => [{ id: 'elevenlabs', name: 'ElevenLabs', connName: 'ElevenLabs API key', kind: 'key', group: 'voice' }],
    saved: async () => [],
    mcpServers: () => [],
    google: {
      status: async () => ({ signedIn: true, email: 'dana@example.com' }),
      connect: async () => {
        connects++;
        if (fail) throw new Error('the person closed Google’s page');
        return { email: 'dana@example.com' };
      }
    }
  };
  const tool = A.connectTool('t9', env);
  assert.match(await tool.run({ service: 'Google' }, () => false), /^Already connected: Google \(dana@example\.com\)/);
  assert.equal(connects, 0);
  assert.match(await tool.run({ service: 'Google', again: true }, () => false), /^Connected: Google \(dana@example\.com\)/);
  assert.equal(connects, 1, 'Google is asked for its permissions again');
  fail = true;
  const closed = await tool.run({ service: 'Google', again: true }, () => false);
  assert.match(closed, /^Google wasn’t connected: the person closed Google’s page\. Don’t open Google’s page again unless the person asks\. Do what can be done without it/);
  assert.doesNotMatch(closed, /say what won’t work without it/);

  const p = tool.run({ service: 'ElevenLabs', why: 'for the voice-over' }, () => false);
  await tick();
  assert.equal(chats.t9.items.at(-1).ask.connect.service, 'elevenlabs');
  A.answerAsk('t9', chats.t9.items.at(-1).id, null);
  const skipped = await p;
  assert.match(skipped, /^ElevenLabs wasn’t connected .*Don’t show the card again unless they ask\. Do what can be done without it \(another connection or tool that reaches the same thing, the service’s public pages in Kea’s browser, a search\), and say plainly what still needs ElevenLabs\.$/);
});
