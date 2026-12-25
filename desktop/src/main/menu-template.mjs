// The application menu's contents, without Electron so the unit tests can read them.
import { displayName, originalProject } from './identity.mjs';
import { menuCommandId } from './page-commands.mjs';
import { basename } from 'node:path';

/**
 * @param actions { open, create, openRecent(path), closeWorkspace(window, event), reveal, showLog, backups, importPack, connectAiApps, about, settings, reportProblem, installCommand, checkForUpdates, setAutomaticUpdates(checked), restartToUpdate, openExternal(url), command(name, window, event) }
 * @param state { workspaceOpen: boolean, recent: string[], commands?: Set of the page commands on offer, updates?: { show, automatic, checkEnabled, restartReady, installing }, installing?: true while a package is being installed }
 */
export function menuTemplate({ platform = process.platform, actions, state }) {
  if (state.installing) return [{ label: 'File', submenu: [{ role: 'quit' }] }]; // nothing of the app opens then (install-flow.mjs)
  const mac = platform === 'darwin';
  // A label's & is written twice: a single one is read as "the next letter is the key to press" and is not shown.
  const plain = text => text.replaceAll('&', '&&');
  const recent = state.recent.length
    ? state.recent.map(path => ({ label: plain(`${basename(path)}  (${path})`), click: () => actions.openRecent(path) }))
    : [{ label: 'No recent workspaces', enabled: false }];
  const about = { label: `About ${displayName}`, click: () => actions.about() };
  const updates = updateItems({ actions, state: state.updates });
  const aiApps = { label: 'Connect AI Apps…', click: () => actions.connectAiApps() };
  const settings = { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => actions.settings() };
  // An item the workspace page carries out (src/app/pageCommands.ts). It is enabled while the page offers the command.
  const page = (command, label, accelerator) => ({ id: menuCommandId(command), label: plain(label), ...(accelerator ? { accelerator } : {}), enabled: state.commands?.has(command) ?? false, click: (_item, window, event) => actions.command(command, window, event) });
  return [
    ...(mac ? [{ label: displayName, submenu: [about, { type: 'separator' }, settings, ...updates, { type: 'separator' }, { label: 'Install Command-Line Tool…', click: () => actions.installCommand() }, aiApps, { type: 'separator' }, { role: 'hide', label: `Hide ${displayName}` }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit', label: `Quit ${displayName}` }] }] : []),
    {
      label: 'File',
      submenu: [
        page('new-document', 'New Document…', 'CmdOrCtrl+N'),
        page('new-presentation', 'New Presentation…'),
        { type: 'separator' },
        { label: 'Open Workspace…', accelerator: 'CmdOrCtrl+O', click: () => actions.open() },
        { label: 'New Workspace…', accelerator: 'CmdOrCtrl+Shift+N', click: () => actions.create() },
        { label: 'Open Recent', submenu: recent },
        { label: 'Close Workspace', accelerator: 'CmdOrCtrl+Shift+W', enabled: state.workspaceOpen, click: (_item, window, event) => actions.closeWorkspace(window, event) },
        { type: 'separator' },
        { label: 'Import Design Pack…', enabled: state.workspaceOpen, click: () => actions.importPack() },
        page('export', 'Export…', 'CmdOrCtrl+E'),
        page('print', 'Print…', 'CmdOrCtrl+P'),
        { type: 'separator' },
        { label: 'Show Workspace Folder', enabled: state.workspaceOpen, click: () => actions.reveal() },
        { label: 'Workspace Backups…', click: () => actions.backups() },
        ...(mac ? [] : [{ type: 'separator' }, { role: 'quit' }]),
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
        { type: 'separator' },
        page('find', 'Find…', 'CmdOrCtrl+F'),
        page('find-next', 'Find Next', 'CmdOrCtrl+G'),
        page('find-previous', 'Find Previous', 'CmdOrCtrl+Shift+G'),
        page('search', 'Search All Documents…', 'CmdOrCtrl+Shift+F'),
        ...(mac ? [] : [{ type: 'separator' }, settings]),
      ],
    },
    {
      label: 'View',
      submenu: [
        page('show-documents', 'Documents', 'CmdOrCtrl+1'),
        page('show-presentations', 'Presentations', 'CmdOrCtrl+2'),
        page('show-templates', 'Templates', 'CmdOrCtrl+3'),
        page('show-themes', 'Themes', 'CmdOrCtrl+4'),
        page('show-assets', 'Media & Assets', 'CmdOrCtrl+5'),
        page('show-trash', 'Trash', 'CmdOrCtrl+6'),
        { type: 'separator' },
        page('present', 'Present', mac ? 'Cmd+Shift+Enter' : 'F5'),
        { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' },
      ],
    },
    { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'close' }] },
    {
      role: 'help',
      submenu: [
        page('get-started', 'Getting Started'),
        ...(mac ? [] : [aiApps]),
        page('shortcuts', 'Keyboard Shortcuts', 'CmdOrCtrl+/'),
        { type: 'separator' },
        { label: 'Report a Problem…', click: () => actions.reportProblem() },
        { label: 'Show Log', click: () => actions.showLog() },
        { type: 'separator' },
        { label: `${originalProject.name} on GitHub`, click: () => actions.openExternal(originalProject.url) },
        ...(mac ? [] : [...updates, { type: 'separator' }, about]),
      ],
    },
  ];
}

/**
 * The update items (UpdateController.menuState): a manual check, the switch for the daily check, and "Restart to Update" while a
 * downloaded update waits. Nothing for an install the app does not update (a package manager's, or a development run).
 * In the app menu on macOS, in Help elsewhere. Settings has the same switch and check.
 */
function updateItems({ actions, state }) {
  if (!state?.show) return [];
  return [
    { type: 'separator' },
    { label: 'Check for Updates…', enabled: state.checkEnabled, click: () => actions.checkForUpdates() },
    { label: 'Check for Updates Automatically', type: 'checkbox', checked: state.automatic, click: item => actions.setAutomaticUpdates(item.checked) },
    ...(state.restartReady ? [{ label: 'Restart to Update', click: () => actions.restartToUpdate() }] : []),
  ];
}
