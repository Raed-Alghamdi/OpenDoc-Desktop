import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fixture, source, until } from './helpers';
import { deleteDocument, duplicateDocument, listTrash, renameDocument, restoreDocument, RestoreBlocked } from '../src/server/documents';
import { assignProject, createProject, deleteProject, readProjects } from '../src/server/projects';
import { readTags, setDocumentStatus, setItemTags } from '../src/server/tags';
import { createDocument } from '../src/server/create';
import { ExportStore } from '../src/server/exports';
import { HistoryStore } from '../src/server/history';
import { trashListing } from '../src/server/trash-http';
import { runDocumentsCli } from '../src/server/documents-cli';
import { prepareOpenDocService } from '../src/server/service';

const read = (root: string, path: string) => readFile(resolve(root, path), 'utf8');
const exists = (root: string, path: string) => read(root, path).then(() => true, () => false);

test('Trash keeps the title and project a document was shown with, and falls back for older records', async () => {
  const f = await fixture();
  try {
    const plain = await deleteDocument(f.root, 'proof');
    let [entry] = await listTrash(f.root);
    assert.equal(entry.title, 'Proof document', 'The title the source states.');
    assert.equal(entry.projectName, 'Test project');
    assert.equal(entry.name, undefined, 'A title is not a rename.');
    await restoreDocument(f.root, plain.restoreId);
    assert.equal((await readProjects(f.root)).names?.proof, undefined);

    const rendered = await deleteDocument(f.root, 'proof', 'A title only a render knows\n');
    assert.equal((await listTrash(f.root))[0].title, 'A title only a render knows');
    await restoreDocument(f.root, rendered.restoreId);
    await renameDocument(f.root, 'proof', { name: 'Board review' });
    const renamed = await deleteDocument(f.root, 'proof', 'Proof document');
    assert.equal((await listTrash(f.root))[0].title, 'Board review');

    const receipt = `.opendoc/trash/${renamed.restoreId}/receipt.json`;
    const { title: _title, projectName: _project, name: _name, ...older } = JSON.parse(await read(f.root, receipt));
    await writeFile(resolve(f.root, receipt), JSON.stringify(older));
    [entry] = await listTrash(f.root);
    assert.equal(entry.title, undefined);
    assert.equal(entry.id, 'proof');
  } finally { await f.cleanup(); }
});

test('a damaged entry is listed with its problem and the others still are', async () => {
  const f = await fixture();
  try {
    await mkdir(resolve(f.root, 'documents/other'));
    await writeFile(resolve(f.root, 'documents/other/index.tsx'), source());
    const good = await deleteDocument(f.root, 'proof');
    const broken = await deleteDocument(f.root, 'other');
    await rm(resolve(f.root, '.opendoc/trash', broken.restoreId, 'document/index.tsx'));
    const unreadable = '00000000-0000-4000-8000-000000000000';
    await mkdir(resolve(f.root, '.opendoc/trash', unreadable), { recursive: true });
    await writeFile(resolve(f.root, '.opendoc/trash', unreadable, 'receipt.json'), '{not json');
    const entries = await listTrash(f.root);
    assert.equal(entries.length, 3);
    const of = (restoreId: string) => entries.find(entry => entry.restoreId === restoreId)!;
    assert.equal(of(good.restoreId).problem, undefined);
    assert.equal(of(broken.restoreId).problem, 'Its index.tsx file is missing.');
    assert.equal(of(unreadable).problem, 'Its details can’t be read.');
    const receipt = resolve(f.root, '.opendoc/trash', good.restoreId, 'receipt.json');
    await writeFile(receipt, JSON.stringify({ ...JSON.parse(await readFile(receipt, 'utf8')), deletedAt: 'yesterday' }));
    const dated = (await listTrash(f.root)).find(entry => entry.restoreId === good.restoreId)!;
    assert.ok(Number.isFinite(Date.parse(dated.deletedAt)), 'The command line formats this date.');
    // Windows and root read a folder whatever its mode says.
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      const kept = resolve(f.root, '.opendoc/trash', good.restoreId, 'document');
      await chmod(kept, 0);
      const unread = (await listTrash(f.root)).find(entry => entry.restoreId === good.restoreId);
      await chmod(kept, 0o755);
      assert.equal(unread?.problem, 'Its files can’t be read.');
    }
    await rm(resolve(f.root, '.opendoc/trash', broken.restoreId, 'document'), { recursive: true });
    assert.equal((await listTrash(f.root)).find(entry => entry.restoreId === broken.restoreId)!.problem, 'Its files are missing.');
  } finally { await f.cleanup(); }
});

