import test from 'node:test';
import assert from 'node:assert/strict';
import { blankKey, presentKey } from '../src/app/presentSlides';
import { isShortcutsKey, keyNamesOf, shortcutGroups, visibleShortcuts, type ShortcutsKeyEvent } from '../src/app/shortcuts';

const key = (overrides: Partial<ShortcutsKeyEvent> = {}): ShortcutsKeyEvent => ({ key: '/', code: 'Slash', altKey: false, ctrlKey: true, metaKey: false, shiftKey: false, ...overrides });
const labels = (options: { mac?: boolean; app?: boolean; commands?: string[] }) => visibleShortcuts({ mac: false, app: false, commands: ['shortcuts'], ...options }).flatMap(group => group.shortcuts.map(item => item.label));

test('Ctrl+/ and Cmd+/ open the list, also on an Arabic layout and where the slash needs Shift', () => {
  assert.equal(isShortcutsKey(key()), true);
  assert.equal(isShortcutsKey(key({ ctrlKey: false, metaKey: true })), true);
  assert.equal(isShortcutsKey(key({ key: 'ظ' })), true);
  assert.equal(isShortcutsKey(key({ code: 'Digit7', shiftKey: true })), true);
  for (const other of [{ ctrlKey: false }, { altKey: true }, { repeat: true }, { isComposing: true }, { defaultPrevented: true }, { key: '.', code: 'Period' }, { key: '?', shiftKey: true }]) {
    assert.equal(isShortcutsKey(key(other)), false, JSON.stringify(other));
  }
});

test('a browser lists no key that needs the app, and a command only while the page offers it', () => {
  const browser = labels({ commands: ['shortcuts', 'show-documents', 'find', 'present', 'print'] });
  // The page listens for Find and Present itself where there is no menu to do it.
  for (const label of ['Show keyboard shortcuts', 'Save all changes', 'Find in the document', 'Present', 'Next slide']) assert.ok(browser.includes(label), label);
  for (const label of ['Close the workspace', 'Go to Documents', 'Print', 'Quit']) assert.ok(!browser.includes(label), label);
  const app = labels({ app: true, commands: ['shortcuts', 'show-documents'] });
  assert.ok(app.includes('Close the workspace') && app.includes('Go to Documents') && app.includes('Quit'));
  for (const label of ['Find in the document', 'Print', 'Present', 'Next slide', 'Search all documents', 'Export', 'Go to Trash']) assert.ok(!app.includes(label), label);
  const offered = labels({ app: true, commands: ['find', 'print', 'present', 'search', 'export'] });
  for (const label of ['Find in the document', 'Print', 'Present', 'Search all documents', 'Export']) assert.ok(offered.includes(label), label);
});

test('a read-only workspace lists no key that would change it', () => {
  const shown = visibleShortcuts({ mac: false, app: true, commands: ['shortcuts'], readOnly: true });
  assert.deepEqual(shown.map(group => group.title), ['Everywhere', 'Reader']);
  const names = shown.flatMap(group => group.shortcuts.map(item => item.label));
  for (const label of ['Add the typed tag, in Details', 'New document', 'Create, on Documents, Presentations or a project', 'Copy the prompt, in Create']) assert.ok(!names.includes(label), label);
  assert.ok(names.includes('Next component'));
});

test('the keys listed for presenting are the ones the slides answer to', () => {
  const listed = Object.fromEntries(shortcutGroups.find(group => group.title === 'Presenting')!.shortcuts.map(item => [item.label, item.keys]));
  const goes = (label: string) => new Set(listed[label].map(key => presentKey(key === 'Space' ? ' ' : key)));
  assert.deepEqual([goes('Next slide'), goes('Previous slide'), goes('First or last slide')], [new Set(['next']), new Set(['previous']), new Set(['first', 'last'])]);
  assert.equal(presentKey('Escape'), undefined, 'the browser or the system ends full screen');
  for (const key of listed['Black screen, and back']) assert.ok(blankKey({ key, code: '' }), key);
  // The same keys where an Arabic layout types other letters.
  assert.ok(blankKey({ key: 'لا', code: 'KeyB' }) && blankKey({ key: 'ز', code: 'Period' }));
  assert.ok(!blankKey({ key: 'n', code: 'KeyN' }));
});

test('keys are written as each platform writes them', () => {
  assert.deepEqual(keyNamesOf('CmdOrCtrl+Shift+W', false), ['Ctrl', 'Shift', 'W']);
  assert.deepEqual(keyNamesOf('CmdOrCtrl+Shift+W', true), ['⌘', '⇧', 'W']);
  assert.deepEqual(keyNamesOf('Alt+ArrowUp', true), ['⌥', '↑']);
  assert.deepEqual(keyNamesOf('CmdOrCtrl+Plus', false), ['Ctrl', '+']);
  assert.deepEqual(keyNamesOf('Escape', false), ['Esc']);
  assert.deepEqual([keyNamesOf('Backspace', false), keyNamesOf('Backspace', true)], [['Backspace'], ['Delete']]);
  assert.ok(!labels({}).includes('Hide the app'));
  assert.ok(labels({ app: true, mac: true }).includes('Hide the app'));
});
