// What the page keeps for a document belongs to that document, not to its ID, which a later document may get.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { documentKey, followKey, keptInMemory, noteDocument, takeOver } from '../src/app/documentKey';
import { claimFillingIn, isFillingIn, startFillingIn } from '../src/app/fillIn';
import { madeTime } from '../src/server/document-made';
import { deleteDocument, restoreDocument } from '../src/server/documents';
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
    const second = await made();
    assert.ok(second! > first!);
    assert.equal(w.states.get('proof')?.trashed, undefined, 'The first is not in Trash: git or a copy may have made the folder again.');
    const { restoreId } = await deleteDocument(f.root, 'proof');
    await mkdir(folder); await writeFile(f.entry, source());
    assert.notEqual(await made(), second);
    assert.deepEqual(w.states.get('proof')?.trashed, [second]);
    await deleteDocument(f.root, 'proof');
    await restoreDocument(f.root, restoreId);
    assert.equal(await made(), second);
    assert.equal(w.states.get('proof')?.trashed?.includes(second!), false);
  } finally { await w.close(); await f.cleanup(); }
});

test('where the file system does not know the time, the key is the ID as before', () => {
  for (const unknown of [0, Number.NaN]) assert.equal(madeTime(unknown), undefined);
  assert.equal(documentKey({ id: 'document' }), 'document');
  assert.equal(documentKey({ id: 'document', made: madeTime(1234.6) }), 'document@1235');
});

/** The part of the browser's storage that is used, over a map the test can look at. */
const storage = (kept: Map<string, string>) => () => ({
  get length() { return kept.size; }, key: (index: number) => [...kept.keys()][index] ?? null,
  getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); },
});

test('what an earlier version kept under the ID goes to the document that has it, once', () => {
  const kept = new Map([['opendoc:text-draft:old', 'draft'], ['opendoc:comment-drafts:old', 'remark'], ['opendoc:text-draft:old-2', 'other']]);
  noteDocument({ id: 'old' }, storage(kept));
  assert.equal(kept.get('opendoc:text-draft:old'), 'draft');
  noteDocument({ id: 'old', made: 5 }, storage(kept));
  noteDocument({ id: 'old', made: 9, trashed: [5] }, storage(kept));
  assert.deepEqual([...kept].sort(), [['opendoc:comment-drafts:old@5', 'remark'], ['opendoc:text-draft:old%405', 'draft'], ['opendoc:text-draft:old-2', 'other']]);
});

test('unsaved words are out of sight only while their document is in Trash, not when its folder was made again while the page was closed', () => {
  const kept = new Map([['opendoc:text-draft:shut%403', 'long ago'], ['opendoc:saved-draft:shut@3', 'its save'], ['opendoc:text-draft:shut%405', 'typed'],
    ['opendoc:open-editor:shut@5', 'half a word'], ['opendoc:comment-drafts:shut@7', 'in Trash'], ['opendoc:export:shut@11', 'of a later one']]);
  const again = { id: 'shut', made: 9, trashed: [7] };
  noteDocument(again, storage(kept));
  assert.equal(kept.get('opendoc:text-draft:shut%409'), 'typed');
  assert.equal(kept.get('opendoc:saved-draft:shut@9'), undefined, 'The save of another draft is not this one’s.');
  assert.equal(kept.get('opendoc:open-editor:shut@9'), 'half a word');
  assert.equal(kept.get('opendoc:comment-drafts:shut@9'), undefined);
  assert.equal(kept.get('opendoc:comment-drafts:shut@7'), 'in Trash');
  assert.equal(kept.get('opendoc:export:shut@9'), undefined, 'A folder is made again later, never earlier.');
  // What the document has itself is never replaced, and nothing is thrown away.
  takeOver(again, storage(kept));
  assert.equal(kept.get('opendoc:text-draft:shut%409'), 'typed');
  assert.equal(kept.get('opendoc:text-draft:shut%403'), 'long ago');
});

test('while the page is open, everything goes along at once when a document’s folder is made again, and to Trash with it', () => {
  const kept = new Map([['opendoc:text-draft:open%405', 'typed']]), editors = keptInMemory<string>('opendoc:open-editor:');
  const list = (made: number, trashed?: number[]) => { noteDocument({ id: 'open', made, trashed }, storage(kept)); return documentKey({ id: 'open', made }); };
  const everything = () => [...kept, ...editors];
  assert.equal(list(5), 'open@5');
  editors.set('open@5', 'half a word');
  assert.equal(list(7), 'open@7');
  assert.deepEqual(everything(), [['opendoc:text-draft:open%407', 'typed'], ['open@7', 'half a word']], 'Also what storage has no room for.');
  // Whoever has it open, or waits for an answer about it, keeps things where they are now.
  assert.equal(documentKey({ id: 'open', made: 5 }), 'open@7');
  assert.equal(followKey('open@5'), 'open@7');

  // It is deleted from its new folder: the next document with the ID gets nothing of it.
  assert.equal(list(9, [7]), 'open@9');
  assert.notEqual(followKey('open@7'), 'open@9');
  assert.deepEqual(everything(), [['opendoc:text-draft:open%407', 'typed'], ['open@7', 'half a word']]);
  // That one is removed by hand with words of its own, and the first comes back from Trash.
  kept.set('opendoc:comment-drafts:open@9', 'a remark');
  assert.equal(list(7, []), 'open@7');
  assert.equal(kept.get('opendoc:comment-drafts:open@9'), 'a remark');
  // Its folder is made again, with a younger document of the ID in Trash.
  assert.equal(list(12, [10]), 'open@12');
  assert.equal(kept.get('opendoc:text-draft:open%4012'), 'typed');
  // And the earlier folder is put back.
  assert.equal(list(7, [10]), 'open@7');
  assert.deepEqual([kept.get('opendoc:text-draft:open%407'), editors.get('open@7')], ['typed', 'half a word']);
  assert.equal(documentKey({ id: 'open', made: 12 }), 'open@7');
});

test('“fill in”, noted by ID before the document is known, stays with the document that was opened', () => {
  startFillingIn('report');
  assert.equal(claimFillingIn({ id: 'report', made: 5 }), true);
  assert.equal(claimFillingIn({ id: 'report', made: 9, trashed: [5] }), false);
  assert.equal(isFillingIn('report@5'), true);
  assert.equal(claimFillingIn({ id: 'report', made: 7 }), true, 'The same document, its folder made again.');
});
