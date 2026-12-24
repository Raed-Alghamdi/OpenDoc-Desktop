import test from 'node:test';
import assert from 'node:assert/strict';
import { isShortcutsKey, keyNamesOf, visibleShortcuts, type ShortcutsKeyEvent } from '../src/app/shortcuts';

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
  const browser = labels({ commands: ['shortcuts', 'show-documents', 'find'] });
  assert.ok(browser.includes('Show keyboard shortcuts') && browser.includes('Save all changes'));
  for (const label of ['Close the workspace', 'Go to Documents', 'Find in the document', 'Quit']) assert.ok(!browser.includes(label), label);
  const app = labels({ app: true, commands: ['shortcuts', 'show-documents'] });
  assert.ok(app.includes('Close the workspace') && app.includes('Go to Documents') && app.includes('Quit'));
  for (const label of ['Find in the document', 'Print', 'Present', 'Search all documents', 'Export', 'Go to Trash']) assert.ok(!app.includes(label), label);
  const offered = labels({ app: true, commands: ['find', 'print', 'present', 'search', 'export'] });
  for (const label of ['Find in the document', 'Print', 'Present', 'Search all documents', 'Export']) assert.ok(offered.includes(label), label);
});

test('a read-only workspace lists no key that would change it', () => {
  const shown = visibleShortcuts({ mac: false, app: true, commands: ['shortcuts'], readOnly: true });
  assert.deepEqual(shown.map(group => group.title), ['Everywhere', 'Library', 'Reader']);
  const names = shown.flatMap(group => group.shortcuts.map(item => item.label));
  assert.ok(!names.includes('Add the typed tag, in Details') && names.includes('Next component'));
});

test('keys are written as each platform writes them', () => {
  assert.deepEqual(keyNamesOf('CmdOrCtrl+Shift+W', false), ['Ctrl', 'Shift', 'W']);
  assert.deepEqual(keyNamesOf('CmdOrCtrl+Shift+W', true), ['⌘', '⇧', 'W']);
  assert.deepEqual(keyNamesOf('Alt+ArrowUp', true), ['⌥', '↑']);
  assert.deepEqual(keyNamesOf('CmdOrCtrl+Plus', false), ['Ctrl', '+']);
  assert.deepEqual(keyNamesOf('Escape', false), ['Esc']);
  assert.ok(!labels({}).includes('Hide the app'));
  assert.ok(labels({ app: true, mac: true }).includes('Hide the app'));
});
