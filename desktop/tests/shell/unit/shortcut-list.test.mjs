// The list in Help > Keyboard Shortcuts (src/app/shortcuts.ts) and the menu's accelerators say the same, both ways.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shortcutGroups, shortcutKeys } from '../../../../src/app/shortcuts.ts';
import { menuTemplate } from '../../../src/main/menu-template.mjs';

// What Electron binds to the menu's roles, which the template does not write down.
const roleKeys = {
  undo: 'CmdOrCtrl+Z', redo: 'CmdOrCtrl+Shift+Z', quit: 'CmdOrCtrl+Q', minimize: 'CmdOrCtrl+M', close: 'CmdOrCtrl+W',
  resetZoom: 'CmdOrCtrl+0', zoomIn: 'CmdOrCtrl+Plus', zoomOut: 'CmdOrCtrl+-', hide: 'Cmd+H', hideOthers: 'Cmd+Alt+H',
};
const fullScreen = { linux: 'F11', darwin: 'Ctrl+Cmd+F' };
// Cut, copy, paste and select all are every program's; "show all" has no key.
const unlisted = new Set(['cut', 'copy', 'paste', 'selectAll', 'unhide', 'help']);

const flat = items => items.flatMap(item => [item, ...(item.submenu ? flat(item.submenu) : [])]);
const shortcuts = shortcutGroups.flatMap(group => group.shortcuts);

function menuKeys(platform) {
  const items = flat(menuTemplate({ platform, actions: {}, state: { workspaceOpen: true, recent: [] } }));
  return items.flatMap(item => {
    const keys = item.accelerator ?? (item.role === 'togglefullscreen' ? fullScreen[platform] : roleKeys[item.role]);
    assert.ok(keys || !item.role || unlisted.has(item.role), `the list does not know what keys the "${item.role}" menu item has`);
    return keys ? [{ keys, command: item.id?.startsWith('page:') ? item.id.slice(5) : undefined }] : [];
  });
}

for (const [platform, mac] of [['linux', false], ['darwin', true]]) {
  const listed = shortcuts.filter(item => item.menu && shortcutKeys(item, mac).length);

  test(`${platform}: every accelerator of the menu is in the list, and every menu shortcut of the list is in the menu`, () => {
    assert.deepEqual(listed.map(item => shortcutKeys(item, mac)[0]).sort(), menuKeys(platform).map(item => item.keys).sort());
  });

  test(`${platform}: an entry waits for the same command as its menu item`, () => {
    for (const { keys, command } of menuKeys(platform)) {
      const entry = listed.find(item => shortcutKeys(item, mac)[0] === keys);
      if (command) assert.equal(entry.command, command, keys);
    }
  });

  test(`${platform}: no key is listed for two things within a group`, () => {
    for (const group of shortcutGroups) {
      const keys = group.shortcuts.flatMap(item => shortcutKeys(item, mac));
      // Enter is what the focused field takes: the page number, and the tag being typed, are in different groups.
      assert.equal(new Set(keys).size, keys.length, `${group.title}: ${keys.join(', ')}`);
    }
  });
}
