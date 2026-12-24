// Everything between taking the workspace lock and starting the service host: is this a workspace the app can
// take, adopting a synced one, the `node_modules` and `.claude/skills` links, the version table, the upgrade. It asks the
// user through `ui` (the shell supplies Electron dialogs and pages; the tests supply fakes) and changes nothing before every
// question is answered and every refusal is decided: a refusal or a "no" leaves the folder as it was. A workspace that will
// open read-only is not written to at all, except for the `node_modules` link it cannot run without.
import { basename, join } from 'node:path';
import { ensureModulesLink, ensureSkillsLink, inspectModules } from './links.mjs';
import { adoptWorkspace, markManaged, readMarker } from './marker.mjs';
import { readManifest, writePin } from './pin.mjs';
import { abandonRestore, ownBackup, recoverRestore } from './backup.mjs';
import { forgetRestored, markAnnounced, readRestored, restoreWorkspace, restoredNote } from './restore.mjs';
import { cleanStaleTemps } from './temps.mjs';
import { agentPrompt, clearPending, readPending, runChecks, runUpgrade } from './upgrade.mjs';
import { compareFormat, decideVersion, declinedUpgradeMessage, newerFormatMessage, notAWorkspaceMessage, readPin, restoredBackupMessage } from './versions.mjs';

const unsupportedSuffix = ' Opening a workspace read-only needs a newer OpenDoc service than the one in this app, so it was not opened.';

/**
 * For a workspace that is open read-only for want of an upgrade: what to ask when the user opens it again, or null.
 */
export async function upgradeQuestion(root, runtime) {
  const marker = await readMarker(root);
  const pin = readPin((await readManifest(root))?.manifest);
  if (!pin.ok) return null;
  const format = marker.state === 'ok' ? marker.marker.formatVersion : undefined;
  const older = Number.isInteger(format) && compareFormat(format, runtime.workspaceFormat) === 'older';
  if (!older && decideVersion(pin.version, runtime.version).kind !== 'upgrade') return null;
  return { root, from: pin.version, to: runtime.version, formatFrom: format, formatTo: runtime.workspaceFormat, restored: Boolean(await readRestored(root)) };
}

/**
 * @param options.root the workspace folder (real path)
 * @param options.runtime { version, edition, workspaceFormat } from readRuntimeInfo
 * @param options.wanted { path } what node_modules must link to
 * @param options.exact true when the link must name `wanted.path` itself (the AppImage's `current` link)
 * @param options.readOnlySupport whether the runtime's service can open read-only (runtime-info.mjs)
 * @param options.upgradeWithoutAsking the config key; a restored workspace is asked about all the same (restore.mjs)
 * @param options.justRestored a backup was put back just now: an older workspace opens read-only without the question
 * @param options.replaceReal(path) removes a real node_modules (the shell moves it to the trash)
 * @param options.runCli(args, { cwd }) the app's CLI
 * @param options.ui { askAdopt(root), askRealModules(root, kind), askUpgrade({ root, from, to, restored, offerRemember }), remember(), progress(text), showResult(info) }
 * @returns { ok: true, readOnly, notes } | { ok: false, code, message, path } | { ok: false, canceled: true }
 */
