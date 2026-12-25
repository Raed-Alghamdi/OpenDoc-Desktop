import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { resolve } from 'node:path';
import { createOpenDocService } from '../src/server/service';
import { Workspace } from '../src/server/workspace';
import type { DocumentSummary } from '../src/shared/types';
import { fixture, settled, source, until } from './helpers';

// Codex rewrites a file by deleting it and adding it again as two edits, with the time it takes to think of the new text in
// between: twenty seconds for two pages. The document must not leave the library meanwhile, or whatever hangs on it goes
// with it: the reader's page and unsent comment, the waiting card, and the notice that the work is done.

test('a document whose file is deleted and added again stays listed, with its last render and its reader', async () => {
  const f = await fixture(); const w = new Workspace(f.root);
  try {
    await w.refresh(); await settled(w);
    await w.setContext({ documentId: 'proof', blockId: 'target', page: 1 });
    const state = w.states.get('proof')!, first = state.artifact!, revision = state.revision;
    await rm(f.entry);
    w.noteChange(f.entry); await w.flushChanges();
    assert.equal(w.states.get('proof'), state, 'it is the same document, not a new one');
    assert.equal(state.status, 'rendering');
    assert.ok(state.revision > revision, 'nothing can be exported as if it were current');
    assert.equal(state.artifact, first, 'the reader keeps the pages it shows');
    assert.ok(w.output('proof', first.hash), 'and their file');
    assert.equal(w.context.documentId, 'proof');
    // Other files of the document and other looks at the library change nothing: there is nothing to render yet.
    w.noteChange(resolve(f.root, 'documents/proof/theme.tsx')); await w.flushChanges(); await w.refresh(); await w.refreshProjects();
    assert.equal(state.status, 'rendering'); assert.equal(state.error, undefined);
    await writeFile(f.entry, source().replace('Proof document', 'Written again'));
    w.noteChange(f.entry); await w.flushChanges(); await settled(w);
    assert.equal(w.states.get('proof'), state);
    assert.equal(state.status, 'ready'); assert.equal(state.artifact!.meta.title, 'Written again');
  } finally { await w.close(); await f.cleanup(); }
});

test('a slow look at the folder does not take a document for missing that a newer look has found again', async () => {
  const f = await fixture(); const w = new Workspace(f.root); const { access } = fs;
  const restore = () => { fs.access = access; syncBuiltinESMExports(); };
  try {
    await w.refresh(); await settled(w);
    await rm(f.entry);
    let saw = () => {}, goOn = () => {};
    const seen = new Promise<void>(accept => { saw = accept; }), gate = new Promise<void>(accept => { goOn = accept; });
    fs.access = async (path, mode) => { restore(); try { await access(path, mode); } catch (error) { saw(); await gate; throw error; } };
    syncBuiltinESMExports();
    const older = w.refreshProjects();
    await seen;
    await writeFile(f.entry, source().replace('Proof document', 'Written again'));
    w.noteChange(f.entry); const newer = w.flushChanges();
    await Promise.race([newer, new Promise(done => setTimeout(done, 300))]);
    goOn(); await Promise.all([older, newer]);
    const state = w.states.get('proof')!;
    await until(() => state.status === 'ready' && state.artifact!.meta.title === 'Written again', 10_000);
  } finally { restore(); await w.close(); await f.cleanup(); }
});

test('a deleted document leaves at once, and one whose file never comes back leaves by itself', async () => {
  const f = await fixture(); const w = new Workspace(f.root, 30_000, 700);
  try {
    // A folder that has never had an index.tsx is no document.
    await mkdir(resolve(f.root, 'documents/notes')); await writeFile(resolve(f.root, 'documents/notes/list.txt'), 'x');
    await w.refresh(); await settled(w);
    assert.deepEqual([...w.states.keys()], ['proof']);
    const text = await readFile(f.entry, 'utf8');
    await rm(f.entry);
    await w.refresh();
    assert.equal(w.states.size, 1);
    let told = 0; w.on('change', () => { told++; });
    await until(() => w.states.size === 0, 5_000);
    await until(() => told > 0, 1_000);
    // It comes back as any new document does, and the next rewrite has its own time.
    await writeFile(f.entry, text);
    await w.refresh(); await settled(w);
    assert.equal(w.states.get('proof')!.status, 'ready');
    await rm(f.entry); await w.refresh();
    assert.equal(w.states.size, 1);
    await rm(resolve(f.root, 'documents/proof'), { recursive: true });
    await w.refresh();
    assert.equal(w.states.size, 0);
    assert.equal(w.context.documentId, null);
  } finally { await w.close(); await f.cleanup(); }
});

test('the service keeps its place in the library through a rewrite on disk, and lets go of a deleted folder', async () => {
  const f = await fixture();
  // Every other file of the document is from last year.
  const old = new Date(Date.now() - 300 * 86_400_000);
  await writeFile(resolve(f.root, 'documents/proof/notes.txt'), 'x'); await utimes(resolve(f.root, 'documents/proof/notes.txt'), old, old);
  const service = await createOpenDocService({ root: f.root, production: false, client: (_req, res) => { res.end(); } });
  const get = async (path: string) => {
    let status = 0, text = '';
    const res = { writeHead(code: number) { status = code; return res; }, setHeader() { return res; }, end(value?: string | Buffer) { text = value?.toString() ?? ''; return res; } };
    await service.handle({ method: 'GET', url: path, headers: { host: '127.0.0.1', 'x-opendoc-token': service.token } } as never, res as never);
    return { status, value: JSON.parse(text) };
  };
  const listed = async () => (await get('/api/documents?view=summary')).value as (DocumentSummary & { updatedAt?: string })[];
  try {
    await until(async () => (await listed())[0]?.status === 'ready');
    const [before] = await listed();
    await rm(f.entry);
    await until(async () => (await listed())[0]?.status === 'rendering');
    // Longer than the watcher needs to report it and the service to look again.
    for (const end = Date.now() + 1_500; Date.now() < end; await new Promise(done => setTimeout(done, 100))) {
      const now = await listed();
      assert.deepEqual(now.map(document => [document.id, document.status, document.artifact?.hash]), [['proof', 'rendering', before.artifact!.hash]]);
      assert.ok(Date.parse(now[0].updatedAt!) >= Date.parse(before.updatedAt!), 'its last edit is the delete, not the oldest file that is left');
    }
    assert.equal((await get('/api/documents/proof')).status, 200);
    await writeFile(f.entry, source().replace('Proof document', 'Written again'));
    await until(async () => { const [now] = await listed(); return now.status === 'ready' && now.artifact?.meta.title === 'Written again'; });
    // From `mtimeMs`, as the service does: Node rounds `mtime` to the next millisecond, which gives another time in half of all cases.
    assert.equal((await listed())[0].updatedAt, new Date((await stat(f.entry)).mtimeMs).toISOString());
    await rename(resolve(f.root, 'documents/proof'), resolve(f.root, 'gone'));
    await until(async () => !(await listed()).length, 5_000);
    assert.equal((await get('/api/documents/proof')).status, 404);
    // Deleted file by file, its version history last, as a file manager does it.
    await rename(resolve(f.root, 'gone'), resolve(f.root, 'documents/proof'));
    await until(async () => (await listed())[0]?.status === 'ready');
    await rm(f.entry);
    await new Promise(done => setTimeout(done, 700));
    assert.equal((await listed()).length, 1);
    await rm(resolve(f.root, 'documents/proof'), { recursive: true });
    await until(async () => !(await listed()).length, 5_000);
  } finally { await service.close(); await f.cleanup(); }
});
