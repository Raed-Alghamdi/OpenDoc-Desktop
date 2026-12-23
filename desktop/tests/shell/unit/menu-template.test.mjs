// The File and Help items the shell carries out itself: where they are, when they are enabled, and what they call.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { menuTemplate } from '../../../src/main/menu-template.mjs';

const menu = (name, { platform = 'linux', actions = {}, workspaceOpen = true } = {}) => menuTemplate({ platform, actions, state: { workspaceOpen, recent: [] } }).find(entry => entry.label === name || entry.role === name).submenu;

test('Close Workspace follows Open Recent, needs an open workspace, and says where it was chosen', () => {
  const calls = [];
  for (const platform of ['linux', 'darwin']) {
    const file = menu('File', { platform, actions: { closeWorkspace: (...args) => calls.push(args) } });
    const at = file.findIndex(item => item.label === 'Close Workspace');
    assert.equal(file[at - 1].label, 'Open Recent');
    assert.deepEqual([file[at].accelerator, file[at].enabled], ['CmdOrCtrl+Shift+W', true]);
    assert.equal(menu('File', { platform, workspaceOpen: false }).find(item => item.label === 'Close Workspace').enabled, false);
    file[at].click(file[at], 'a window', { triggeredByAccelerator: true });
  }
  assert.deepEqual(calls[0], ['a window', { triggeredByAccelerator: true }]);
});