export async function prepareWorkspace(options) {
  const { root, runtime, wanted, exact = false, readOnlySupport, upgradeWithoutAsking = false, justRestored = false, replaceReal, runCli, ui, dataDir, registry, log = () => {}, signal, now, free, runStep } = options;
  const fail = (code, message) => ({ ok: false, code, message, path: root });
  const canceled = { ok: false, canceled: true };
  const notes = [];

  // ---- leftovers of a crash (these put back what the app itself had changed or left behind)
  await cleanStaleTemps(root);
  try {
    const recovered = await recoverRestore({ root, dataDir });
    if (recovered) notes.push({ title: 'Interrupted restore undone', message: recovered.message, detail: '' });
  } catch (error) {
    // The files are intact, but the workspace may be part way between two states. The user is never locked out: the dialog names
    // the safety copy and offers to open anyway (the journal is set aside, so nothing is rolled back later over new edits).
    if (!(await ui.askRecoveryFailed?.({ root, message: error.message, code: error.code }))) return fail('restore-recovery-failed', error.message);
    try {
      const { directory } = await abandonRestore({ root, dataDir, now });
      notes.push({ title: 'Interrupted restore not undone', message: 'An interrupted restore could not be undone, and the workspace was opened as it is now.', detail: directory ? `The files that were in the workspace just before that restore are in ${join(directory, 'workspace')}.` : '' });
    } catch (failure) { return fail('restore-recovery-failed', `${error.message} The journal could not be set aside either (${failure.message}).`); }
  }

  // ---- what is this folder? (reads only)
  const marker = await readMarker(root);
  if (marker.state === 'invalid') return fail('bad-marker', marker.message);
  let loaded;
  try { loaded = await readManifest(root); } catch (error) { return fail('bad-package', error.message); }
  const pin = loaded ? readPin(loaded.manifest) : null;
  let format = 'equal';
  if (marker.state === 'none') {
    if (pin?.code === 'headless') return fail('headless', pin.message);
    if (!pin?.ok) return fail('not-a-workspace', notAWorkspaceMessage(root));
  } else {
    if (marker.marker.edition !== undefined && marker.marker.edition !== runtime.edition) return fail('headless', `This workspace is of the ${marker.marker.edition} edition of OpenDoc, and OpenDoc Desktop opens workspaces of the ${runtime.edition} edition only. Edition switching is not an update, so nothing was changed.`);
    if (!Number.isInteger(marker.marker.formatVersion)) return fail('unsupported-format', `This workspace does not say which workspace format it uses (${marker.marker.formatVersion ?? 'missing'}), so the app cannot open it. Nothing was changed.`);
    format = compareFormat(marker.marker.formatVersion, runtime.workspaceFormat);
    if (!loaded) return fail('no-package', `${root} has no package.json, so the app cannot tell which OpenDoc version the workspace is on. Nothing was changed.`);
    if (!pin.ok) return fail(pin.code, pin.message);
  }

  // The format comes before the version: a workspace in an older format needs the upgrade whatever its pin says, and one in a
  // newer format is read-only whatever its pin says.
  let decision = decideVersion(pin.version, runtime.version);
  if (format === 'newer') decision = { kind: 'readonly', reason: 'newer-minor', message: newerFormatMessage(marker.marker.formatVersion, runtime.workspaceFormat) };
  else if (format === 'older' && decision.kind !== 'readonly') decision = { kind: 'upgrade', from: pin.version, to: runtime.version };
  let readOnly = null;
  if (decision.kind === 'readonly') {
    if (!readOnlySupport) return fail('read-only-unsupported', decision.message + unsupportedSuffix);
    readOnly = { reason: decision.reason, message: decision.message };
  }
  // A backup was put back here and the workspace has not been on the app's version since.
  const restored = await readRestored(root);
  // The folders these two records name are offered with Show and Restore: only a backup made of this very folder is.
  if (restored?.before) restored.before = (await ownBackup(dataDir, basename(String(restored.before)), root, 'before-restore'))?.directory ?? '';
  if (justRestored && restored && decision.kind === 'upgrade') {
    if (!readOnlySupport) return fail('read-only-unsupported', restoredBackupMessage(decision.from) + unsupportedSuffix);
    readOnly = { reason: 'restored-backup', message: restoredBackupMessage(decision.from) };
  }
  const pending = await readPending(root);
  if (pending?.backup) pending.backup = await ownBackup(dataDir, pending.backup.name, root, 'upgrade');
  const recheck = Boolean(pending) && decision.kind === 'open' && !readOnly; // the pin moved, and the checks were never settled

  // ---- questions
  const adopt = marker.state === 'none' && !readOnly;
  if (adopt && !(await ui.askAdopt(root))) return canceled;
  const modules = await inspectModules(root, wanted, { exact });
  let approvedReal = false;
  if (modules.state === 'real') {
    approvedReal = await ui.askRealModules(root, modules.kind);
    if (!approvedReal) return fail('modules-kept', `The ${modules.kind === 'file' ? 'file' : 'folder'} node_modules in this workspace was left as it is, so the workspace was not opened. Opening it needs node_modules to be a link to the app's OpenDoc.`);
  }
  let upgrade = false;
  let remember = false;
  if (decision.kind === 'upgrade' && !readOnly) {
    if (upgradeWithoutAsking && !restored) upgrade = true;
    else {
      const answer = await ui.askUpgrade({ root, from: decision.from, to: decision.to, formatFrom: marker.state === 'ok' ? marker.marker.formatVersion : undefined, formatTo: runtime.workspaceFormat, restored: Boolean(restored), offerRemember: !upgradeWithoutAsking });
      if (answer.choice === 'cancel') return canceled;
      if (answer.choice === 'upgrade') { upgrade = true; remember = Boolean(answer.remember); }
      else {
        if (!readOnlySupport) return fail('read-only-unsupported', declinedUpgradeMessage(decision.from, decision.to) + unsupportedSuffix);
        readOnly = { reason: 'declined-upgrade', message: declinedUpgradeMessage(decision.from, decision.to) };
      }
    }
  }
  if (signal?.aborted) return canceled;

  // ---- changes (every refusal is behind us)
  // The link is checked again here; a folder that appeared since the question was asked is not replaced.
  const linked = await ensureModulesLink(root, wanted, { exact, replaceReal: approvedReal ? replaceReal : undefined });
  if (linked.state === 'real' && !linked.changed) return fail('modules-kept', `node_modules in this workspace changed while the app was asking about it, so it was left as it is and the workspace was not opened. Open it again.`);
  if (!readOnly) {
    if (adopt) await adoptWorkspace(root, { formatVersion: runtime.workspaceFormat, edition: runtime.edition });
    else await markManaged(root);
    try { await ensureSkillsLink(root); } catch (error) { log(`could not repair .claude/skills: ${error.message}`); }
  }

  if (decision.kind === 'open' && decision.movePin && !readOnly) {
    try { await writePin(root, runtime.version, runtime.edition); }
    catch (error) { return fail('pin-failed', `The workspace's OpenDoc version could not be moved up to ${runtime.version}: ${error.message}`); }
  }

  let restoredHere = false; // the result screen's Restore put the backup back just now
  /**
   * The checks failed (or an upgrade stopped): show the result screen and act on the answer. Resolves null to go on opening, or
   * a result to return. `backup` is `{ name, directory }`.
   */
  const settle = async ({ from, to, backup, failures, stage, message, canOpen }) => {
    const answer = await ui.showResult({ root, from, to, backup, failures, stage, message, prompt: agentPrompt({ root, to, failures }), canOpen });
    if (answer.action === 'restore' && backup) {
      let done;
      try { done = await restoreWorkspace({ root, dataDir, name: backup.name, workspaceFormat: runtime.workspaceFormat, now, free }); }
      catch (error) { return fail('restore-failed', error.message); }
      restoredHere = true;
      const note = restoredNote(done.record, { root, readOnly: true });
      if (!readOnlySupport) return fail('restored', `${restoredBackupMessage(from)} The files that were in the workspace just before are in ${done.before.directory}.${unsupportedSuffix}`);
      await markAnnounced(root);
      readOnly = { reason: 'restored-backup', message: restoredBackupMessage(from) };
      notes.push(note);
      return null;
    }
    if (answer.action === 'open' && canOpen) { await clearPending(root); return null; }
    if (stage === 'done') await clearPending(root); // the user has seen what failed
    return canceled;
  };

  if (upgrade) {
    if (remember) await ui.remember?.();
    const result = await runUpgrade({ root, from: decision.from, to: decision.to, edition: runtime.edition, formatVersion: runtime.workspaceFormat, dataDir, runCli: (args, opts) => runCli(args, { ...opts, signal }), registry, progress: text => ui.progress?.(text), now, free, runStep, signal });
    ui.progress?.(null);
    if (result.stage === 'backup') return fail('backup-failed', result.message);
    if (result.stage === 'canceled') return canceled;
    const backup = result.backup && { name: result.backup.name, directory: result.backup.directory };
    if (!result.ok) {
      const stopped = await settle({ from: decision.from, to: decision.to, backup, failures: result.failures, stage: result.stage, message: result.message, canOpen: result.stage === 'done' });
      if (stopped) return stopped;
    } else {
      await clearPending(root);
      notes.push({ title: 'Workspace upgraded', message: `This workspace is now on OpenDoc ${decision.to}. Every document was checked and reviewed.`, detail: `A copy of how it was before is in ${backup.directory}.\n\nTo go back to it later, open Workspace Backups… in the File menu and choose Restore…. Backups are never deleted by the app.` });
    }
  } else if (pending && !recheck) {
    await clearPending(root); // the pin did not move: nothing was left unchecked
  } else if (recheck) {
    // An earlier upgrade moved the pin and never settled its checks (a crash, or the app was closed): do them now.
    const checked = await runChecks({ root, runCli: (args, opts) => runCli(args, { ...opts, signal }), progress: text => ui.progress?.(text), signal });
    ui.progress?.(null);
    if (checked.canceled) return canceled;
    if (checked.failures.length) {
      const stopped = await settle({ from: pending.from, to: pending.to, backup: pending.backup, failures: checked.failures, stage: 'done', message: 'An earlier upgrade of this workspace was interrupted before its checks finished. They ran now.', canOpen: true });
      if (stopped) return stopped;
    } else {
      await clearPending(root);
      notes.push({ title: 'Upgrade checks finished', message: `An earlier upgrade of this workspace to OpenDoc ${pending.to} was interrupted before its checks finished. They ran now and everything passed.`, detail: pending.backup ? `The backup from before that upgrade is in ${pending.backup.directory}.` : '' });
    }
  }
  if (restored && !restoredHere) {
    // Said once, even when the app stopped between the restore and this open.
    if (!restored.announced) notes.push(restoredNote(restored, { root, readOnly: Boolean(readOnly), now }));
    if (!readOnly) await forgetRestored(root);
    else if (!restored.announced) await markAnnounced(root);
  }
  return { ok: true, readOnly, notes, adopted: adopt && !readOnly, upgraded: upgrade };
}
