import type { DocumentFormat } from '../shared/types';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile, copyFile, realpath, cp } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import ts from 'typescript';
import { atomicWrite } from './files';
import { validId } from './render';
import { documentDisplayName, ProjectError, requireProject, withProjects } from './projects';
import { statedTitle } from './document-listing';
import { ExportStore } from './exports';
import { historyFolder } from './history-paths';
import { formerDocument, noteOrigin } from './document-made';
import { forgetDocumentTags, readTagsFile, restoreDocumentTags } from './tags';
import type { FormerDocument } from '../shared/origin';
import type { DocumentStatus } from '../shared/tags';
import type { ProjectsManifest } from '../shared/projects';

/**
 * Tags follow a document through duplication and Trash, and its status through Trash; a copy is
 * new work and starts without a status. A tags file problem never blocks either.
 */
async function documentTags(root: string, id: string) {
  const manifest = await readTagsFile(root).catch(() => undefined);
  if (!manifest) return {};
  return { tags: Object.hasOwn(manifest.documents, id) ? manifest.documents[id] : undefined, status: Object.hasOwn(manifest.status, id) ? manifest.status[id] : undefined };
}
async function restoreTags(root: string, id: string, saved: { tags?: unknown; status?: unknown; version?: unknown }) {
  await restoreDocumentTags(root, id, saved).catch(() => {});
}

async function exists(path: string) {
  return lstat(path).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
}
async function localDirectory(path: string, create = false) {
  if (create) await mkdir(path, { recursive: true });
  const info = await exists(path);
  if (!info?.isDirectory() || info.isSymbolicLink()) throw new ProjectError('Document folders must be regular local directories.', 409);
  return path;
}
async function documentFolder(root: string, id: string) {
  if (!validId(id) || id.length > 80) throw new ProjectError('Invalid document ID.');
  const documents = await localDirectory(resolve(await realpath(root), 'documents'));
  const folder = resolve(documents, id);
  if (!await exists(folder)) throw new ProjectError('This document no longer exists.', 404);
  await localDirectory(folder);
  const entry = await exists(resolve(folder, 'index.tsx'));
  if (!entry?.isFile() || entry.isSymbolicLink()) throw new ProjectError('The document needs a regular index.tsx file.', 409);
  return folder;
}
async function trashFolder(root: string) {
  const runtime = await localDirectory(resolve(await realpath(root), '.opendoc'));
  return localDirectory(resolve(runtime, 'trash'), true);
}

export async function renameDocument(root: string, id: string, input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => key !== 'name')) throw new ProjectError('Provide a document name.');
  const name = documentDisplayName((input as { name?: unknown }).name);
  return withProjects(root, async (manifest, save) => {
    await documentFolder(root, id);
    (manifest.names ??= {})[id] = name;
    await save(); return { id, name };
  });
}

/** Rebind local source paths, without replacing words in authored prose or stable block IDs. */
function rebaseSource(text: string, file: string, root: string, from: string, to: string) {
  const prefixes = [[`documents/${from}/`, `documents/${to}/`], [`${resolve(root, 'documents', from)}/`, `${resolve(root, 'documents', to)}/`]];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, extname(file) === '.json' ? ts.ScriptKind.JSON : extname(file) === '.tsx' ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const changes: { start: number; end: number; value: string }[] = [];
  function visit(node: ts.Node) {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const match = prefixes.find(([prefix]) => node.text.startsWith(prefix));
      if (match) changes.push({ start: node.getStart(source), end: node.end, value: JSON.stringify(match[1] + node.text.slice(match[0].length)) });
      // Supplied layout starters bind provenance and media through this instance constant.
      else if (node.text === from && ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name) && node.parent.name.text === 'documentId') changes.push({ start: node.getStart(source), end: node.end, value: JSON.stringify(to) });
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  for (const change of changes.sort((a, b) => b.start - a.start)) text = text.slice(0, change.start) + change.value + text.slice(change.end);
  return text;
}
const rebasable = /\.(?:tsx?|jsx?|mjs|json)$/;
async function copyDocumentTree(source: string, destination: string, root: string, from: string, to: string, action = 'duplicating') {
  await mkdir(destination);
  for (const entry of await readdir(source, { withFileTypes: true })) {
    // A copy starts its own history; earlier versions stay with the original.
    if (entry.name === historyFolder) continue;
    const input = resolve(source, entry.name), output = resolve(destination, entry.name);
    if (entry.isDirectory()) await copyDocumentTree(input, output, root, from, to, action);
    else if (entry.isFile()) {
      if (rebasable.test(entry.name)) await writeFile(output, rebaseSource(await readFile(input, 'utf8'), entry.name, root, from, to), { flag: 'wx' });
      else await copyFile(input, output);
    } else throw new ProjectError(`This document contains a link or special file. Replace it with a local file before ${action}.`, 409);
  }
}