test('a document whose project is gone goes to another project, or none', async () => {
  const f = await fixture();
  try {
    await createProject(f.root, { id: 'temporary', name: 'Temporary' });
    await assignProject(f.root, 'proof', 'temporary');
    const removed = await deleteDocument(f.root, 'proof');
    await deleteProject(f.root, 'temporary');
    const [listed] = await trashListing(f.root);
    assert.equal(listed.projectMissing, true);
    assert.equal(listed.projectName, 'Temporary', 'The name it had, though the project is gone.');
    assert.equal(listed.idTaken, undefined);
    await assert.rejects(restoreDocument(f.root, removed.restoreId), (error: RestoreBlocked) => error.projectMissing && !error.idTaken && error.status === 404);
    await assert.rejects(restoreDocument(f.root, removed.restoreId, { projectId: 'also-gone' }), /Choose another project/);
    await assert.rejects(restoreDocument(f.root, removed.restoreId, { projectId: '' }), /Choose a project/);
    assert.equal(await exists(f.root, 'documents/proof/index.tsx'), false);
    const restored = await restoreDocument(f.root, removed.restoreId, { projectId: null });
    assert.deepEqual([restored.id, restored.projectId], ['proof', null]);
    assert.equal(Object.hasOwn((await readProjects(f.root)).assignments, 'proof'), false);
    const again = await deleteDocument(f.root, 'proof');
    await restoreDocument(f.root, again.restoreId, { projectId: 'test-project' });
    assert.equal((await readProjects(f.root)).assignments.proof, 'test-project');
  } finally { await f.cleanup(); }
});

test('a document whose ID is taken comes back under a free one, with its history, comments, status and paths', async () => {
  const f = await fixture();
  try {
    await writeFile(f.entry, source().replace('export const meta', "const documentId='proof';\nexport const file='documents/proof/data.json';\nexport const meta"));
    await writeFile(resolve(f.root, 'documents/proof/comments.json'), '[]\n');
    await renameDocument(f.root, 'proof', { name: 'Kept' });
    await setDocumentStatus(f.root, 'proof', 'final');
    const history = new HistoryStore(f.root);
    await history.capture('proof', 'baseline');
    const removed = await deleteDocument(f.root, 'proof');
    await mkdir(resolve(f.root, 'documents/proof'));
    await writeFile(f.entry, 'The new one');
    await mkdir(resolve(f.root, 'documents/proof-2'));

    const [listed] = await trashListing(f.root);
    assert.deepEqual([listed.idTaken, listed.freeId], [true, 'proof-3']);
    await assert.rejects(restoreDocument(f.root, removed.restoreId), (error: RestoreBlocked) => error.idTaken && !error.projectMissing && error.status === 409);
    const restored = await restoreDocument(f.root, removed.restoreId, { newId: true });
    assert.deepEqual([restored.id, restored.projectId, restored.name], ['proof-3', 'test-project', 'Kept']);
    assert.equal(await read(f.root, 'documents/proof/index.tsx'), 'The new one');
    const entry = await read(f.root, 'documents/proof-3/index.tsx');
    assert.match(entry, /documentId="proof-3"/);
    assert.match(entry, /documents\/proof-3\/data\.json/);
    assert.equal(await read(f.root, 'documents/proof-3/comments.json'), '[]\n');
    assert.equal((await readTags(f.root)).status['proof-3'], 'final');
    const [version] = await history.versions('proof-3');
    assert.ok(version, 'The earlier version is still in its history.');
    assert.match((await history.versionFiles('proof-3', version)).get('index.tsx')!, /documents\/proof-3\/data\.json/);
    assert.equal((await history.capture('proof-3', 'external')).version, null, 'The latest version is the restored source.');
    assert.deepEqual(await listTrash(f.root), []);
    assert.deepEqual((await readdir(resolve(f.root, 'documents'))).sort(), ['proof', 'proof-2', 'proof-3']);
  } finally { await f.cleanup(); }
});

