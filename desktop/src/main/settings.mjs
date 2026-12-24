// What the Settings window shows and changes: the state of every row as plain data, and one change at a time.
// config.json is read and written through config.mjs alone, so another copy's change and a newer version's key are
// never lost. No Electron import: the shell hands in what it has, and settings-window.mjs carries the calls.
import { basename, isAbsolute } from 'node:path';
import { isAppearance } from './appearance.mjs';
import { agentWorkspacePinned, pinAgentWorkspace, setUpgradeWithoutAsking, unpinAgentWorkspace } from './config.mjs';
import { notificationsOn } from './notices.mjs';
import { humanBytes } from './workspace/backup.mjs';

/** Why a save failed, in words for the row. */
export function saveProblem(error) {
  const why = {
    EACCES: 'the settings file cannot be written (permission denied)',
    EPERM: 'the settings file cannot be written (not permitted)',
    EROFS: 'the disk it is on is read-only',
    ENOSPC: 'the disk is full',
    EDQUOT: 'the disk quota is used up',
  }[error?.code] ?? (error?.code ? `the settings file could not be written (${error.code})` : String(error?.message ?? error).split('\n')[0].slice(0, 200));
  return `Not saved: ${why}.`;
}

const strings = value => Array.isArray(value) ? value.filter(item => typeof item === 'string') : [];
const fail = message => ({ ok: false, message });
const invalid = () => fail('That is not a setting this window can change.');

/**
 * @param options.config the app's config.json handle (createConfig)
 * @param options.appearance createAppearance's object; `setAppearance` saves a choice, applies it and tells the page
 * @param options.updates the UpdateController
 * @param options.commandLine the CommandLineTool
 * @param options.aiApps () => the AiApps of this run
 * @param options.listBackups () => the backups, as workspace/backup.mjs lists them
 * @param options.folderState (path) => 'ok', 'missing' or 'not-workspace'
 * @param options.version, build () => this app's
 * @param options.notificationsSupported () => whether the system shows notifications
 */
export function createSettings({ config, appearance, setAppearance, updates, commandLine, aiApps, listBackups, folderState, version, build, notificationsSupported = () => true }) {
  let queue = Promise.resolve();
  const workspaceAt = async path => ({ path, name: basename(path), state: await folderState(path) });

  async function workspaceRow(value) {
    const current = typeof value.defaultWorkspace === 'string' ? await workspaceAt(value.defaultWorkspace) : null;
    const recent = (await Promise.all(strings(value.recentWorkspaces).map(workspaceAt))).filter(item => item.state === 'ok');
    // The one in use is always among the choices, a missing one too: the list has to show what is chosen.
    const choices = current && !recent.some(item => item.path === current.path) ? [current, ...recent] : recent;
    return { mode: agentWorkspacePinned(value) ? 'pinned' : 'last', current, choices };
  }

  async function backupsRow() {
    try {
      const found = await listBackups();
      const bytes = found.reduce((sum, item) => sum + (Number(item.manifest.bytes) || 0), 0);
      return { count: found.length, size: found.length ? humanBytes(bytes) : null };
    } catch (error) {
      // The system's own message names a system call; the row says it in words where it can.
      return { problem: error.code === 'EACCES' || error.code === 'EPERM' ? 'permission denied' : String(error.message).split('\n')[0].replace(/\.$/, '') };
    }
  }

  /** Every row that answers at once. The AI apps and the command ask the user's shell, so they have calls of their own. */
  async function read() {
    const value = await config.read();
    return {
      appearance: appearance.value,
      workspace: await workspaceRow(value),
      upgradeWithoutAsking: value.upgradeWithoutAsking === true,
      backups: await backupsRow(),
      notifications: { on: await notificationsOn(config), supported: notificationsSupported() },
      updates: {
        ...updates.settingsState,
        automatic: value.checkForUpdates !== false,
        version: version(), build: build() ?? null,
        lastCheck: typeof value.lastUpdateCheck === 'string' ? value.lastUpdateCheck : null,
      },
    };
  }

  /** The AI apps OpenDoc is connected to, by this app's records: no vendor program runs. */
  async function apps() {
    try {
      const { apps: list, problem } = await aiApps().overview();
      const inState = (...states) => list.filter(app => app.targets.some(target => states.includes(target.state))).map(app => app.name);
      return { connected: inState('connected'), attention: inState('broken', 'gone'), problem: problem ?? null };
    } catch (error) { return { connected: [], attention: [], problem: String(error.message) }; }
  }

  /** What the user's shell runs as `opendoc`, and whether this install can put its own there. */
  async function command() {
    const status = await commandLine.status();
    const row = { state: status.state, path: status.path ?? null, version: version(), development: !commandLine.packaged && !commandLine.installable };
    if (status.state === 'other') {
      const { path, what, remedy } = commandLine.notice(status);
      Object.assign(row, { path, what, remedy });
    }
    row.action = !commandLine.installable || status.state === 'ours' ? null : status.state === 'other' ? 'repair' : 'install';
    return row;
  }

  const changes = {
    async appearance(value) {
      if (!isAppearance(value)) return invalid();
      await setAppearance(value);
      return { ok: true };
    },
    /** { mode: 'last' }, or { mode: 'pinned', path? }: without a path, the workspace agents use now stays. */
    async 'agent-workspace'(value) {
      if (value?.mode === 'last') { await unpinAgentWorkspace(config); return { ok: true }; }
      if (value?.mode !== 'pinned') return invalid();
      const current = await config.read();
      const path = value.path ?? current.defaultWorkspace;
      // A page names only what it was offered; any other folder comes from the folder dialog (pinFolder).
      if (typeof path !== 'string' || (path !== current.defaultWorkspace && !strings(current.recentWorkspaces).includes(path))) return invalid();
      return pin(path);
    },
    async 'upgrade-without-asking'(value) {
      if (typeof value !== 'boolean') return invalid();
      await setUpgradeWithoutAsking(config, value);
      return { ok: true };
    },
    async notifications(value) {
      if (typeof value !== 'boolean') return invalid();
      await config.update({ notifications: value });
      return { ok: true };
    },
    async 'check-for-updates'(value) {
      if (typeof value !== 'boolean') return invalid();
      await updates.setAutomatic(value);
      return { ok: true };
    },
  };

  async function pin(path) {
    const state = await folderState(path);
    if (state === 'missing') return fail('That folder is no longer there. Choose another.');
    if (state !== 'ok') return fail('That folder is not a workspace yet. Open it in OpenDoc Desktop once, then choose it here.');
    await pinAgentWorkspace(config, path);
    return { ok: true };
  }

  /** One at a time, in the order asked. Never throws: { ok: true } or { ok: false, message }. */
  const inTurn = run => {
    const next = queue.then(run).catch(error => fail(saveProblem(error)));
    queue = next;
    return next;
  };

  return {
    read,
    apps,
    command,
    change: (name, value) => inTurn(() => Object.hasOwn(changes, name) ? changes[name](value) : invalid()),
    /** A folder the user chose in the folder dialog. */
    pinFolder: path => inTurn(() => typeof path === 'string' && isAbsolute(path) ? pin(path) : invalid()),
  };
}
