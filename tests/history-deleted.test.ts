import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { HistoryRecorder, HistoryStore } from '../src/server/history';
import { fixture, until } from './helpers';

// A version is recorded a moment after the last change, so the document may be deleted or moved to Trash while it is written. What is
// written then must not bring its folder back: the library would take that for a document being rewritten, and go on listing it.

const exists = (path: string) => stat(path).then(() => true, () => false);

test('a document deleted just before its version is written stays deleted', async () => {
  const f = await fixture();
  const document = resolve(f.root, 'documents/proof');
  try {
    const store = new HistoryStore(f.root);
    const versions = store.versions.bind(store);
    store.versions = async id => { const known = await versions(id); await rm(document, { recursive: true }); return known; }; // the last look at the folder
    assert.equal(await new HistoryRecorder(store).record('proof', 'external'), null);
    assert.equal(await exists(document), false);
  } finally { await f.cleanup(); }
});

test('a document moved to Trash while its version is being written leaves nothing in its old place', async () => {
  const f = await fixture();
  const document = resolve(f.root, 'documents/proof'), trash = resolve(f.root, 'in-trash');
  try {
    for (let index = 0; index < 400; index++) await writeFile(resolve(document, `data-${index}.json`), `{"row":${index}}\n`);
    const recorder = new HistoryRecorder(new HistoryStore(f.root));
    const recording = recorder.record('proof', 'external');
    await until(async () => (await readdir(resolve(document, '.history/blobs')).catch(() => [])).length > 3);
    await rename(document, trash);
    assert.equal(await recording, null);
    assert.equal(await exists(document), false);
    // Back from Trash, it gets the version it missed.
    await rename(trash, document);
    const version = await recorder.record('proof', 'external');
    assert.equal(Object.keys(version!.files).length, 401);
  } finally { await f.cleanup(); }
});