test('saved exports go to Trash and back with their document, and never to the next one with its ID', async () => {
  const f = await fixture();
  try {
    const exports = new ExportStore(f.root);
    const save = (documentId: string, name: string) => exports.save({ id: randomUUID(), documentId, hash: 'a', filename: name }, async () => ({ bytes: Buffer.from(`%PDF-1.7 ${name}`), isCurrent: () => true }));
    const names = async (id: string) => (await exports.list(id)).map(entry => `${entry.filename}${entry.available ? '' : ' (gone)'}`).sort();
    await deleteDocument(f.root, 'proof').then(deleted => restoreDocument(f.root, deleted.restoreId));
    assert.equal(await exists(f.root, 'output'), false, 'Without an export nothing is made for one.');
    await save('proof', 'Board letter');
    await writeFile(resolve(f.root, 'output/proof.pdf'), '%PDF-1.7 from the command'); // As the command writes it, and nobody has looked at the list since.

    const first = await deleteDocument(f.root, 'proof');
    await mkdir(resolve(f.root, 'documents/proof'));
    await writeFile(resolve(f.root, 'documents/proof/index.tsx'), source());
    assert.deepEqual(await names('proof'), [], 'Another document has the ID now, and has exported nothing.');
    await save('proof', 'Another letter');
    assert.deepEqual((await readdir(resolve(f.root, 'output'))).sort(), ['Another letter.pdf', 'Board letter.pdf', 'proof.pdf'], 'The files stay where they are.');

    const second = await restoreDocument(f.root, first.restoreId, { newId: true });
    assert.equal(second.id, 'proof-2');
    assert.deepEqual(await names('proof-2'), ['Board letter.pdf', 'proof.pdf']);
    assert.deepEqual(await names('proof'), ['Another letter.pdf']);
    assert.equal('trash' in (await exports.list('proof-2'))[0], false, 'The mark is the store’s own.');

    const undone = await deleteDocument(f.root, 'proof-2');
    assert.deepEqual(await names('proof-2'), []);
    await restoreDocument(f.root, undone.restoreId);
    assert.deepEqual(await names('proof-2'), ['Board letter.pdf', 'proof.pdf'], 'Undo.');
  } finally { await f.cleanup(); }
});

test('a new document and a copy list none of the exports of one whose folder was removed by hand', async () => {
  const f = await fixture();
  // Reached through a link, as a Mac's temporary folders are: the exports know the workspace by the path it was opened with.
  const root = `${f.root}-link`; await symlink(f.root, root);
  try {
    const exports = new ExportStore(root);
    const save = (documentId: string) => exports.save({ id: randomUUID(), documentId, hash: 'a', filename: documentId }, async () => ({ bytes: Buffer.from('%PDF-1.7 old'), isCurrent: () => true }));
    for (const id of ['report', 'proof-copy']) await save(id);
    await writeFile(resolve(root, 'output/memo.pdf'), '%PDF-1.7 from the command');

    for (const id of ['report', 'memo']) {
      await createDocument(root, { title: 'New', id, projectId: 'test-project' });
      assert.deepEqual(await exports.list(id), [], id);
    }
    const copy = await duplicateDocument(root, 'proof', 'Proof document');
    assert.equal(copy.id, 'proof-copy');
    assert.deepEqual(await exports.list(copy.id), []);
    assert.ok((await readdir(resolve(root, 'output'))).includes('memo.pdf'), 'The files stay where they are.');
    assert.equal((await readdir(resolve(root, 'output'))).filter(name => name.endsWith('.pdf')).length, 3);
  } finally { await rm(root); await f.cleanup(); }
});

test('a new document never shows the name given to one whose folder was removed by hand', async () => {
  const f = await fixture();
  try {
    await renameDocument(f.root, 'proof', { name: 'The first contract' });
    await rm(resolve(f.root, 'documents/proof'), { recursive: true });
    await createDocument(f.root, { title: 'The second contract', id: 'proof', projectId: 'test-project' });
    assert.equal((await readProjects(f.root)).names?.proof, undefined);
  } finally { await f.cleanup(); }
});

