// Cursor and Copilot CLI: the plain skill copied into the one folder that app reads (`~/.cursor/skills/opendoc/`,
// `~/.copilot/skills/opendoc/`). No vendor command runs. The manifest keeps the files written (with their hashes) and the folders
// created, so undo removes exactly those and nothing a user added. What else is in the folder is the user's: it does not count, and an
// update takes it into the new folder.
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, rename, rm, rmdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { copyTree, exists, readTree } from './files.mjs';

const source = ctx => join(ctx.copyDirectory, 'skills', 'opendoc');
export const destination = (ctx, app = ctx.app) => join(ctx.home, ...app.skillFolder);

const inFolder = (folder, path) => join(folder, ...path.split('/'));
const lookAt = path => lstat(path).catch(error => { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null; throw error; });

/** What is at `path` against the file written with this hash: 'gone', 'same' or 'changed' (also when it is no plain file now). */
async function fileState(path, sha256) {
  const info = await lookAt(path);
  if (!info) return 'gone';
  return info.isFile() && createHash('sha256').update(await readFile(path)).digest('hex') === sha256 ? 'same' : 'changed';
}

/** Every one of `files` is in `folder`, unchanged. What else is there does not matter. */
async function holds(folder, files) {
  for (const file of files) if (await fileState(inFolder(folder, file.path), file.sha256).catch(() => 'changed') !== 'same') return false;
  return files.length > 0;
}

/**
 * Move what the app never wrote (not one of `ours`, not one of the new files) from the folder `old` into the folder `next`: files,
 * links and folders. `SKILL.md` is always the new one. `moved` collects what was moved, for moving it back. Throws on a name clash.
 */
async function carry(old, next, { ours, wanted, moved }, prefix = '') {
  for (const name of (await readdir(inFolder(old, prefix))).sort()) {
    const path = prefix ? `${prefix}/${name}` : name;
    const [from, to] = [inFolder(old, path), inFolder(next, path)];
    const [info, there] = [await lstat(from), await lookAt(to)];
    if (info.isDirectory() && (there?.isDirectory() || [...ours, ...wanted].some(file => file.startsWith(`${path}/`)))) { await carry(old, next, { ours, wanted, moved }, path); continue; }
    if (path === 'SKILL.md' || (ours.has(path) && !info.isDirectory())) continue;
    if (there) {
      if (info.isFile() && there.isFile() && (await readFile(from)).equals(await readFile(to))) continue;
      throw new Error(`the new skill has its own ${path}, and yours is in the way`);
    }
    await mkdir(dirname(to), { recursive: true });
    await rename(from, to);
    moved.push(path);
  }
}

/** Put the new folder `next` where `target` is, with the user's own entries in it. All or nothing: on a failure `target` is as it was. */
async function replaceFolder(target, next, files) {
  const old = `${target}.old-${process.pid}`;
  const moved = [];
  try {
    // A link put there instead of the folder is replaced as a link: nothing is taken out of what it leads to.
    if ((await lstat(target)).isDirectory()) await carry(target, next, { ...files, moved });
    await rename(target, old);
    await rename(next, target).catch(async error => { await rename(old, target); throw error; });
  } catch (error) {
    for (const path of moved.reverse()) await rename(inFolder(next, path), inFolder(target, path));
    await rm(next, { recursive: true, force: true });
    throw error;
  }
  await rm(old, { recursive: true, force: true });
}

/** The folders from the home folder down to `target` that do not exist yet, outermost first. */
async function missingFolders(home, target) {
  const missing = [];
  for (let folder = target; folder !== home && folder !== dirname(folder); folder = dirname(folder)) {
    if (!(await exists(folder))) missing.unshift(folder);
  }
  return missing;
}

export async function install(ctx) {
  const target = destination(ctx);
  const wanted = await readTree(source(ctx));
  const present = await exists(target);
  if (present && !ctx.wasConnected) {
    const same = await holds(target, wanted.files);
    return { ok: true, code: 'already-present', changed: false, summary: same ? `The OpenDoc skill is already in ${target}, put there by hand. It was left as it is.` : `A folder ${target} already exists and was not made by this app. It was left as it is.` };
  }

  const created = present ? [] : await missingFolders(ctx.home, target);
  const previous = ctx.record.files ?? [];
  ctx.record.destination = target;
  ctx.record.createdFolders = [...new Set([...(ctx.record.createdFolders ?? []), ...created.slice(0, -1)])];
  // An update saves nothing until it has worked: when it fails, the record and the folder are both as they were.
  if (!present) { ctx.record.files = []; await ctx.save(); }
  try {
    await mkdir(dirname(target), { recursive: true });
    // Written beside the target and moved into place, so a skill that is there is whole.
    const temporary = `${target}.tmp-${process.pid}`;
    await rm(temporary, { recursive: true, force: true });
    await copyTree(source(ctx), temporary);
    if (present) await replaceFolder(target, temporary, { ours: new Set(previous.map(file => file.path)), wanted: new Set(wanted.files.map(file => file.path)) });
    else await rename(temporary, target);
  } catch (error) {
    ctx.fail('Copy the skill', `${error.message}`);
    if (present) return { ok: false, code: 'failed', summary: `Could not update the OpenDoc skill in ${target}: ${error.message}. The folder was left as it was.` };
    return rollBack(ctx, { ok: false, code: 'failed', summary: `Could not copy the skill into ${target}: ${error.message}` });
  }
  ctx.record.files = wanted.files;
  await ctx.save();
  ctx.note('Copy the skill', `Wrote ${wanted.files.length} file(s) to ${target}.`);

  const check = await verify(ctx, ctx.record);
  if (!check.ok) return rollBack(ctx, { ok: false, code: 'verify-failed', summary: check.summary });
  return { ok: true, code: 'connected', changed: true, summary: `Copied the OpenDoc skill to ${target}.` };
}

