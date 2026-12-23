// The main process's side of notifications: what is taken from the page, when nothing is shown, one a document, the click,
// and a system that cannot show them. Electron's Notification is a stand-in.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { test } from 'node:test';
import { createConfig } from '../../../src/main/config.mjs';
import { createNotifier, notificationsOn, readNotice } from '../../../src/main/notices.mjs';
import { scratch } from './integrations-support.mjs';

async function setup({ supported = true, throws = false } = {}) {
  const world = await scratch();
  const config = createConfig(join(world.root, 'config.json'));
  const state = { focused: false, shown: [], opened: [], logged: [], config };
  class Notification extends EventEmitter {
    static isSupported() { return supported; }
    constructor(options) { super(); Object.assign(this, options, { closed: false }); if (throws) throw new Error('no bus'); }
    show() { state.shown.push(this); }
    close() { this.closed = true; }
  }
  state.notify = createNotifier({ Notification, config, focused: () => state.focused, open: id => state.opened.push(id), log: line => state.logged.push(line) });
  return state;
}
const notice = { title: 'Report is ready', body: 'Click to open it.', documentId: 'report' };

test('only plain strings of a sensible length and a document ID are taken from the page', () => {
  assert.deepEqual(readNotice({ ...notice, icon: '/etc/passwd', actions: [] }), notice);
  assert.deepEqual(readNotice({ title: 'A', body: '' }), { title: 'A', body: '', documentId: undefined });
  for (const value of [null, {}, { title: ' ', body: '' }, { title: 'x'.repeat(201), body: '' }, { title: 'A', body: 'x'.repeat(301) }, { title: 'A' }, { title: 1, body: '' },
    { ...notice, documentId: '../x' }, { ...notice, documentId: 'a/b' }, { ...notice, documentId: 5 }]) assert.equal(readNotice(value), null, JSON.stringify(value));
});

test('it is shown only while no window has the focus and unless config.json turns it off', async () => {
  const state = await setup();
  assert.equal(await notificationsOn(state.config), true, 'on when the key is absent');
  state.focused = true;
  assert.equal(await state.notify(notice), false);
  state.focused = false;
  await state.config.update({ notifications: false });
  assert.equal(await state.notify(notice), false);
  await state.config.update({ notifications: true });
  assert.equal(await state.notify(notice), true);
  assert.deepEqual(state.shown.map(item => [item.title, item.body]), [['Report is ready', 'Click to open it.']]);
});

test('a newer one about a document replaces the older, and a click opens that document', async () => {
  const state = await setup();
  await state.notify(notice);
  await state.notify({ ...notice, documentId: 'deck' });
  await state.notify({ ...notice, title: '2 comments resolved in Report' });
  assert.deepEqual(state.shown.map(item => item.closed), [true, false, false]);
  state.shown[2].emit('click');
  state.shown[1].emit('click');
  assert.deepEqual(state.opened, ['report', 'deck']);
});

test('a click hands back the workspace it was about, and the same name in another workspace does not replace it', async () => {
  const state = await setup();
  const opened = [];
  const Notification = class extends EventEmitter { static isSupported() { return true; } show() { opened.push(this); } close() { this.closed = true; } };
  const clicks = [];
  const notify = createNotifier({ Notification, config: state.config, focused: () => false, open: (id, place) => clicks.push([id, place]) });
  await notify(notice, '/one');
  await notify(notice, '/two');
  assert.ok(!opened[0].closed);
  opened[0].emit('click');
  assert.deepEqual(clicks, [['report', '/one']]);
});

test('a system that cannot show them is logged once and nothing is thrown', async () => {
  for (const options of [{ supported: false }, { throws: true }]) {
    const state = await setup(options);
    assert.equal(await state.notify(notice), false);
    assert.equal(await state.notify(notice), false);
    assert.equal(state.logged.length, 1);
  }
  const state = await setup();
  await state.notify(notice);
  state.shown[0].emit('failed', {}, 'no daemon');
  state.shown[0].emit('failed', {}, 'no daemon');
  assert.deepEqual(state.logged, ['not shown: no daemon']);
});
