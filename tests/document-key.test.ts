// What the page keeps for a document belongs to that document, not to its ID, which a later document may get.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { adoptPlainKeys, documentKey } from '../src/app/documentKey';
import { claimFillingIn, isFillingIn, startFillingIn } from '../src/app/fillIn';
import { madeTime } from '../src/server/document-made';
import { Workspace } from '../src/server/workspace';
import { fixture, source } from './helpers';

test('the service says when a document’s folder was made: the same through Trash and back, another for a new folder', async () => {
  const f = await fixture(); const w = new Workspace(f.root);
  const folder = resolve(f.root, 'documents/proof'), aside = resolve(f.root, 'aside');
  const made = async () => { await w.discover(); return w.states.get('proof')?.made; };
  try {
    const first = await made();
    assert.ok(Number.isInteger(first));
    await rename(folder, aside);
    assert.equal(await made(), undefined);
    await rename(aside, folder);
    assert.equal(await made(), first);
    await rm(folder, { recursive: true });
    await new Promise(done => setTimeout(done, 20));
    await mkdir(folder); await writeFile(f.entry, source());
    // Without a look in between, as when both happen at once.
    assert.ok((await made())! > first!);
  } finally { await w.close(); await f.cleanup(); }
});

test('where the file system does not know the time, the key is the ID as before', () => {
  for (const unknown of [0, Number.NaN]) assert.equal(madeTime(unknown), undefined);
  assert.equal(documentKey({ id: 'document' }), 'document');
  assert.equal(documentKey({ id: 'document', made: madeTime(1234.6) }), 'document@1235');
});

test('what an earlier version kept under the ID goes to the document that has it, once', () => {
  const kept = new Map([['opendoc:text-draft:document', 'draft'], ['opendoc:comment-drafts:document', 'remark']]);
  const storage = () => ({ getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } });
  adoptPlainKeys('document', 'document', storage);
  assert.equal(kept.get('opendoc:text-draft:document'), 'draft');
  adoptPlainKeys('document', 'document@5', storage);
  adoptPlainKeys('document', 'document@9', storage);
  assert.deepEqual([...kept], [['opendoc:text-draft:document%405', 'draft'], ['opendoc:comment-drafts:document@5', 'remark']]);
});

test('“fill in”, noted by ID before the document is known, stays with the document that was opened', () => {
  startFillingIn('report');
  assert.equal(claimFillingIn('report', 'report@5'), true);
  assert.equal(claimFillingIn('report', 'report@9'), false);
  assert.equal(isFillingIn('report@5'), true);
});
