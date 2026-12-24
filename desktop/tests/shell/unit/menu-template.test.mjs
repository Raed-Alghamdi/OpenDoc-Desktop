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

test('Report a Problem and Show Log are in Help, with or without a workspace, and File has no log item', () => {
  const calls = [];
  for (const platform of ['linux', 'darwin']) {
    const help = menu('help', { platform, workspaceOpen: false, actions: { reportProblem: () => calls.push('report'), showLog: () => calls.push('log') } });
    const at = help.findIndex(item => item.label === 'Report a Problem…');
    assert.equal(help[at + 1].label, 'Show Log');
    for (const item of [help[at], help[at + 1]]) { assert.notEqual(item.enabled, false); item.click(); }
    assert.ok(!menu('File', { platform }).some(item => item.label === 'Show Log'));
  }
  assert.deepEqual(calls, ['report', 'log', 'report', 'log']);
});
