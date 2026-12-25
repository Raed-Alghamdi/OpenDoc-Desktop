// The Settings window: one of it, and the calls its page makes. What the rows say and change is settings.mjs.
import { dialog, Notification, screen } from 'electron';
import { realpath, stat } from 'node:fs/promises';
import { releasesListUrl } from './updater/feed.mjs';
import { openExternal } from './session-policy.mjs';
import { createSettings } from './settings.mjs';
import { shellPageUrl } from './shell-pages.mjs';
import { fitToWorkArea } from './window-fit.mjs';
import { createShellWindow } from './windows.mjs';
import { listBackups } from './workspace/backup.mjs';

/**
 * @param shell the DesktopShell: its config, appearance, updates and command line, and (once it has started) its AI apps and version
 * @param hooks.session () => the session of the app's own pages; track(window) makes the window one that may call the main process
 * @param hooks.isWorkspace, showBackups, showAiApps what the shell already does elsewhere
 */
export function createSettingsWindow(shell, { session, track, isWorkspace, showBackups, showAiApps }) {
  let window = null;
  const open = () => window && !window.isDestroyed() ? window : null;
  // A setting changed elsewhere (a menu, a dialog, the workspace page, an opened workspace) shows here at once.
  const changed = () => open()?.webContents.send('shell:settings-changed');
  shell.config.onChange(changed);

  const settings = createSettings({
    config: shell.config,
    appearance: shell.appearance,
    setAppearance: value => shell.setAppearance(value),
    updates: shell.updates,
    commandLine: shell.commandLine,
    aiApps: () => shell.aiApps,
    listBackups: () => listBackups(shell.dataDir),
    folderState: async path => {
      if (await isWorkspace(path)) return 'ok';
      return stat(path).then(info => info.isDirectory() ? 'not-workspace' : 'missing', () => 'missing');
    },
    version: () => shell.version,
    build: () => shell.build?.build ?? null,
    notificationsSupported: () => Notification.isSupported(),
  });

  /** One window; asking again brings it forward. It belongs to no other, so it stays when a workspace is opened or closed. */
  async function show() {
    const existing = open();
    if (existing) {
      if (existing.isMinimized()) existing.restore();
      existing.show();
      existing.focus();
      return;
    }
    const size = fitToWorkArea({ width: 680, height: 800 }, screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea);
    const created = createShellWindow(session(), { ...size, title: 'Settings' });
    window = created;
    track(created);
    created.on('closed', () => { if (window === created) window = null; });
    await created.loadURL(shellPageUrl('settings.html')).catch(() => {});
  }

  const withState = async result => ({ ...result, state: await settings.read() });

  async function chooseWorkspace() {
    const parent = open();
    const options = { title: 'Choose the workspace agents use', buttonLabel: 'Choose', properties: ['openDirectory'] };
    const choice = await (parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options));
    if (choice.canceled || !choice.filePaths[0]) return withState({ ok: true, canceled: true });
    const path = await realpath(choice.filePaths[0]).catch(() => choice.filePaths[0]);
    return withState(await settings.pinFolder(path));
  }

  async function checkUpdates() {
    const result = await shell.updates.check({ manual: true, quiet: true });
    const why = String(result.error?.message ?? result.error).split('\n')[0].slice(0, 300);
    const message = result.status === 'up-to-date' ? 'You have the newest version.'
      : result.status !== 'error' ? '' : /\bnet::ERR_/.test(why) ? `Could not check: the update address cannot be reached. Check your connection and try again. (${why})` : `Could not check: ${why}`;
    return withState({ ok: result.status !== 'error', message });
  }

  /** The calls of settings.html, answered to that window alone. */
  function register(handle) {
    const call = (channel, run) => handle(channel, run, open);
    call('settings', () => settings.read());
    call('settings-change', async (name, value) => withState(await settings.change(String(name), value)));
    call('settings-choose-workspace', chooseWorkspace);
    call('settings-ai-apps', () => settings.apps());
    call('settings-manage-ai-apps', async () => { await showAiApps(); return { ok: true }; });
    call('settings-command', () => settings.command());
    call('settings-repair-command', async () => {
      try { return await shell.commandLine.repair(); }
      catch (error) { return { ok: false, message: `The command was not written: ${error.message}` }; }
    });
    call('settings-check-updates', checkUpdates);
    call('settings-restart-to-update', async () => { await shell.updates.restartToUpdate(); return withState({ ok: true }); });
    call('settings-open-release', () => {
      if (!shell.updates.openAvailable()) openExternal(releasesListUrl(shell.updates.repository));
      return { ok: true };
    });
    call('settings-show-backups', () => { showBackups(); return { ok: true }; });
  }

  return { show, register, changed, focused: () => open()?.isFocused() ? window : undefined };
}
