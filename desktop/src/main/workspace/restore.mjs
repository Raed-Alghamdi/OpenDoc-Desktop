// Going back to a backup, for the two places that do it: the result screen of a failed upgrade (prepare.mjs) and
// Restore… in Workspace Backups (restore-flow.mjs). The files are put back by backup.mjs; here is what goes with them
// (the workspace format, the record in `.opendoc/restored.json`), what the user is told before and after, and what a
// folder must be to be restored into.
//
// `.opendoc/restored.json` is written inside the restore's own journal, so it is there exactly when the files are back. While
// it is there the workspace is never upgraded without asking, whatever the config says; it goes when the workspace is on the
// app's version again. It is kept with the workspace and not in config.json: it describes these files, it must change in the
// same all-or-nothing step as they do, and it goes wherever the folder goes.
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, realpath, rm, rmdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { backupManifest, isMetadata, planRestore, putText, readWorkspaceId, recoverRestore, restoreBackup } from './backup.mjs';
import { backupsDirectory } from './paths.mjs';
import { adoptWorkspace, readMarker, setFormatVersion } from './marker.mjs';
import { readManifest } from './pin.mjs';
import { clearStaleWorkspaceLock, acquireWorkspaceLock } from '../lock.mjs';
import { clearPending } from './upgrade.mjs';
import { decideVersion, readPin, restoredBackupMessage } from './versions.mjs';

const recordFile = root => join(root, '.opendoc', 'restored.json');
const markerPath = '.opendoc/workspace.json';

/** `{ backup, version, time, at, before, kept, announced }` while a restored workspace has not been upgraded since, else null. */
export async function readRestored(root) {
  try {
    const record = JSON.parse(await readFile(recordFile(root), 'utf8'));
    // A damaged list of folders, or one that came with the folder, must not keep the workspace from opening.
    return record && typeof record.backup === 'string' ? { ...record, kept: Array.isArray(record.kept) ? record.kept : [] } : null;
  } catch { return null; }
}

const writeRecord = (root, record) => putText(recordFile(root), `${JSON.stringify(record, null, 2)}\n`);
export const markAnnounced = async root => { const record = await readRestored(root); if (record) await writeRecord(root, { ...record, announced: true }); };
export const forgetRestored = root => rm(recordFile(root), { force: true });

// ---------- words

const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const two = value => String(value).padStart(2, '0');

