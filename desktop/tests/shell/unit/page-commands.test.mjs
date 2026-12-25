// The menu items the workspace page carries out: which are enabled, and what choosing one calls.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { menuTemplate } from '../../../src/main/menu-template.mjs';
import { applyCommands, menuCommandId, offeredCommands } from '../../../src/main/page-commands.mjs';

const flat = items => items.flatMap(item => [item, ...(item.submenu ? flat(item.submenu) : [])]);
const pageItems = template => flat(template).filter(item => item.id?.startsWith('page:'));

test('page items are disabled until the page offers their command', () => {
  for (const platform of ['linux', 'darwin']) {
    const closed = pageItems(menuTemplate({ platform, actions: {}, state: { workspaceOpen: false, recent: [] } }));
    assert.ok(closed.length > 0);
    assert.ok(closed.every(item => item.enabled === false));
    const open = pageItems(menuTemplate({ platform, actions: {}, state: { workspaceOpen: true, recent: [], commands: new Set(['new-document']) } }));
    assert.deepEqual(open.filter(item => item.enabled).map(item => item.id), [menuCommandId('new-document')]);
  }
});

test('choosing one names the command, the window it was chosen in and how', () => {
  const calls = [];
  const item = pageItems(menuTemplate({ platform: 'linux', actions: { command: (...args) => calls.push(args) }, state: { workspaceOpen: true, recent: [], commands: new Set(['new-document']) } })).find(entry => entry.id === menuCommandId('new-document'));
  item.click(item, 'the window', { triggeredByAccelerator: true });
  assert.deepEqual(calls, [['new-document', 'the window', { triggeredByAccelerator: true }]]);
});

test('every command in the menu is one the page knows, and each has one item', async () => {
  const source = await readFile(new URL('../../../../src/app/pageCommands.ts', import.meta.url), 'utf8');
  const known = [...source.match(/export type PageCommand =([^;]+);/)[1].matchAll(/'([a-z-]+)'/g)].map(match => match[1]);
  const inMenu = pageItems(menuTemplate({ platform: 'linux', actions: {}, state: { workspaceOpen: true, recent: [] } })).map(item => item.id.slice('page:'.length));
  assert.deepEqual([...inMenu].sort(), [...known].sort());
});

test('no two menu items share a shortcut', () => {
  for (const platform of ['linux', 'darwin']) {
    const keys = flat(menuTemplate({ platform, actions: {}, state: { workspaceOpen: true, recent: ['/a'] } })).map(item => item.accelerator).filter(Boolean);
    assert.equal(new Set(keys).size, keys.length, keys.join(', '));
  }
});

test('an & in a name is shown, not read as a key', () => {
  const items = flat(menuTemplate({ platform: 'linux', actions: {}, state: { workspaceOpen: true, recent: ['/work/Q&A'] } }));
  assert.equal(items.find(item => item.id === menuCommandId('show-assets')).label, 'Media && Assets');
  assert.ok(items.some(item => item.label === 'Q&&A  (/work/Q&&A)'));
});

test('what a page sends is taken as plain names only', () => {
  assert.deepEqual([...offeredCommands(['find', 'find', 'new-document'])], ['find', 'new-document']);
  assert.deepEqual([...offeredCommands(['Find', '../x', 'a b', '', '-x', 'x'.repeat(60), 7, null, {}])], []);
  for (const value of [undefined, null, 'find', { length: 2 }]) assert.equal(offeredCommands(value).size, 0);
  assert.ok(offeredCommands(Array.from({ length: 5000 }, (_, index) => `c-${'a'.repeat(index % 30)}`)).size <= 100);
});

test('a shown menu follows the page without being built again, and its other items are left alone', () => {
  const find = { id: 'page:find', enabled: false };
  const open = { id: 'open', enabled: true };
  const menu = { items: [{ submenu: { items: [find, open, { submenu: { items: [] } }] } }] };
  applyCommands(menu, new Set(['find']));
  assert.deepEqual([find.enabled, open.enabled], [true, true]);
  applyCommands(menu, new Set());
  assert.deepEqual([find.enabled, open.enabled], [false, true]);
  applyCommands(null, new Set()); // no menu yet
});
