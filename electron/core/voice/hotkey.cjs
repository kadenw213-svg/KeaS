// The call's key, read from the keyboard events of every Kea window (docs/contracts/stage19.md): Ctrl+Alt+V starts
// a call with Claude, or hangs it up. No Electron in here: the events are Electron's `before-input-event` inputs
// ({ type, code, isAutoRepeat, control, shift, alt, meta }).
'use strict';

/** What a key event is to the call: 'toggle' (Ctrl+Alt+V going down), 'repeat' (the same key held), or ''. */
function callKey(i) {
  if (!i || i.type !== 'keyDown' || !i.control || !i.alt || i.shift || i.meta || i.code !== 'KeyV') return '';
  return i.isAutoRepeat ? 'repeat' : 'toggle';
}

module.exports = { callKey };