/**
 * The history of a document restored under another ID. Each version names its document, and its stored sources hold the
 * old folder's paths: both are rewritten, so restoring an earlier version never points back at whoever has the old ID now.
 * A version or file that cannot be read is left as it is.
 */
async function rebaseHistory(history: string, root: string, from: string, to: string) {
  const names = await readdir(resolve(history, 'versions')).catch(() => []);
  for (const name of names.filter(name => name.endsWith('.json'))) {
    const file = resolve(history, 'versions', name);
    try {
      const record = JSON.parse(await readFile(file, 'utf8'));
      if (record.documentId !== from) continue;
      record.documentId = to;
      for (const [path, stored] of Object.entries(record.files as Record<string, { hash: string; size: number }>)) {
        if (!rebasable.test(path) || !/^[a-f0-9]{64}$/.test(stored.hash)) continue;
        const blob = await readFile(resolve(history, 'blobs', `${stored.hash}.gz`)).catch(() => null);
        if (!blob) continue;
        const text = gunzipSync(blob).toString('utf8'), next = rebaseSource(text, path, root, from, to);
        if (next === text) continue;
        const bytes = Buffer.from(next, 'utf8'), hash = createHash('sha256').update(bytes).digest('hex');
        await atomicWrite(resolve(history, 'blobs', `${hash}.gz`), gzipSync(bytes, { level: 9 }));
        record.files[path] = { hash, size: bytes.length };
      }
      await atomicWrite(file, `${JSON.stringify(record, null, 2)}\n`);
    } catch { continue; }
  }
}

/** A folder, or anything the manifest says about this ID: a new document must not take it over. */
export async function idTaken(root: string, manifest: ProjectsManifest, id: string) {
  return Boolean(await exists(resolve(root, 'documents', id))) || [manifest.assignments, manifest.names, manifest.formats].some(map => map && Object.hasOwn(map, id));
}

/** The first of `id-2`, `id-3`, … that no document uses. */
export async function freeId(root: string, manifest: ProjectsManifest, id: string) {
  const stem = id.slice(0, 74).replace(/-$/, '');
  let suffix = 2;
  while (await idTaken(root, manifest, `${stem}-${suffix}`)) suffix++;
  return `${stem}-${suffix}`;
}

/**
 * Copy a document into a new folder. The copy keeps the original's project unless another is
 * chosen, and is named "Copy of …" unless a name is given. An explicit ID never replaces work.
 */
