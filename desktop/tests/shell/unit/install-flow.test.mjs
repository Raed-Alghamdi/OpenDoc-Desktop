// Installing a package with the workspace closed (src/main/install-flow.mjs): the order, what happens when the user stays, cancels or
// quits, and what the waiting window says. A host that writes down what it is asked stands in for the shell.
import assert from 'node:assert/strict';
import { test as unlimited } from 'node:test';
import { InstallFlow } from '../../../src/main/install-flow.mjs';

/** What goes wrong here shows as an end that never comes. */
const test = (name, run) => unlimited(name, { timeout: 10_000 }, run);
const settle = () => new Promise(accept => setImmediate(accept));
const question = { text: 'Enter your password when your system asks for it.', cancel: true };
const installing = { text: 'This can take a minute.', cancel: false };

/** @param options.root the open workspace (null: only the picker) @param options.stays the user answers Stay @param options.host replaces parts */
function setup({ root = '/w/notes', stays = false, host = {} } = {}) {
  const steps = [];
  const flow = new InstallFlow({
    busy: () => null,
    root: () => root,
    leave: async left => {
      steps.push('leave');
      if (stays) return false;
      if (root) { await left(); steps.push('service stopped'); }
      return true;
    },
    wait: async () => { steps.push('waiting window'); },
    back: async path => { steps.push(`back ${path}`); return true; },
    quit: () => { steps.push('quit'); },
    ...host,
  });
  return { flow, steps };
}

/** An installer that runs until end(outcome). `takes(name)`: whether the system lets a signal reach it, as it does before the password. */
function installer(steps, takes = () => true) {
  let end;
  const signals = [];
  const install = onStart => new Promise(accept => {
    steps.push('installer');
    end = outcome => accept({ outcome });
    onStart(name => {
      if (!takes(name)) return false;
      if (name) { signals.push(name); end('cancelled'); }
      return true;
    });
  });
  return { install, signals, end: outcome => end(outcome) };
}

test('the workspace is closed and its service stopped before the installer starts, and nothing opens after an installation', async () => {
  const { flow, steps } = setup();
  const result = await flow.run(async () => { steps.push('installer'); return { outcome: 'installed' }; });
  assert.deepEqual(steps, ['leave', 'waiting window', 'service stopped', 'installer']);
  assert.deepEqual(result, { outcome: 'installed' });
  assert.equal(flow.active, true, 'no window may open until the app has restarted');
  assert.equal(flow.giveUp(), false, 'the waiting window closes with the app');
  assert.equal(flow.giveUp({ quit: true }), false, 'and nothing holds the quit up');
});

test('with only the picker open the waiting window comes too, and the picker is what comes back', async () => {
  const { flow, steps } = setup({ root: null });
  await flow.run(async () => { steps.push('installer'); return { outcome: 'cancelled' }; });
  assert.deepEqual(steps, ['leave', 'waiting window', 'installer', 'back null']);
});

test('Stay: nothing is installed and there is nothing to say', async () => {
  const { flow, steps } = setup({ stays: true });
  assert.deepEqual(await flow.run(async () => { steps.push('installer'); return { outcome: 'installed' }; }), { outcome: 'none' });
  assert.deepEqual(steps, ['leave']);
  assert.equal(flow.active, false);
});

test('from the click on nothing else may open, also while the user is asked or the page is waited for; after Stay it may again', async () => {
  let answer;
  const { flow } = setup({ host: { leave: () => new Promise(accept => { answer = accept; }) } });
  const running = flow.run(async () => ({ outcome: 'installed' }));
  assert.equal(flow.active, true);
  answer(false);
  await running;
  assert.equal(flow.active, false);
});

test('while the app is busy, or the workspace has to stay open, nothing is installed, and the reason is passed on', async () => {
  for (const [part, why] of [['busy', 'A backup is being restored.'], ['leave', 'A form is still open.']]) {
    const { flow, steps } = setup({ host: { [part]: () => why } });
    assert.deepEqual(await flow.run(async () => { steps.push('installer'); }), { outcome: 'busy', message: why });
    assert.deepEqual([steps, flow.active], [[], false], part);
  }
});

test('cancelled, blocked, failed or thrown: the workspace is back before the result is told', async () => {
  for (const outcome of ['cancelled', 'blocked', 'failed']) {
    const { flow, steps } = setup();
    assert.deepEqual(await flow.run(async () => ({ outcome, message: 'why' })), { outcome, message: 'why' });
    assert.equal(steps.at(-1), 'back /w/notes', outcome);
    assert.deepEqual([flow.active, flow.shown], [false, {}], outcome);
  }
  const { flow, steps } = setup();
  assert.deepEqual(await flow.run(async () => { throw new Error('no room'); }), { outcome: 'failed', message: 'no room' });
  assert.equal(steps.at(-1), 'back /w/notes');
});

