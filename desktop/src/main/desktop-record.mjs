// .opendoc/desktop.json: { pid, startedAt, version, build, readOnly? }, present while the app has the
// workspace open. `readOnly: { reason, message }` is there only while the app has the workspace open read-only: the CLI reads it
// and refuses writes with that message, and it is gone with the record, or from the next record when the workspace is writable. A file whose pid is gone, or whose pid now belongs to another program, is stale.
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { processExists, runsSameProgram } from './process-info.mjs';

export const desktopRecordFile = root => resolve(root, '.opendoc/desktop.json');

export async function readDesktopRecord(root) {
  let text;
  try { text = await readFile(desktopRecordFile(root), 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  try {
    const value = JSON.parse(text);
    return value && Number.isSafeInteger(value.pid) ? value : { unreadable: true };
  } catch { return { unreadable: true }; }
}

export async function writeDesktopRecord(root, { version, build, readOnly = null }) {
  const file = desktopRecordFile(root);
  await mkdir(dirname(file)).catch(error => { if (error.code !== 'EEXIST') throw error; }); // not `recursive`: a folder that went away stays away
  const record = { pid: process.pid, startedAt: new Date().toISOString(), version, build, ...(readOnly ? { readOnly: { reason: readOnly.reason, message: readOnly.message } } : {}) };
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(record, null, 2) + '\n');
  await rename(temporary, file);
  return record;
}

/**
 * Remove the record only when it is ours: another app instance may own the workspace now, or this one opened it again (`own`, what
 * writeDesktopRecord returned, is one open's). False when there is no record, as when the folder went away with it.
 */
export async function removeDesktopRecord(root, own = { pid: process.pid }) {
  const record = await readDesktopRecord(root).catch(() => null);
  if (record?.pid === own.pid && (!own.startedAt || record.startedAt === own.startedAt)) await rm(desktopRecordFile(root), { force: true });
  return Boolean(record);
}

/** `none`, `live` (another opendoc-desktop has the workspace) or `stale` (a leftover to remove). */
export async function inspectDesktopRecord(root, { execPath = process.execPath } = {}) {
  const record = await readDesktopRecord(root);
  if (!record) return { state: 'none' };
  if (record.unreadable) return { state: 'stale', record };
  if (record.pid === process.pid) return { state: 'none', record };
  if (processExists(record.pid) && runsSameProgram(record.pid, execPath)) return { state: 'live', record };
  return { state: 'stale', record };
}

export async function clearStaleDesktopRecord(root) {
  const inspection = await inspectDesktopRecord(root);
  if (inspection.state === 'stale') await rm(desktopRecordFile(root), { force: true });
  return inspection.state;
}