/** `12 December at 14:02`, with the year when it is not this one. Local time. */
export function dateWords(time, now = new Date()) {
  const date = new Date(time ?? NaN);
  if (Number.isNaN(date.getTime())) return 'an unknown date';
  const year = date.getFullYear() === now.getFullYear() ? '' : ` ${date.getFullYear()}`;
  return `${date.getDate()} ${months[date.getMonth()]}${year} at ${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** `0.6` for 0.6.1: the releases that matter to a workspace. */
export const versionWords = version => /^\d+\.\d+/.exec(version ?? '')?.[0] ?? 'unknown version';

/** A name or a title the user wrote, kept to its own direction inside an English sentence (Unicode isolates). */
export const isolate = text => `\u2068${String(text).replace(/[\u0000-\u001f\u2066-\u2069\u202a-\u202e]+/g, ' ')}\u2069`;

const named = titles => titles.length > 5 ? `${titles.slice(0, 5).map(isolate).join(', ')} and ${titles.length - 5} more` : titles.map(isolate).join(', ');
const plural = (count, one, many) => count === 1 ? one : many;

// ---------- the question

const documentOf = relative => /^documents\/([^/]+)\//.exec(relative)?.[1];
const isHistory = relative => relative.split('/').includes('.history');

async function json(path) {
  try { return JSON.parse(await readFile(path, 'utf8')); } catch { return null; }
}

/** The name the app shows for a document: the one given in OpenDoc, else the title its source states, else its id. */
async function titleOf(id, folders) {
  for (const folder of folders) {
    const names = (await json(join(folder, 'projects.json')))?.names;
    if (names && Object.hasOwn(names, id) && typeof names[id] === 'string') return names[id];
    const source = await readFile(join(folder, 'documents', id, 'index.tsx'), 'utf8').catch(() => null);
    if (source === null) continue;
    const meta = /export\s+const\s+meta\b[^=]*=\s*\{([\s\S]*?)\n?\}/.exec(source)?.[1] ?? '';
    const title = /(?:^|[,{\s])title\s*:\s*(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/.exec(meta)?.[2];
    return title ? title.replace(/\\(.)/g, '$1') : id;
  }
  return id;
}

/**
 * Would the two plans be asked about in the same words? Version history is written by the running service (a render, a
 * close), so a change in it alone is not a reason to ask again.
 */
export function samePlan(a, b) {
  const asked = plan => JSON.stringify(Object.values(plan).map(list => list.filter(path => !isHistory(path))));
  return asked(a) === asked(b);
}

/**
 * What restoring the backup `name` into `root` would change, from the very plan the restore runs (`planRestore`).
 * @returns { plan, manifest, change: [title], leave: [title], back: [title], others, historyOnly, differs, versionAfter }
 */
export async function describeRestore({ root, dataDir, name }) {
  const { manifest, backupRoot, wanted, current, plan } = await planRestore({ root, dataDir, name });
  const files = [...new Set([...plan.replace, ...plan.add, ...plan.remove])];
  const removed = new Set(plan.remove);
  const added = new Set(plan.add);
  const change = []; const leave = []; const back = [];
  const ids = [...new Set(files.map(documentOf).filter(Boolean))].sort();
  const counted = new Set();
  for (const id of ids) {
    const entry = `documents/${id}/index.tsx`;
    const before = current.get(entry)?.type === 'file';
    const after = added.has(entry) || (before && !removed.has(entry));
    const own = files.filter(path => documentOf(path) === id);
    if (before && !after) leave.push(await titleOf(id, [root, backupRoot]));
    else if (!before && after) back.push(await titleOf(id, [backupRoot, root]));
    else if (before && own.some(path => !isHistory(path))) change.push(await titleOf(id, [root, backupRoot]));
    else continue;
    own.forEach(path => counted.add(path));
  }
  const others = files.filter(path => !counted.has(path) && !isHistory(path)).length;
  const version = await readManifest(plan.replace.includes('package.json') || plan.add.includes('package.json') ? backupRoot : root).catch(() => null);
  const pin = version ? readPin(version.manifest) : null;
  const marker = await readMarker(root);
  const formatDiffers = marker.state === 'ok' && Number.isInteger(manifest.workspaceFormat) && marker.marker.formatVersion !== manifest.workspaceFormat;
  return {
    plan, manifest, change, leave, back, others,
    historyOnly: files.length > 0 && !change.length && !leave.length && !back.length && !others,
    differs: files.length > 0 || formatDiffers,
    versionAfter: pin?.ok ? pin.version : manifest.version ?? manifest.from ?? null,
    empty: wanted.size === 0,
  };
}

/** The question before a restore. `appVersion` is the app's OpenDoc; `open`: the workspace is open here now. */
export function restoreQuestion(summary, { root, appVersion, open = false, now = new Date() }) {
  const { manifest, change, leave, back, others } = summary;
  const when = dateWords(manifest.time, now);
  const workspace = isolate(basename(root));
  const lines = [];
  if (change.length) lines.push(`${change.length} ${plural(change.length, 'document changes', 'documents change')}: ${named(change)}.`);
  if (leave.length) lines.push(`${leave.length} ${plural(leave.length, 'document leaves', 'documents leave')} the workspace: ${named(leave)}.`);
  if (back.length) lines.push(`${back.length} ${plural(back.length, 'document comes', 'documents come')} back: ${named(back)}.`);
  if (others) lines.push(`${others} ${lines.length ? 'other ' : ''}${plural(others, 'file changes', 'files change')} (themes, templates, pictures or settings).`);
  if (summary.historyOnly) lines.push('Only the version history of documents differs.');
  if (manifest.scope === 'changed-files') lines.push('This copy holds only the files a restore changed, so everything else stays as it is.');
  const kind = summary.versionAfter && appVersion ? decideVersion(summary.versionAfter, appVersion).kind : 'open';
  if (kind === 'upgrade') lines.push(`The workspace goes back to OpenDoc ${summary.versionAfter}. It then opens read-only, and you are asked before it is upgraded again.`);
  else if (kind === 'readonly') lines.push(`The workspace will be on OpenDoc ${summary.versionAfter}, newer than this app, so it opens read-only.`);
  lines.push(`A copy of the files as they are now is kept first.${open ? ' The workspace closes while its files are restored, then opens again.' : ''}`);
  return {
    message: `Put "${workspace}" back as it was on ${when} (OpenDoc ${versionWords(manifest.version ?? manifest.from)})?`,
    detail: lines.join('\n\n'),
  };
}

/** The question when the folder is gone (or empty): what comes back, and where to. */
export function goneQuestion(summary, { path, empty = false, appVersion, now = new Date() }) {
  const { manifest, back, others } = summary;
  const workspace = isolate(basename(manifest.source));
  const lines = [path];
  if (back.length) lines.push(`Restoring brings back ${back.length} ${plural(back.length, 'document', 'documents')}: ${named(back)}.${others ? ` Themes, templates and other files come back with ${plural(back.length, 'it', 'them')}.` : ''}`);
  const kind = summary.versionAfter && appVersion ? decideVersion(summary.versionAfter, appVersion).kind : 'open';
  if (kind === 'upgrade') lines.push(`The workspace will be on OpenDoc ${summary.versionAfter}. It opens read-only, and you are asked before it is upgraded again.`);
  else if (kind === 'readonly') lines.push(`The workspace will be on OpenDoc ${summary.versionAfter}, newer than this app, so it opens read-only.`);
  lines.push(empty ? 'The folder is empty. Restore into it, or choose another folder, which must be new or empty.' : 'Create it again at the same place, or choose another folder, which must be new or empty.');
  return {
    message: `${empty ? `The folder of "${workspace}" is empty now.` : `The folder of "${workspace}" is not there any more.`} Restore it as it was on ${dateWords(manifest.time, now)} (OpenDoc ${versionWords(manifest.version ?? manifest.from)})?`,
    detail: lines.join('\n\n'),
    buttons: [empty ? 'Restore into it' : 'Create it there again', 'Choose another folder…', 'Cancel'],
  };
}

/** The question before Delete names the backup as the list does; one that cannot be read has only its folder's name. */
export function deleteQuestion(manifest, name, now = new Date()) {
  if (!manifest?.time || typeof manifest.source !== 'string') return `Move the backup "${isolate(name)}" to the trash?`;
  return `Move the backup of "${isolate(basename(manifest.source))}" from ${dateWords(manifest.time, now)} to the trash?`;
}

/** What a restore that changed nothing to ask about says. */
export const nothingToRestore = ({ root, time, now }) => ({
  message: `"${isolate(basename(root))}" is already as it was on ${dateWords(time, now)}.`,
  detail: 'No file differs, so there is nothing to restore.',
});

// ---------- where a backup can go

const shown = names => names.length > 4 ? `${names.slice(0, 4).map(isolate).join(', ')} and ${names.length - 4} more` : names.map(isolate).join(', ');

/** Nothing at all, or only what taking the lock and starting the service leave behind (empty folders, the lock itself). */
async function isEmpty(path) {
  for (const name of await readdir(path)) {
    if (name !== '.opendoc') return false;
    const walk = async folder => {
      for (const entry of await readdir(folder, { withFileTypes: true })) if (entry.name !== 'update.lock' && (!entry.isDirectory() || !(await walk(join(folder, entry.name))))) return false;
      return true;
    };
    if (!(await walk(join(path, name)))) return false;
  }
  return true;
}

const ownDocuments = async root => (await readdir(join(root, 'documents')).catch(() => [])).filter(id => !id.startsWith('.') && !id.startsWith('welcome'));

/**
 * What is where the backup would go. `state`: `gone`, `empty`, `workspace` (the one the backup came from), `newer` (it, but on a
 * newer OpenDoc or format than the app, which is never written over) or `other` (refuse; `message` says what is there).
 */
export async function inspectTarget(path, { manifest, backupRoot, appVersion, workspaceFormat }) {
  let info;
  try { info = await lstat(path); } catch (error) { if (error.code === 'ENOENT') return { state: 'gone' }; return { state: 'other', message: `The folder ${path} cannot be read (${error.message}).` }; }
  const root = await realpath(path).catch(() => null);
  if (!root || !(info.isDirectory() || (info.isSymbolicLink() && (await lstat(root)).isDirectory()))) return { state: 'other', message: `${path} is a file or a broken link, not a folder.` };
  let names;
  try { names = await readdir(root); } catch (error) { return { state: 'other', message: `The folder ${path} cannot be read (${error.message}).` }; }
  if (await isEmpty(root)) return { state: 'empty', root };
  const marker = await readMarker(root);
  const loaded = await readManifest(root).catch(() => null);
  const pin = loaded ? readPin(loaded.manifest) : null;
  if (marker.state === 'none' && !pin?.ok) {
    const files = names.filter(name => !isMetadata(name)).sort();
    return { state: 'other', message: `${path} is not an OpenDoc workspace now. It holds ${files.length ? shown(files) : 'only version control or sync data'}.` };
  }
  if (pin?.code === 'headless') return { state: 'other', message: `${path} now holds a workspace of the headless edition of OpenDoc.` };
  const id = await readWorkspaceId(root);
  const both = Boolean(id && manifest.workspaceId);
  let other = both && id !== manifest.workspaceId;
  // No id on one side (the folder was made again, or the backup is older): another workspace when it and the backup share none of
  // the documents someone made. An older copy of changed files holds too few documents to tell from.
  if (!both && backupRoot && (manifest.workspaceId || manifest.scope !== 'changed-files')) {
    const [here, there] = [await ownDocuments(root), await ownDocuments(backupRoot)];
    other = here.length > 0 && there.length > 0 && !here.some(document => there.includes(document));
  }
  if (other) {
    const documents = await ownDocuments(root);
    return { state: 'other', message: `${path} now holds another OpenDoc workspace${documents.length ? `, with ${shown(documents)}` : ''}.` };
  }
  const newerFormat = marker.state === 'ok' && marker.marker.formatVersion > workspaceFormat;
  if (newerFormat || (pin?.ok && decideVersion(pin.version, appVersion).kind === 'readonly')) {
    return { state: 'newer', root, message: `The workspace is on a newer OpenDoc than this app, so nothing is written to it. Update the app, then restore.` };
  }
  return { state: 'workspace', root };
}

// ---------- the act

/**
 * Whose exports a document lists is kept in `.opendoc` (src/server/exports.ts), which no backup holds. When a document goes, its
 * exports get a mark: its entry in Trash, or for one removed by hand, when the next one with its ID is made, one that no entry has.
 * After a restore a document lists those of the one the backup holds: what was there before the backup and not marked by then, and
 * what was made since by the one that was the first to go. A later one's are marked now.
 */
async function showExportsAgain(root, since) {
  const exports = join(root, '.opendoc', 'exports'), trash = join(root, '.opendoc', 'trash'), backup = Date.parse(since);
  // Never through a link: these come with the folder.
  const is = (path, kind) => lstat(path).then(info => info[kind](), () => false);
  for (const folder of [dirname(exports), exports]) if (!await is(folder, 'isDirectory')) return;
  const trashed = new Map();
  for (const entry of await is(trash, 'isDirectory') ? await readdir(trash) : []) {
    const file = join(trash, entry, 'receipt.json');
    const gone = await is(dirname(file), 'isDirectory') && await is(file, 'isFile') ? await json(file) : null;
    if (gone) trashed.set(entry, { id: gone.id, at: Date.parse(gone.deletedAt) });
  }
  const first = new Map();
  const wentAt = (mark, id, at) => { if (at > backup && !(first.get(id)?.at <= at)) first.set(id, { mark, at }); };
  for (const [entry, { id, at }] of trashed) wentAt(entry, id, at);
  const records = [];
  for (const name of await readdir(exports)) {
    const file = join(exports, name);
    const record = /^[0-9a-f-]{36}\.json$/.test(name) && await is(file, 'isFile') ? await json(file) : null;
    if (!record || !await is(join(root, 'documents', String(record.documentId)), 'isDirectory')) continue;
    const marked = record.trash && (trashed.get(record.trash)?.at ?? (await lstat(file)).mtimeMs);
    if (marked && !trashed.has(record.trash)) wentAt(record.trash, record.documentId, marked);
    records.push({ file, record, marked });
  }
  for (const { file, record, marked } of records) {
    const gone = first.get(record.documentId), made = Date.parse(record.createdAt);
    const its = !marked ? !(made > gone?.at) : made <= backup ? marked > backup : record.trash === gone?.mark;
    if (its === !marked) continue;
    await putText(file, JSON.stringify({ ...record, trash: its ? undefined : randomUUID() }));
  }
}

/**
 * Put the backup back into `root`: the files, the workspace format the backup had, and the record. It is all or nothing
 * (backup.mjs's journal). `fresh`: the folder was gone or empty, so the marker is made as for a workspace opened for the
 * first time, and the safety copy, which holds nothing, is not kept.
 * @returns { before: { name, directory } | null, kept, version, record }
 */
export async function restoreWorkspace({ root, dataDir, name, workspaceFormat, fresh = false, now = new Date(), free, step, agreed }) {
  const manifest = await backupManifest(dataDir, name);
  const version = manifest?.version ?? manifest?.from ?? null;
  let record;
  const restored = await restoreBackup({
    root, dataDir, name, now, free, step, agreed,
    state: {
      paths: [markerPath, '.opendoc/restored.json', '.opendoc/workspace-id'],
      apply: async (before, kept) => {
        const marker = await readMarker(root);
        if (marker.state !== 'ok') await adoptWorkspace(root, { formatVersion: manifest.workspaceFormat ?? workspaceFormat, edition: 'normal' });
        else if (Number.isInteger(manifest.workspaceFormat)) await setFormatVersion(root, manifest.workspaceFormat);
        if (manifest.workspaceId && !(await readWorkspaceId(root))) await writeFile(join(root, '.opendoc', 'workspace-id'), `${manifest.workspaceId}\n`);
        record = { backup: name, version, time: manifest.time, at: now.toISOString(), before: fresh ? null : before.directory, kept, announced: false };
        await writeRecord(root, record);
      },
    },
  });
  await clearPending(root);
  await showExportsAgain(root, manifest.time).catch(() => {}); // A list is not worth failing a restore for.
  if (fresh) await rm(restored.before.directory, { recursive: true, force: true });
  return { before: fresh ? null : restored.before, kept: restored.kept, version, record };
}

/** What is said once the restored workspace is open (or about to be). `show` is the folder of the copy of the earlier files. */
export function restoredNote(record, { root, readOnly, now }) {
  const kept = record.kept?.length ? ` Folders the backup does not have were left in place because they still hold other files (version control or sync data, or files added since): ${record.kept.join(', ')}.` : '';
  return {
    title: 'Backup restored',
    message: readOnly ? restoredBackupMessage(record.version) : `"${isolate(basename(root))}" is as it was on ${dateWords(record.time, now)}.`,
    detail: record.before
      ? `The files that were in the workspace just before are in ${record.before}.\n\nThat copy is a backup too: to undo this restore, restore it from Workspace Backups… in the File menu.${kept}`
      : record.before === null ? `The folder was made again from the backup.${kept}` : kept.trim(),
    show: record.before || undefined,
  };
}

// ---------- a restore that the app did not live to finish

const runningFile = dataDir => join(backupsDirectory(dataDir), '.restoring.json');

/** Say, in the app's own data, that a restore is under way, so the next start can say what became of it. */
export async function markRunning(dataDir, info) {
  await mkdir(backupsDirectory(dataDir), { recursive: true, mode: 0o700 });
  await putText(runningFile(dataDir), `${JSON.stringify({ ...info, pid: process.pid })}\n`);
}
export const clearRunning = dataDir => rm(runningFile(dataDir), { force: true });

/**
 * At launch: a restore was under way when the app stopped. Its lock is ours to clear (it names the dead process), an unfinished
 * restore is undone, and the answer says which of the two the workspace is. Null when there is nothing to say.
 * `during(run)` runs the undoing, for a caller that shows meanwhile what is going on.
 */
export async function settleInterrupted(dataDir, during = run => run()) {
  const running = await json(runningFile(dataDir));
  if (!running || typeof running.root !== 'string') return null;
  const { root } = running;
  const about = `the restore of "${isolate(basename(root))}" from the backup of ${dateWords(running.time)}`;
  if (!(await lstat(root).catch(() => null))) { await clearRunning(dataDir); return { root, message: `The app stopped during ${about}.`, detail: 'The folder is not there, so nothing was restored. Restore it again from Workspace Backups… in the File menu.' }; }
  let lock;
  try {
    const held = await json(join(root, '.opendoc', 'update.lock'));
    if (held?.pid === running.pid && running.pid !== process.pid) await clearStaleWorkspaceLock(root);
    lock = await acquireWorkspaceLock(root);
  } catch { return null; } // Someone else is working there: opening the workspace says so, and recovers then.
  try {
    let message; let detail;
    const undone = await during(() => recoverRestore({ root, dataDir }));
    if (undone) [message, detail] = [`The app stopped during ${about}, and has undone it.`, `The workspace is as it was before the restore began. Restore it again from Workspace Backups… in the File menu.${undone.kept ? `\n\nFiles that were changed after the app stopped were kept first: they are a backup in the same list, and in ${undone.kept}.` : ''}`];
    else if ((await readRestored(root))?.at === running.at) [message, detail] = [`The app stopped just after ${about} finished.`, 'The workspace is restored. The copy of the earlier files is in Workspace Backups.'];
    else [message, detail] = [`The app stopped before ${about} changed anything.`, 'The workspace is as it was.'];
    await clearRunning(dataDir);
    return { root, message, detail };
  } catch (error) {
    await clearRunning(dataDir); // Opening the workspace shows the same failure, with "Open anyway".
    return { root, message: `The app stopped during ${about}, and could not undo it.`, detail: error.message };
  } finally {
    await lock.release().catch(() => {});
    await rmdir(join(root, '.opendoc')).catch(() => {});
  }
}
