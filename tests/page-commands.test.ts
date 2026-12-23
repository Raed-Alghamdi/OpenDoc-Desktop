import test from 'node:test';
import assert from 'node:assert/strict';
import { connectCommands, createPageCommands, dialogOpen } from '../src/app/pageCommands';
import type { DesktopBridge } from '../src/app/desktopBridge';

const settled = () => new Promise(accept => setTimeout(accept, 0));

/** The app's side: records what the page offers, and sends it commands. */
function fakeApp(withCommands = true) {
  const sent: string[][] = [];
  const listeners = new Set<(event: { command: string }) => void>();
  const bridge: DesktopBridge = {
    onChange: () => () => {},
    ...(withCommands ? {
      onCommand: (listener: (event: { command: string }) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      setCommands: async (names: string[]) => { sent.push(names); },
    } : {}),
  };
  return { bridge, sent, listeners, choose: (command: unknown) => { for (const listener of [...listeners]) listener({ command } as { command: string }); } };
}

test('a command runs while a view offers it, and not before or after', () => {
  const commands = createPageCommands();
  let ran = 0;
  assert.equal(commands.run('new-document'), false);
  const withdraw = commands.offer('new-document', () => { ran++; });
  assert.deepEqual(commands.available(), ['new-document']);
  assert.equal(commands.run('new-document'), true);
  withdraw();
  assert.equal(commands.run('new-document'), false);
  assert.deepEqual(commands.available(), []);
  assert.equal(ran, 1);
});

test('the newest offer answers, and the one before it answers again once that is withdrawn', () => {
  const commands = createPageCommands();
  const ran: string[] = [];
  const first = commands.offer('new-document', () => ran.push('view'));
  const second = commands.offer('new-document', () => ran.push('dialog'));
  commands.run('new-document');
  second(); second();
  commands.run('new-document');
  first();
  assert.deepEqual(ran, ['dialog', 'view']);
  assert.deepEqual(commands.available(), []);
});

test('listeners hear about names, not about a new answer behind the same name', () => {
  const commands = createPageCommands();
  let changes = 0;
  const stop = commands.subscribe(() => { changes++; });
  const first = commands.offer('new-document', () => {});
  const second = commands.offer('new-document', () => {});
  first(); second();
  assert.equal(changes, 2);
  stop();
  commands.offer('new-document', () => {});
  assert.equal(changes, 2);
});

test('nothing runs over an open dialog', () => {
  let open = true, ran = 0;
  const commands = createPageCommands(() => open);
  commands.offer('new-document', () => { ran++; });
  assert.equal(commands.run('new-document'), false);
  open = false;
  assert.equal(commands.run('new-document'), true);
  assert.equal(ran, 1);
  const root = (attributes: Record<string, string>) => ({ getAttribute: (name: string) => attributes[name] ?? null, hasAttribute: (name: string) => name in attributes });
  assert.equal(dialogOpen(root({ 'aria-hidden': 'true' })), true);
  assert.equal(dialogOpen(root({ inert: '' })), true);
  assert.equal(dialogOpen(root({})), false);
  assert.equal(dialogOpen(null), false);
});

test('the app hears once what a change of view leaves on offer, and its menu runs the command', async () => {
  const app = fakeApp();
  const commands = createPageCommands();
  let ran = 0;
  const library = commands.offer('new-document', () => { ran++; });
  const stop = connectCommands(app.bridge, commands);
  await settled();
  assert.deepEqual(app.sent, [['new-document']]);
  // One view goes and another comes, in the same render.
  library(); commands.offer('new-presentation', () => {}); commands.offer('new-document', () => { ran++; });
  await settled();
  assert.deepEqual(app.sent, [['new-document'], ['new-document', 'new-presentation']]);
  app.choose('new-document'); app.choose('reload'); app.choose(undefined);
  assert.equal(ran, 1);
  stop();
  assert.equal(app.listeners.size, 0);
  commands.offer('new-document', () => {});
  await settled();
  assert.equal(app.sent.length, 2);
});

test('an older app without a menu for the page is left alone', () => {
  const app = fakeApp(false);
  const stop = connectCommands(app.bridge, createPageCommands());
  stop();
  assert.deepEqual(app.sent, []);
});
