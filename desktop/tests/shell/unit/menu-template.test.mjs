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

test('Help has Getting Started, which is on while the workspace page offers it', () => {
  const item = commands => menuTemplate({ platform: 'linux', actions: {}, state: { workspaceOpen: true, recent: [], commands: new Set(commands) } }).find(entry => entry.role === 'help').submenu.find(entry => entry.label === 'Getting Started');
  assert.equal(item([]).enabled, false);
  assert.equal(item(['get-started']).enabled, true);
  assert.equal(item([]).id, 'page:get-started');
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

test('Settings is after About in the app menu on a Mac and at the end of Edit on Linux, with or without a workspace', () => {
  const calls = [];
  const actions = { settings: () => calls.push('settings') };
  for (const workspaceOpen of [true, false]) {
    const edit = menu('Edit', { actions, workspaceOpen });
    assert.deepEqual([edit.at(-2).type, edit.at(-1).label, edit.at(-1).accelerator, edit.at(-1).enabled], ['separator', 'Settings…', 'CmdOrCtrl+,', undefined]);
    const macApp = menu('OpenDoc Desktop', { platform: 'darwin', actions, workspaceOpen });
    assert.deepEqual(macApp.slice(0, 3).map(item => item.label ?? item.type), ['About OpenDoc Desktop', 'separator', 'Settings…']);
    assert.ok(!menu('Edit', { platform: 'darwin', actions, workspaceOpen }).some(item => item.label === 'Settings…'));
    edit.at(-1).click();
    macApp[2].click();
  }
  assert.equal(calls.length, 4);
});

test('Help has Connect AI Apps beside Getting Started and About last; macOS keeps it in the app menu', () => {
  const help = menu('help').map(item => item.label);
  assert.equal(help[help.indexOf('Getting Started') + 1], 'Connect AI Apps…');
  assert.match(help.at(-1), /^About /);
  assert.ok(!menu('help', { platform: 'darwin' }).some(item => item.label === 'Connect AI Apps…'));
});