async function rollBack(ctx, failure) {
  ctx.prefix = 'Undo: ';
  const undone = await uninstall(ctx, ctx.record);
  ctx.prefix = '';
  return { ...failure, leftBehind: !undone.ok, undone: undone.ok, summary: undone.ok ? `${failure.summary} What had been written was removed again.` : `${failure.summary} Removing what had been written also failed: ${undone.summary}` };
}

/** The files the record names are in the destination, unchanged. */
async function verify(ctx, record) {
  if (!(await exists(record.destination))) return { ok: false, missing: true, summary: `The skill folder ${record.destination} is not there.` };
  if (!(await holds(record.destination, record.files ?? []))) return { ok: false, summary: `The files in ${record.destination} are not the ones this app wrote.` };
  return { ok: true };
}

export async function uninstall(ctx, record) {
  const target = record.destination;
  if (!target) return { ok: true, code: 'disconnected', changed: false, summary: 'Nothing had been written.' };
  const modified = [];
  const extra = [];
  if (await exists(target)) {
    // Remove the files this app wrote, as long as they are still what it wrote. A file that changed since is kept and reported;
    // a file or a link this app never wrote is the user's and stays without a fuss.
    const ours = new Map((record.files ?? []).map(file => [file.path, file.sha256]));
    for (const [path, sha256] of ours) {
      const state = await fileState(inFolder(target, path), sha256).catch(() => 'changed');
      if (state === 'changed') modified.push(path);
      else if (state === 'same') await rm(inFolder(target, path), { force: true });
    }
    // Folders of this app's files that are now empty, deepest first, then the skill folder itself. An empty folder of the user's stays.
    const walk = async (folder, prefix) => {
      for (const entry of await readdir(folder, { withFileTypes: true })) {
        const path = `${prefix}${entry.name}`;
        if (entry.isDirectory()) await walk(join(folder, entry.name), `${path}/`);
        else if (!ours.has(path)) extra.push(path);
      }
      if ((await readdir(folder)).length) return;
      if (!prefix || [...ours.keys()].some(path => path.startsWith(prefix))) await rmdir(folder);
      else extra.push(prefix);
    };
    await walk(target, '').catch(() => {});
  }
  if (modified.length) {
    ctx.fail('Remove the skill', `Left in place because they changed after this app wrote them: ${modified.join(', ')}.`);
    return { ok: false, code: 'modified', leftBehind: true, summary: `Some files in ${target} were changed after this app wrote them and were left in place: ${modified.join(', ')}.` };
  }
  if (extra.length) ctx.note('Remove the skill', `Removed the files this app wrote from ${target}. Kept ${extra.join(', ')}, which this app did not write.`);
  else if (await exists(target)) return { ok: false, code: 'verify-failed', leftBehind: true, summary: `${target} could not be removed.` };
  else ctx.note('Remove the skill', `Removed ${target}.`);
  // Folders this app created on the way (`skills`, and the config folder when there was none), innermost first, only when empty.
  const removed = [];
  for (const folder of [...(record.createdFolders ?? [])].reverse()) {
    try { await rmdir(folder); removed.push(folder); } catch { /* not empty: the user put something there */ }
  }
  if (removed.length) ctx.note('Remove the folders this app created', `Removed ${removed.join(', ')}.`);
  return { ok: true, code: 'disconnected', changed: true, summary: `Removed the OpenDoc skill from ${target}.` };
}

export async function check(ctx) {
  const target = destination(ctx);
  if (!(await exists(target))) return { connected: false, summary: 'The OpenDoc skill is not in place.' };
  if (ctx.record) {
    const result = await verify(ctx, ctx.record);
    if (result.ok) return { connected: true, own: true, summary: `The skill is in ${target}.` };
    return { connected: false, own: true, summary: result.summary };
  }
  let wanted; // from the app itself: its copy is there only while something is connected
  try { wanted = await readTree(join(ctx.sourceDirectory, 'skills', 'opendoc')); } catch { return { connected: false, summary: `${target} exists but does not hold the OpenDoc skill.` }; }
  return await holds(target, wanted.files)
    ? { connected: true, own: false, summary: `The skill is in ${target}, put there by hand, not by this app.` }
    : { connected: false, own: false, summary: `${target} exists but holds something else.` };
}