test('documents restore takes --project and --new-id', async t => {
  const f = await fixture();
  const lines: string[] = [];
  t.mock.method(console, 'log', (line: string) => { lines.push(line); });
  const run = async (...args: string[]) => { lines.length = 0; await runDocumentsCli([...args, '--json'], f.root); return JSON.parse(lines[0]); };
  try {
    await createProject(f.root, { id: 'temporary', name: 'Temporary' });
    await assignProject(f.root, 'proof', 'temporary');
    await run('delete', 'proof');
    await deleteProject(f.root, 'temporary');
    await mkdir(resolve(f.root, 'documents/proof'));
    await assert.rejects(run('restore', 'proof'), /project .* no longer exists|already uses/);
    assert.deepEqual(await run('restore', 'proof', '--project', 'none', '--new-id'), { id: 'proof-2', projectId: null });
    await assert.rejects(run('rename', 'proof-2', 'X', '--new-id'), /restore only/);
  } finally { await f.cleanup(); }
});

test('the Trash routes list, say what is in the way, and restore with the chosen project', { timeout: 120_000 }, async () => {
  const f = await fixture();
  const client = (_req: IncomingMessage, res: ServerResponse) => { res.end('client'); };
  const prepared = await prepareOpenDocService({ root: f.root, production: false, client });
  await prepared.start();
  const { service } = prepared;
  const server = createServer((req, res) => { service.handle(req, res).catch(() => {}); });
  await new Promise<void>(accept => server.listen(0, '127.0.0.1', accept));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send = (path: string, method: string, body?: unknown) => fetch(`${origin}${path}`, { method, headers: { 'X-OpenDoc-Token': service.token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  try {
    await until(async () => (await fetch(`${origin}/api/documents/proof`).then(r => r.json())).status === 'ready');
    const { restoreId } = await (await send('/api/documents/proof', 'DELETE')).json();
    await mkdir(resolve(f.root, 'documents/proof'));
    const { entries } = await fetch(`${origin}/api/document-trash`).then(r => r.json());
    assert.deepEqual([entries[0].restoreId, entries[0].title, entries[0].idTaken, entries[0].freeId], [restoreId, 'Proof document', true, 'proof-2']);
    const refused = await send(`/api/document-trash/${restoreId}/restore`, 'POST');
    assert.equal(refused.status, 409);
    assert.deepEqual(await refused.json().then(({ idTaken, projectMissing }) => ({ idTaken, projectMissing })), { idTaken: true, projectMissing: false });
    assert.equal((await send(`/api/document-trash/${restoreId}/restore`, 'POST', { id: 'mine' })).status, 400);
    const restored = await send(`/api/document-trash/${restoreId}/restore`, 'POST', { newId: true, projectId: null });
    assert.deepEqual(await restored.json(), { id: 'proof-2', projectId: null });
    await until(async () => (await fetch(`${origin}/api/documents/proof-2`).then(r => r.json())).status === 'ready');
    assert.equal((await fetch(`${origin}/api/document-trash`).then(r => r.json())).entries.length, 0);
  } finally {
    server.closeAllConnections(); server.close();
    await service.close(); await f.cleanup();
  }
});

test('a new document never takes over the tags or status of a deleted one that had its ID', async () => {
  const f = await fixture();
  try {
    await setDocumentStatus(f.root, 'proof', 'final');
    await setItemTags(f.root, 'document', 'proof', ['سري']);
    const removed = await deleteDocument(f.root, 'proof');
    assert.deepEqual((await readTags(f.root)).documents, {});
    assert.deepEqual((await readTags(f.root)).status, {});
    await createDocument(f.root, { id: 'proof', title: 'Another', projectId: 'test-project', starter: 'blank' });
    assert.equal((await readTags(f.root)).status.proof, undefined);
    assert.equal((await readTags(f.root)).documents.proof, undefined);

    // Removed by hand, so nothing told the tags file: creating under that ID clears it.
    await setDocumentStatus(f.root, 'proof', 'final');
    await rm(resolve(f.root, 'documents/proof'), { recursive: true });
    await createDocument(f.root, { id: 'proof', title: 'A third', projectId: 'test-project', starter: 'blank' });
    assert.equal((await readTags(f.root)).status.proof, undefined);

    await deleteDocument(f.root, 'proof');
    await restoreDocument(f.root, removed.restoreId);
    assert.equal((await readTags(f.root)).status.proof, 'final');
    assert.deepEqual((await readTags(f.root)).documents.proof, ['سري']);
  } finally { await f.cleanup(); }
});