export async function duplicateDocument(root: string, id: string, title: string, options: { id?: string; name?: string; projectId?: string } = {}) {
  return withProjects(root, async (manifest, save) => {
    const source = await documentFolder(root, id);
    const project = requireProject(manifest, options.projectId ?? manifest.assignments[id]);
    const taken = (candidate: string) => idTaken(root, manifest, candidate);
    let copyId: string;
    if (options.id !== undefined) {
      if (!validId(options.id) || options.id.length > 80) throw new ProjectError('Use a document ID of 80 characters or fewer, with lowercase letters, numbers, and single hyphens.');
      if (await taken(options.id)) throw new ProjectError(`A document already uses the ID ${options.id}. Choose another ID.`, 409);
      copyId = options.id;
    } else {
      const stem = `${id.slice(0, 65).replace(/-$/, '')}-copy`;
      let suffix = 2;
      copyId = stem;
      while (await taken(copyId)) copyId = `${stem}-${suffix++}`;
    }
    const staging = resolve(root, 'documents', `.copy-${randomUUID()}`);
    const name = options.name !== undefined ? documentDisplayName(options.name) : documentDisplayName(`Copy of ${((manifest.names && Object.hasOwn(manifest.names, id) ? manifest.names[id] : title)).replace(/[\r\n]/g, ' ').trim()}`.slice(0, 160));
    try {
      await copyDocumentTree(source, staging, root, id, copyId);
      manifest.assignments[copyId] = project.id;
      (manifest.names ??= {})[copyId] = name;
      if (manifest.formats && Object.hasOwn(manifest.formats, id)) manifest.formats[copyId] = manifest.formats[id];
      await save();
      await noteOrigin(root, copyId, staging);
      try { await rename(staging, resolve(root, 'documents', copyId)); }
      catch (error) { delete manifest.assignments[copyId]; delete manifest.names[copyId]; if (manifest.formats) delete manifest.formats[copyId]; await save(); throw error; }
      await forgetDocumentTags(root, copyId).catch(() => {});
      await new ExportStore(root).setAside(copyId, randomUUID()).catch(() => {});
      await restoreTags(root, copyId, { tags: (await documentTags(root, id)).tags, version: 2 });
      return { id: copyId, projectId: project.id, name };
    } finally { await rm(staging, { recursive: true, force: true }); }
  });
}

/**
 * `tagsVersion` 2 marks tags in the current model; earlier receipts hold version 1 tags. `name` is set only for a renamed
 * document; `title` and `projectName` are what Trash shows, and older receipts have neither. `former` tells its
 * folders from those of others with its ID (document-made.ts).
 */
interface TrashReceipt { format?: DocumentFormat; id: string; projectId: string | null; name?: string; title?: string; projectName?: string; tags?: string[]; status?: DocumentStatus; tagsVersion?: 2; former?: FormerDocument; deletedAt: string }
const receiptLimit = 16_384;
const oneLine = (text: unknown) => typeof text === 'string' ? text.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/gu, ' ').trim().slice(0, 160) || undefined : undefined;

/** @param title the title shown when it comes from a render; without it the one the source states is kept. */
export async function deleteDocument(root: string, id: string, title?: string) {
  return withProjects(root, async (manifest, save) => {
    const source = await documentFolder(root, id);
    const restoreId = randomUUID();
    const trash = resolve(await trashFolder(root), restoreId);
    await mkdir(trash);
    const { tags, status } = await documentTags(root, id);
    const stated = async () => statedTitle(source, await readFile(resolve(source, 'index.tsx'), 'utf8'));
    const shown = oneLine(manifest.names && Object.hasOwn(manifest.names, id) ? manifest.names[id] : title ?? await stated().catch(() => undefined));
    const projectName = oneLine(manifest.projects.find(project => project.id === manifest.assignments[id])?.name);
    const receipt: TrashReceipt = { id, title: shown, projectName, format: manifest.formats && Object.hasOwn(manifest.formats, id) ? manifest.formats[id] : 'document', projectId: Object.hasOwn(manifest.assignments, id) ? manifest.assignments[id] : null, name: manifest.names && Object.hasOwn(manifest.names, id) ? manifest.names[id] : undefined, ...(tags?.length ? { tags } : {}), ...(status ? { status } : {}), ...(tags?.length || status ? { tagsVersion: 2 as const } : {}), deletedAt: new Date().toISOString() };
    // Never so long that the document could not be restored.
    const full = JSON.stringify({ ...receipt, former: await formerDocument(root, id, trash) }, null, 2);
    await atomicWrite(resolve(trash, 'receipt.json'), Buffer.byteLength(full) < receiptLimit ? full : JSON.stringify(receipt, null, 2));
    await rename(source, resolve(trash, 'document'));
    delete manifest.assignments[id];
    if (manifest.names) delete manifest.names[id];
    if (manifest.formats) delete manifest.formats[id];
    try { await save(); }
    catch (error) { await rename(resolve(trash, 'document'), source); await rm(trash, { recursive: true, force: true }); throw error; }
    await noteOrigin(root, id);
    // Neither the list of exports nor the tags file ever blocks a delete.
    await new ExportStore(root).setAside(id, restoreId).catch(() => {});
    await forgetDocumentTags(root, id).catch(() => {});
    return { id, restoreId };
  });
}

