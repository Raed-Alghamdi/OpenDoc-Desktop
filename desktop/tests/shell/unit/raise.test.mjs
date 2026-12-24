import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createRaiser } from '../../../src/main/raise.mjs';

function world({ takesFocus, platform = 'linux', notifications } = {}) {
  const notes = [];
  class Note extends EventEmitter {
    static isSupported() { return true; }
    constructor(options) { super(); Object.assign(this, options); this.closed = false; notes.push(this); }
    show() {}
    close() { this.closed = true; }
  }
  const window = Object.assign(new EventEmitter(), {
    focused: false, asked: 0,
    isMinimized: () => false, isDestroyed: () => false, restore() {}, show() {},
    focus() { this.asked++; this.focused = takesFocus; },
  });
  const raise = createRaiser({ Notification: Note, config: { read: async () => ({ notifications }) }, focused: () => window.focused, platform, waitMs: 5 });
  return { raise, window, notes };
}

test('a window the desktop keeps behind is said to be ready, once, and a click asks again', async () => {
  const { raise, window, notes } = world({ takesFocus: false });
  raise(window);
  await sleep(30);
  assert.deepEqual(notes.map(note => note.title), ['OpenDoc Desktop is ready']);
  notes[0].emit('click');
  await sleep(30);
  assert.equal(window.asked, 2);
  assert.equal(notes.length, 1);
  window.emit('focus');
  assert.equal(notes[0].closed, true);
});

test('nothing is said when the window came forward, off Linux, or with notifications off', async () => {
  for (const options of [{ takesFocus: true }, { takesFocus: false, platform: 'darwin' }, { takesFocus: false, notifications: false }]) {
    const { raise, window, notes } = world(options);
    raise(window);
    await sleep(30);
    assert.deepEqual(notes, []);
  }
});
