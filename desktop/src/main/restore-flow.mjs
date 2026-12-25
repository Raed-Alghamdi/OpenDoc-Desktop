// Restore… in Workspace Backups: what the list says about each backup, the question, closing the workspace, the checks,
// the restore with its progress, and opening it again. The order is fixed: nothing is written before the question is
// answered, the workspace is closed, its lock is taken and nothing else runs on it. The shell is reached through `host`.
import { mkdir, realpath, rmdir } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { WorkspaceLockError, acquireWorkspaceLock } from './lock.mjs';
import { BackupError, humanBytes, inspectBackup, inspectBackups, recoverRestore } from './workspace/backup.mjs';
import { removeCreatedOpendocFolders, snapshotOpendocFolders } from './workspace/created-folders.mjs';
import { inUseProblem } from './workspace/in-use.mjs';
import { clearRunning, dateWords, describeRestore, goneQuestion, inspectTarget, isolate, markRunning, nothingToRestore, restoreQuestion, restoreWorkspace, samePlan, settleInterrupted, versionWords } from './workspace/restore.mjs';

const copyFolder = 'workspace';
const stopped = { ok: true }; // the user said no, or nothing is left for the list to say
const refusal = message => ({ ok: false, message });
/** Thrown inside the restore to leave it; what it carries is what the list shows. */
class Stop { constructor(result) { this.result = result; } }

export class RestoreFlow {
  /**
   * @param host.dataDir the app's data folder
   * @param host.runtime() readRuntimeInfo of the app's runtime
   * @param host.current() the open workspace, or null; host.opening() true while one is opening
   * @param host.detach() the backups window stops belonging to a window that is about to close; host.done() closes it
   * @param host.leave() close the open workspace (asking about unsaved edits); false when the user stays
   * @param host.open(root, options) open a workspace; host.ensureWindow() shows the picker when nothing else is open
   * @param host.ask(box, options) a native dialog over the backups window
   * @param host.stopService(root), host.clearLock(root) as the picker's buttons do
   */
  constructor(host) {
    this.host = host;
    this.busy = false;
    this.writing = null; // while files are changing: a promise that quitting waits for
    this.progress = null; // { text, done, total }
  }

  async settled() { await this.writing; }

  /** Finish what a restore left when the app stopped in the middle of it. `during` runs the part that can take a while. */
  settleAtStart(during) {
    this.writing = settleInterrupted(this.host.dataDir, during).catch(error => { console.error('Could not settle an interrupted restore:', error); return null; });
    return this.writing.finally(() => { this.writing = null; });
  }