const trashId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * A deleted document as listed from Trash; restore it with its restore ID. `problem` says what is damaged; an entry whose
 * record cannot be read has no ID.
 */
export interface TrashEntry { restoreId: string; id: string; name?: string; title?: string; format: DocumentFormat; projectId: string | null; projectName?: string; tags?: string[]; problem?: string; deletedAt: string }

async function readReceipt(folder: string): Promise<TrashReceipt | null> {
  const file = resolve(folder, 'receipt.json');
  const info = await exists(file);
  if (!info?.isFile() || info.isSymbolicLink() || info.size > receiptLimit) return null;
  try {
    const receipt = JSON.parse(await readFile(file, 'utf8')) as TrashReceipt;
    return receipt && typeof receipt.id === 'string' && validId(receipt.id) && typeof receipt.deletedAt === 'string' ? receipt : null;
  } catch { return null; }
}

async function damage(folder: string) {
  const document = await exists(resolve(folder, 'document'));
  if (!document?.isDirectory() || document.isSymbolicLink()) return 'Its files are missing.';
  const entry = await exists(resolve(folder, 'document', 'index.tsx'));
  return entry?.isFile() && !entry.isSymbolicLink() ? undefined : 'Its index.tsx file is missing.';
}

/** Documents in Trash, most recently deleted first. A damaged one is listed with its problem and never changed. */
export async function listTrash(root: string): Promise<TrashEntry[]> {
  const folder = resolve(await realpath(root), '.opendoc', 'trash');
  const entries = await readdir(folder, { withFileTypes: true }).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
  const listed: TrashEntry[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !trashId.test(entry.name)) continue;
    const kept = resolve(folder, entry.name);
    try {
      const receipt = await readReceipt(kept);
      if (!receipt) {
        listed.push({ restoreId: entry.name, id: '', format: 'document', projectId: null, problem: 'Its details can’t be read.', deletedAt: (await stat(kept)).mtime.toISOString() });
        continue;
      }
      const tags = Array.isArray(receipt.tags) ? receipt.tags.filter(tag => typeof tag === 'string') : [];
      // Files that cannot be looked at are damage too: the entry stays listed.
      const problem = await damage(kept).catch(() => 'Its files can’t be read.');
      listed.push({
        restoreId: entry.name, id: receipt.id, ...(typeof receipt.name === 'string' ? { name: receipt.name } : {}),
        ...(oneLine(receipt.title) ? { title: oneLine(receipt.title) } : {}),
        format: receipt.format === 'presentation' ? 'presentation' : 'document',
        projectId: typeof receipt.projectId === 'string' ? receipt.projectId : null,
        ...(oneLine(receipt.projectName) ? { projectName: oneLine(receipt.projectName) } : {}),
        ...(tags.length ? { tags } : {}), ...(problem ? { problem } : {}),
        // A date that is not one would break whatever formats it: the folder's own stands in.
        deletedAt: Number.isFinite(Date.parse(receipt.deletedAt)) ? receipt.deletedAt : (await stat(kept)).mtime.toISOString(),
      });
    } catch { continue; }
  }
  return listed.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt) || a.restoreId.localeCompare(b.restoreId));
}

/** Why a document cannot go back as it was. Another project (`projectId`) or a new ID (`newId`) answers it. */
export class RestoreBlocked extends ProjectError {
  constructor(public projectMissing: boolean, public idTaken: boolean, projectChosen = false) {
    const project = projectChosen ? 'This project no longer exists. Choose another project.' : 'The project this document was in no longer exists. Restore it to another project.';
    const id = 'A document already uses this ID. Restore with a new ID, or move the other document aside.';
    super([projectMissing ? project : '', idTaken ? id : ''].filter(Boolean).join(' '), idTaken ? 409 : 404);
  }
}

/**
 * `projectId` puts the document in that project, or in none with null; without it the document goes back where it was.
 * `newId` lets it take a free ID when another document has its own.
 */
