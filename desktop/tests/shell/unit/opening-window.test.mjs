// The workspace window before its workspace is open (src/main/opening-window.mjs): when it comes, who may use it, and what closing it means.
import assert from 'node:assert/strict';
import test from 'node:test';
import { OpeningWindow, momentMs } from '../../../src/main/opening-window.mjs';

function setup(context) {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const made = [];
  let quits = 0;
  const create = () => {
    let close;
    let show;
    const window = { closed: new Promise(accept => { close = accept; }), onScreen: new Promise(accept => { show = accept; }), shown: () => window.onScreen };
    made.push(Object.assign(window, { close: () => close(), show: () => show() }));
    return window;
  };
  const opening = new OpeningWindow({ path: '/w/notes', create, onClosed: () => { quits += 1; } });
  return { opening, made, quits: () => quits, tick: ms => context.mock.timers.tick(ms) };
}
const settle = () => new Promise(accept => setImmediate(accept));

test('a workspace that is quicker than a moment makes its own window: none flashes up before it', context => {
  const { opening, made, tick } = setup(context);
  tick(momentMs - 1);
  assert.equal(opening.take(), null);
  tick(10_000);
  assert.equal(made.length, 0);
});

test('after a moment the window is there, once, and the workspace goes on in it', async context => {
  const { opening, made, quits, tick } = setup(context);
  tick(momentMs);
  assert.equal(made.length, 1);
  tick(10_000);
  assert.equal(made.length, 1);
  assert.equal(opening.take(), made[0]);
  assert.equal(opening.take(), null, 'nobody else gets it');
  made[0].close(); // the workspace window is closed later: that is not this file's business any more
  await settle();
  assert.equal(quits(), 0);
  assert.equal(opening.closed, false);
});

test('a workspace saved under a link is opened under its real path, and the window is for that one', context => {
  const { opening, made, tick } = setup(context);
  opening.opens('/real/notebook');
  assert.equal(opening.path, '/real/notebook');
  assert.equal(opening.info().name, 'notebook');
  tick(momentMs);
  assert.equal(made.length, 1);
});

test('a window that is there already stays with its own workspace, and only the name on its page changes', context => {
  const { opening, tick } = setup(context);
  tick(momentMs);
  opening.opens('/w/other');
  assert.equal(opening.path, '/w/notes');
  assert.equal(opening.info().name, 'other');
});

test('closing the window while the workspace is being opened ends the app, once', async context => {
  const { opening, made, quits, tick } = setup(context);
  tick(momentMs);
  made[0].close();
  await settle();
  assert.equal(quits(), 1);
  assert.equal(opening.closed, true);
  assert.equal(opening.take(), null, 'a closed window is not used again');
});

test('a question gets the window at once, is asked when that is on screen, and the page says that it waits', async context => {
  const { opening, made } = setup(context);
  let answer;
  let asked = 0;
  const question = () => { asked += 1; return new Promise(accept => { answer = accept; }); };
  const first = opening.ask(question);
  assert.equal(made.length, 1, 'before the moment is over');
  await settle();
  assert.equal(asked, 0);
  made[0].show();
  await settle();
  assert.equal(asked, 1);
  assert.equal(opening.info().text, 'Waiting for your answer.');
  answer('yes');
  assert.equal(await first, 'yes');
  assert.equal(opening.info().text, '');
  const second = opening.ask(question);
  await settle();
  answer('no');
  assert.equal(await second, 'no');
  assert.equal(made.length, 1);
});

test('when something else comes on screen, no window is made any more', context => {
  const { opening, made, tick } = setup(context);
  opening.hold();
  tick(10_000);
  assert.equal(made.length, 0);
});

test('"Choose another workspace" is remembered, also when it comes before the opening has begun', async context => {
  const { opening, tick } = setup(context);
  tick(momentMs);
  assert.equal(opening.gaveUp, false);
  opening.giveUp();
  assert.equal(opening.gaveUp, true);
  await opening.givenUp;
});

test('the page hears what takes long while it does, also when that fails', async context => {
  const { opening } = setup(context);
  assert.deepEqual(opening.info(), { name: 'notes', title: '', text: '' });
  assert.equal(await opening.during({ text: 'Setting up' }, async () => opening.info().text), 'Setting up');
  assert.deepEqual(opening.info(), { name: 'notes', title: '', text: '' });
  await assert.rejects(opening.during({ text: 'Setting up' }, async () => { throw new Error('no'); }), /no/);
  assert.deepEqual(opening.info(), { name: 'notes', title: '', text: '' });
  opening.doing = { title: 'Upgrading notes', text: 'Checking' };
  assert.deepEqual(opening.info(), { name: 'notes', title: 'Upgrading notes', text: 'Checking' });
  opening.hold();
});