test('nothing is said once the app is quitting', async () => {
  const { flow } = setup({ host: { back: async () => false } });
  assert.deepEqual(await flow.run(async () => ({ outcome: 'failed' })), { outcome: 'none' });
});

test('Cancel while the password is asked for ends the installer, and the window stays until the workspace is back', async () => {
  const { flow, steps } = setup();
  const { install, signals } = installer(steps);
  const running = flow.run(install);
  await settle();
  assert.deepEqual(flow.shown, question);
  assert.equal(flow.giveUp(), true, 'the window is not closed by it');
  assert.deepEqual(signals, ['SIGTERM']);
  assert.deepEqual(flow.shown, { lede: null, text: 'Cancelling…', cancel: false }, 'nor does it say that the app restarts');
  assert.deepEqual(await running, { outcome: 'cancelled' });
  assert.equal(steps.at(-1), 'back /w/notes');
});

test('Cancel after the password cancels nothing: the button is gone, and the installation goes on', async () => {
  const { flow, steps } = setup();
  let password = false;
  const { install, signals, end } = installer(steps, () => !password);
  const running = flow.run(install);
  await settle();
  assert.deepEqual(flow.shown, question);
  password = true;
  assert.deepEqual(flow.shown, installing);
  assert.equal(flow.giveUp(), true);
  assert.deepEqual([signals, flow.shown], [[], installing]);
  end('installed');
  assert.deepEqual(await running, { outcome: 'installed' });
});

test('an installer that is still at it after a minute may wait for another one, which the window says, each time anew', async context => {
  context.mock.timers.enable({ apis: ['Date'] });
  const { flow, steps } = setup();
  for (const round of ['first', 'second']) {
    let password = false;
    const { install, end } = installer(steps, () => !password);
    const running = flow.run(install);
    await settle();
    context.mock.timers.tick(90_000);
    assert.deepEqual(flow.shown, question, `${round}: the time before the password does not count`);
    password = true;
    assert.deepEqual(flow.shown, installing, round);
    context.mock.timers.tick(59_000);
    assert.deepEqual(flow.shown, installing, round);
    context.mock.timers.tick(1000);
    assert.deepEqual(flow.shown, { text: 'Still installing. It may be waiting for another installation.', cancel: false }, round);
    end('failed');
    await running;
  }
});

test('Cancel while the service still stops: the installer never starts', async () => {
  let stopped;
  const { flow, steps } = setup({ host: { leave: async left => { await left(); await new Promise(accept => { stopped = accept; }); return true; } } });
  const running = flow.run(async () => { steps.push('installer'); return { outcome: 'installed' }; });
  await settle();
  assert.equal(flow.giveUp(), true);
  stopped();
  assert.deepEqual(await running, { outcome: 'cancelled' });
  assert.deepEqual(steps, ['waiting window', 'back /w/notes']);
});

test('Cancel in the moment before pkexec runs ends it as soon as it does', async () => {
  const { flow, steps } = setup();
  const { install, signals } = installer(steps);
  const running = flow.run(async onStart => { flow.giveUp(); return install(onStart); });
  assert.deepEqual(await running, { outcome: 'cancelled' });
  assert.deepEqual(signals, ['SIGTERM']);
});

test('a quit while the password is asked for ends the installer, then the app: nothing opens again and nothing is said', async () => {
  const { flow, steps } = setup();
  const { install, signals } = installer(steps);
  const running = flow.run(install);
  await settle();
  assert.equal(flow.giveUp({ quit: true }), true);
  assert.deepEqual(await running, { outcome: 'none' });
  assert.deepEqual(signals, ['SIGTERM']);
  assert.deepEqual(steps, ['leave', 'waiting window', 'service stopped', 'installer', 'quit']);
  assert.equal(flow.giveUp({ quit: true }), false, 'that quit goes through');
});

test('a quit after the password waits for the installer: the app restarts when it is installed and ends when it is not', async () => {
  for (const [outcome, expected, last] of [['installed', 'installed', 'installer'], ['failed', 'none', 'quit']]) {
    const { flow, steps } = setup();
    const { install, end } = installer(steps, () => false);
    const running = flow.run(install);
    await settle();
    assert.equal(flow.giveUp({ quit: true }), true);
    assert.equal(flow.giveUp(), true, 'closing the window after that takes nothing back');
    assert.equal(steps.at(-1), 'installer', 'still waiting');
    end(outcome);
    assert.equal((await running).outcome, expected);
    assert.equal(steps.at(-1), last);
  }
});

test('an update cancelled once can be installed the next time', async () => {
  const { flow, steps } = setup();
  const first = installer(steps);
  const cancelled = flow.run(first.install);
  await settle();
  flow.giveUp();
  await cancelled;
  const second = installer(steps);
  const running = flow.run(second.install);
  await settle();
  assert.deepEqual(flow.shown, question);
  second.end('installed');
  assert.equal((await running).outcome, 'installed');
});