export async function restoreDocument(root: string, restoreId: string, options: { projectId?: string | null; newId?: boolean } = {}) {
  if (!trashId.test(restoreId)) throw new ProjectError('Invalid deleted document.');
  return withProjects(root, async (manifest, save) => {
    const trash = resolve(await trashFolder(root), restoreId);
    if (!await exists(trash)) throw new ProjectError('This document has already been restored or is no longer in Trash.', 404);
    await localDirectory(trash);
    const receiptFile = resolve(trash, 'receipt.json');
    const info = await exists(receiptFile);
    if (!info?.isFile() || info.isSymbolicLink() || info.size > receiptLimit) throw new ProjectError('The deleted document record is invalid.', 409);
    const receipt = JSON.parse(await readFile(receiptFile, 'utf8')) as TrashReceipt;
    if (!receipt || typeof receipt.id !== 'string' || !validId(receipt.id) || receipt.id.length > 80 || (receipt.projectId !== null && typeof receipt.projectId !== 'string')) throw new ProjectError('The deleted document record is invalid.', 409);
    if (receipt.format !== undefined && receipt.format !== 'document' && receipt.format !== 'presentation') throw new ProjectError('The deleted document format is invalid.', 409);
    if (receipt.name !== undefined) documentDisplayName(receipt.name);
    const chosen = options.projectId;
    // An empty string is a mistake, such as an unset variable in a script: only null means no project.
    if (chosen !== undefined && chosen !== null && (typeof chosen !== 'string' || !chosen)) throw new ProjectError('Choose a project for the restored document.');
    const projectId = chosen === undefined ? receipt.projectId : chosen;
    const projectMissing = Boolean(projectId) && !manifest.projects.some(project => project.id === projectId);
    const documents = await localDirectory(resolve(root, 'documents'));
    const taken = await idTaken(root, manifest, receipt.id);
    if (projectMissing || (taken && !options.newId)) throw new RestoreBlocked(projectMissing, taken && !options.newId, chosen !== undefined);
    const id = taken ? await freeId(root, manifest, receipt.id) : receipt.id;
    const destination = resolve(documents, id);
    const kept = await localDirectory(resolve(trash, 'document'));
    // Under a new ID the folder is rebuilt beside the documents, and the copy in Trash stays untouched until it is in place.
    const staging = taken ? resolve(documents, `.restore-${randomUUID()}`) : undefined;
    const unassign = async () => {
      await noteOrigin(root, id);
      delete manifest.assignments[id];
      if (manifest.names) delete manifest.names[id];
      if (manifest.formats) delete manifest.formats[id];
      await save();
    };
    const putBack = () => staging ? rm(destination, { recursive: true, force: true }) : rename(destination, kept);
    try {
      if (staging) {
        await copyDocumentTree(kept, staging, root, receipt.id, id, 'restoring');
        const history = await exists(resolve(kept, historyFolder));
        if (history?.isDirectory()) {
          await cp(resolve(kept, historyFolder), resolve(staging, historyFolder), { recursive: true });
          await rebaseHistory(resolve(staging, historyFolder), root, receipt.id, id);
        }
      }
      if (projectId) manifest.assignments[id] = projectId;
      if (receipt.name !== undefined) (manifest.names ??= {})[id] = receipt.name;
      if (receipt.format !== undefined) (manifest.formats ??= {})[id] = receipt.format;
      await save();
      await noteOrigin(root, id, staging ?? kept, receipt.former ?? { id: receipt.id, until: Date.parse(receipt.deletedAt) });
      try { await rename(staging ?? kept, destination); }
      catch (error) { await unassign(); throw error; }
    } finally { if (staging) await rm(staging, { recursive: true, force: true }); }
    try {
      await restoreDocumentTags(root, id, { tags: receipt.tags, status: receipt.status, version: receipt.tagsVersion });
    } catch (error) {
      // Keep the receipt and document together until their metadata is restored too.
      await putBack();
      await unassign();
      throw error;
    }
    await rm(trash, { recursive: true, force: true });
    await new ExportStore(root).bringBack(restoreId, id).catch(() => {});
    return { id, projectId, name: receipt.name };
  });
}
