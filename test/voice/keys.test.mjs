// The call's key and the button in Kea's other windows (electron/core/voice/hotkey.cjs, chip.cjs; Stage 19):
// Ctrl+Alt+V, and what the button says and looks like. No Electron: the key events are stand-ins for Electron's
// before-input-event inputs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { callKey } = require('../../electron/core/voice/hotkey.cjs');
const chip = require('../../electron/core/voice/chip.cjs');
const themes = require('../../electron/themes.json');

const down = (code, mods = {}) => ({ type: 'keyDown', code, ...mods });

test('Ctrl+Alt+V calls or hangs up, once a press, and nothing else is the key', () => {
  assert.equal(callKey(down('KeyV', { control: true, alt: true })), 'toggle');
  assert.equal(callKey(down('KeyV', { control: true, alt: true, isAutoRepeat: true })), 'repeat', 'held down: taken from the page, but not a second press');
  assert.equal(callKey(down('KeyV', { control: true })), '', 'Ctrl+V is paste');
  assert.equal(callKey(down('KeyV', { control: true, alt: true, shift: true })), '');
  assert.equal(callKey(down('KeyV', { control: true, alt: true, meta: true })), '');
  assert.equal(callKey({ type: 'keyUp', code: 'KeyV', control: true, alt: true }), '');
  assert.equal(callKey(down('Space', { control: true })), '', 'no key is held to talk any more');
  assert.equal(callKey(undefined), '');
});

test('the button in Kea’s other windows: what it says and how it looks, by what the call is doing', () => {
  const off = { status: 'off', muted: false, prompt: null };
  assert.equal(chip.look(off), 'off');
  assert.match(chip.titleOf(off), /^Call Claude: .* Click to call\.$/);
  assert.equal(chip.look({ ...off, status: 'connecting' }), 'loading');
  assert.match(chip.titleOf({ ...off, status: 'connecting' }), /^Calling Claude…/);
  const on = { ...off, status: 'listening' };
  assert.equal(chip.look(on), 'on');
  assert.match(chip.titleOf(on), /say what you want done\. Click to hang up\.$/);
  assert.equal(chip.look({ ...on, muted: true }), 'muted');
  assert.match(chip.titleOf({ ...on, muted: true }), /your microphone is muted/);
  assert.equal(chip.look({ ...on, status: 'thinking' }), 'working');
  assert.equal(chip.look({ ...on, status: 'speaking' }), 'speaking');
  // (A question waiting for the person shows over everything else, and a click brings Kea forward to answer it.)
  const ask = { ...on, status: 'thinking', prompt: { id: 'p1', kind: 'permission', text: 'Do you want to proceed?', options: [] } };
  assert.equal(chip.look(ask), 'ask');
  assert.equal(chip.titleOf(ask), 'Claude is waiting for your answer. Click to open Kea.');
  assert.equal(chip.look(undefined), 'off');
});

test('the button’s page: both themes, no script, nothing from outside, and it sits near the bottom-left corner', () => {
  for (const id of ['paper', 'night']) {
    const html = chip.html(themes[id].c);
    assert.ok(!/undefined/.test(html), `${id}: every colour it uses is in the theme`);
    assert.ok(!/<script/i.test(html), 'the page runs no script of its own');
    assert.match(html, /default-src 'none'/);
    assert.ok(!/https?:\/\//.test(html), 'nothing is loaded from anywhere');
    assert.match(html, /<button id="v"[^>]*aria-label="Call Claude"/);
    assert.ok(html.includes(themes[id].c.accent));
  }
  assert.deepEqual(chip.boundsIn(1280, 900), { x: 8, y: 900 - 48 - 40, width: 48, height: 48 });
  assert.ok(900 - (chip.boundsIn(1280, 900).y + 48) >= 40, 'clear of Kea’s own line along the bottom of a browser window');
  assert.equal(chip.boundsIn(300, 20).y, 0, 'never above the window');
});