  async #facts(entry, runtime) {
    const { manifest } = entry;
    const target = await inspectTarget(manifest.source, { manifest, backupRoot: join(entry.directory, copyFolder), appVersion: runtime.version, workspaceFormat: runtime.workspaceFormat });
    const fresh = target.state === 'gone' || target.state === 'empty';
    let problem = null;
    if (target.state === 'other' || target.state === 'newer') problem = target.message;
    else if (fresh && manifest.scope === 'changed-files') problem = 'It holds only the files a restore changed, so it cannot make the folder again. Restore a full backup first.';
    return { target, fresh, problem };
  }

  /** The rows of the list, newest first. */
  async rows() {
    const runtime = await this.host.runtime();
    const found = await inspectBackups(this.host.dataDir, { workspaceFormat: runtime.workspaceFormat });
    const now = new Date();
    return Promise.all(found.map(async entry => {
      const { name, manifest } = entry;
      let { problem } = entry;
      let folder = null;
      if (manifest && !problem) {
        if (!runtime.ok) problem = runtime.message;
        else ({ problem, target: { state: folder } } = await this.#facts(entry, runtime));
      }
      const before = manifest?.kind === 'before-restore';
      const version = manifest?.version ?? manifest?.from;
      return {
        name, problem, folder, source: manifest?.source ?? null, time: manifest?.time ?? null,
        dateText: manifest?.time ? dateWords(manifest.time, now) : null,
        kind: manifest?.kind ?? null,
        title: !manifest ? name : manifest.interrupted ? 'Files changed after a restore was interrupted' : before
          ? manifest.restoredTime ? `Before restoring the backup of ${dateWords(manifest.restoredTime, now)}` : 'Before a restore'
          : `Before an upgrade to OpenDoc ${versionWords(manifest.to)}`,
        versionText: version ? `OpenDoc ${versionWords(version)}` : null,
        // A number stays on the line of its unit (no-break spaces).
        sizeText: Number.isFinite(manifest?.bytes) ? `${humanBytes(manifest.bytes).replace(' ', '\u00a0')}, ${manifest.files}\u00a0${manifest.files === 1 ? 'file' : 'files'}` : null,
      };
    }));
  }

  /**
   * Restore… on one backup. Resolves `{ ok: true }` when there is nothing more for the list to say, `{ ok: false, message }`,
   * or `{ ok: true, message, copy, path }` when the files are back and the workspace did not open.
   */
  async restore(name) {
    if (this.busy) return refusal('A backup is being restored. Wait a moment.');
    if (this.host.opening()) return refusal('A workspace is opening. Wait a moment, then try again.');
    this.busy = true;
    try {
      const runtime = await this.host.runtime();
      if (!runtime.ok) return refusal(runtime.message);
      const entry = await inspectBackup(this.host.dataDir, name, { workspaceFormat: runtime.workspaceFormat });
      if (!entry) return refusal('That backup is not there any more.');
      if (entry.problem) return refusal(entry.problem);
      const { target, fresh, problem } = await this.#facts(entry, runtime);
      if (problem) return refusal(problem);
      let root = target.root ?? entry.manifest.source;
      let agreed = null;
      if (fresh) {
        root = await this.#chooseFolder(entry, runtime, target.state === 'empty');
        if (!root) return stopped;
      } else {
        // An interrupted restore is undone once the workspace is closed and locked; the question comes after that.
        try { agreed = await this.#ask(root, entry, runtime, this.host.current()?.root === root); }
        catch (error) { if (!(error instanceof BackupError) || error.code !== 'journal-present') throw error; }
        if (agreed === false) return stopped;
      }
      return await this.#perform({ root, entry, runtime, agreed, fresh });
    } catch (error) {
      console.error('Could not restore the backup:', error);
      return refusal(error.message);
    } finally {
      this.busy = false;
      this.progress = null;
      await this.host.ensureWindow();
    }
  }

  /** The plan the user agreed to, or false. */
  async #ask(root, entry, runtime, open, changed = false) {
    const summary = await describeRestore({ root, dataDir: this.host.dataDir, name: entry.name });
    if (!summary.differs) {
      await this.host.ask('showMessageBox', { type: 'info', title: 'Nothing to restore', ...nothingToRestore({ root, time: entry.manifest.time }), buttons: ['OK'], noLink: true });
      return false;
    }
    const question = restoreQuestion(summary, { root, appVersion: runtime.version, open });
    const answer = await this.host.ask('showMessageBox', {
      type: 'warning', title: 'Restore this backup?', message: question.message,
      detail: changed ? `The files changed since you were asked. This is what a restore does now.\n\n${question.detail}` : question.detail,
      buttons: ['Restore', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
    });
    return answer.response === 0 ? summary.plan : false;
  }

  /** The folder is gone or empty: the same place, another new or empty one, or null. */
  async #chooseFolder(entry, runtime, empty) {
    const { source } = entry.manifest;
    const summary = await describeRestore({ root: source, dataDir: this.host.dataDir, name: entry.name });
    const { message, detail, buttons } = goneQuestion(summary, { path: source, empty, appVersion: runtime.version });
    for (;;) {
      const answer = await this.host.ask('showMessageBox', { type: 'question', title: 'Restore this backup?', message, detail, buttons, defaultId: 2, cancelId: 2, noLink: true });
      if (answer.response === 0) return source;
      if (answer.response !== 1) return null;
      const choice = await this.host.ask('showOpenDialog', { title: 'Restore into a folder', message: 'Choose a new or empty folder.', buttonLabel: 'Restore here', properties: ['openDirectory', 'createDirectory'] });
      if (choice.canceled || !choice.filePaths[0]) continue;
      const chosen = resolve(choice.filePaths[0]);
      const { state, root } = await inspectTarget(chosen, { manifest: entry.manifest, appVersion: runtime.version, workspaceFormat: runtime.workspaceFormat });
      const inData = `${root ?? chosen}${sep}`.startsWith(`${await realpath(this.host.dataDir)}${sep}`);
      if ((state === 'empty' || state === 'gone') && !inData) return root ?? chosen;
      await this.host.ask('showMessageBox', { type: 'error', title: 'Choose another folder', message: inData ? 'That folder is inside the app’s own data.' : 'That folder is not empty.', detail: `${chosen}\n\nChoose a new or empty folder.`, buttons: ['OK'], noLink: true });
    }
  }

  async #perform({ root, entry, runtime, agreed, fresh }) {
    const { host } = this;
    host.detach();
    const wasOpen = host.current()?.root === root;
    if (wasOpen && !(await host.leave())) return stopped;
    let lock = null;
    let folders = null;
    let made = null; // the first folder this restore created, when the workspace's was gone
    let done = null;
    let result = stopped;
    try {
      this.progress = { text: 'Checking the workspace…' };
      if (fresh) { made = await mkdir(root, { recursive: true }) ?? null; made &&= await realpath(made); root = await realpath(root); }
      folders = await snapshotOpendocFolders(root);
      lock = await this.#lock(root);
      await this.#checkInUse(root);
      const undone = await recoverRestore({ root, dataDir: host.dataDir });
      if (undone?.kept) await this.host.ask('showMessageBox', { type: 'info', title: 'An interrupted restore was undone', message: undone.message, buttons: ['OK'], noLink: true });
      if (fresh) {
        const now = await inspectTarget(root, { manifest: entry.manifest, appVersion: runtime.version, workspaceFormat: runtime.workspaceFormat });
        if (now.state !== 'empty') throw new Stop(refusal('The folder is not empty any more, so nothing was restored.'));
      }
      let plan = agreed;
      for (;;) {
        const summary = await describeRestore({ root, dataDir: host.dataDir, name: entry.name });
        if (fresh || (plan && samePlan(plan, summary.plan))) { plan = summary.plan; break; }
        const again = await this.#ask(root, entry, runtime, wasOpen, Boolean(plan));
        if (!again) throw new Stop(stopped);
        plan = again;
      }
      done = await this.#write({ root, entry, runtime, plan, fresh });
    } catch (error) {
      if (error instanceof Stop) result = error.result;
      else {
        console.error('Could not restore the backup:', error);
        result = refusal(error.message);
      }
    } finally {
      await lock?.release().catch(() => {});
      if (!done && folders) await removeCreatedOpendocFolders(root, folders).catch(() => {});
      if (!done && made) for (let folder = root; folder.length >= made.length; folder = dirname(folder)) if (await rmdir(folder).then(() => false, () => true)) break;
    }
    if (!done) {
      // Back to where the user was. The message stays in the list, which is still open.
      if (wasOpen) await host.open(root, {});
      if (!result.ok) await host.ask('showMessageBox', { type: 'error', title: 'The backup was not restored', message: 'The backup was not restored.', detail: result.message, buttons: ['Close'], noLink: true });
      return result;
    }
    this.progress = { text: 'Opening the workspace…' };
    const opened = await host.open(root, { justRestored: true });
    if (opened.ok) { host.done(); return stopped; }
    const why = opened.canceled ? 'It was not opened.' : `It could not be opened: ${opened.message}`;
    return { ok: true, copy: done.before?.name, path: done.before?.directory, message: `"${isolate(root.split(sep).at(-1))}" is restored. ${why}${done.before ? ' The files from just before are in this folder:' : ''}` };
  }

  async #lock(root) {
    for (;;) {
      try { return await acquireWorkspaceLock(root); }
      catch (error) {
        if (!(error instanceof WorkspaceLockError)) throw error;
        if (error.code !== 'stale-lock') throw new Stop(refusal(error.message));
        const answer = await this.host.ask('showMessageBox', { type: 'warning', title: 'The workspace is locked', message: error.message, buttons: [error.byApp ? 'Continue' : 'Clear stale lock', 'Cancel'], defaultId: 0, cancelId: 1, noLink: true });
        if (answer.response !== 0) throw new Stop(stopped);
        const cleared = await this.host.clearLock(root);
        if (!cleared.ok) throw new Stop(refusal(cleared.message));
      }
    }
  }

  /** The checks and the words of opening a workspace, with the same way to stop the browser edition. */
  async #checkInUse(root) {
    for (;;) {
      const busy = await inUseProblem(root);
      if (!busy) return;
      if (busy.code !== 'service-running') throw new Stop(refusal(busy.message));
      const answer = await this.host.ask('showMessageBox', { type: 'warning', title: 'OpenDoc is running in a browser', message: busy.message, buttons: ['Stop it with opendoc stop', 'Cancel'], defaultId: 0, cancelId: 1, noLink: true });
      if (answer.response !== 0) throw new Stop(stopped);
      const result = await this.host.stopService(root);
      if (!result.ok) throw new Stop(refusal(result.message));
    }
  }

  async #write({ root, entry, runtime, plan, fresh }) {
    let finished;
    this.writing = new Promise(accept => { finished = accept; });
    const now = new Date();
    try {
      await markRunning(this.host.dataDir, { root, name: entry.name, time: entry.manifest.time, at: now.toISOString() });
      const done = await restoreWorkspace({
        root, dataDir: this.host.dataDir, name: entry.name, workspaceFormat: runtime.workspaceFormat, fresh, now, agreed: plan,
        step: async ({ stage, index, total }) => {
          if (stage.startsWith('rollback')) this.progress = { text: 'Something went wrong. Putting the files back the way they were…' };
          else this.progress = { text: stage === 'copy-before' ? 'Keeping a copy of the files as they are…' : 'Putting the files back…', done: Math.min(index, total), total };
        },
      });
      await clearRunning(this.host.dataDir);
      return done;
    } catch (error) {
      // A rollback that could not finish leaves its journal: the next start says so again.
      if (error.code !== 'rollback-failed') await clearRunning(this.host.dataDir);
      throw error;
    } finally {
      finished();
      this.writing = null;
    }
  }
}
