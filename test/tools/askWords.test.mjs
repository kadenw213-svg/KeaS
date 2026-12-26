// The gate's question as the chat words it (src/core/tools/askWords.ts), with what the gate hands it
// (electron/core/tools/gate.cjs). From the real-engine check of Stage 2: a tool of Kea's own asked "Kea wants to Post
// to the class board (…) on core", and a connector's "Kea wants to Gmail: send message (…) on Gmail".
//   node --test test/tools/askWords.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { askSentence } from '../../src/core/tools/askWords.ts';

const require = createRequire(import.meta.url);
const { createGate } = require('../../electron/core/tools/gate.cjs');

/** What the chat would show for the gate's next question. */
async function shown(run) {
  const asked = [];
  const gate = createGate({ ask: async (q) => (asked.push(q), false) });
  await run(gate);
  assert.equal(asked.length, 1);
  return askSentence(asked[0]);
}
const record = (more) => ({ id: 'post_to_class_board', title: 'Post to the class board', effect: 'public', source: 'core', needs: [], tags: [], ...more });

test('a tool of Kea’s own: the action in a sentence, and no place named', async () => {
  const s = await shown((g) => g.check({ record: record(), input: { text: 'Quiz moved to Monday' }, chat: 'c1' }));
  assert.equal(s, 'Kea wants to post to the class board (text: Quiz moved to Monday). Allow it?');
});

test('a connection’s tool names the connection; one that costs money says so', async () => {
  const s = await shown((g) => g.check({ record: record({ id: 'send', title: 'Send the email', source: 'connector:gmail' }), input: { to: 'dana@example.com' }, chat: 'c1' }));
  assert.equal(s, 'Kea wants to send the email (to: dana@example.com) on gmail. Allow it?');
  const paid = await shown((g) => g.check({ record: record({ id: 'buy', title: 'Buy credits', effect: 'spends-money', source: 'api:shop', needs: ['shop'] }), input: {}, chat: 'c1' }));
  assert.equal(paid, 'Kea wants to buy credits on shop. This costs money. Allow it?');
});

test('the person’s own connector: "use Gmail: send message", the connector named once', async () => {
  const s = await shown((g) => g.foreign({ tool: 'mcp__claude_ai_Gmail__send_message', input: { to: 'dana@example.com' }, chat: 'c1', cwd: '', off: [], rules: { allow: [], deny: [] } }));
  assert.equal(s, 'Kea wants to use Gmail: send message (to: dana@example.com). Allow it?');
});

test('a click in the Kea browser names the site, not its whole address; a file outside the folder names the file', async () => {
  assert.equal(askSentence({ effect: 'public', what: 'click “Place order”', where: 'https://shop.example.com/cart?id=1' }), 'Kea wants to click “Place order” on shop.example.com. Allow it?');
  // (Asked only in a run that has read text from outside: a web page here.)
  const s = await shown(async (g) => {
    await g.foreign({ tool: 'WebFetch', input: { url: 'https://example.com' }, chat: 'c1', cwd: 'C:\\Work\\project', off: [], rules: { allow: [], deny: [] } });
    return g.foreign({ tool: 'Write', input: { file_path: 'C:\\Users\\me\\notes.txt' }, chat: 'c1', cwd: 'C:\\Work\\project', off: [], rules: { allow: [], deny: [] } });
  });
  assert.equal(s, 'Kea wants to change a file outside this chat’s folder: C:\\Users\\me\\notes.txt. Allow it?');
});
