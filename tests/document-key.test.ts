// What the page keeps for a document belongs to that document, not to its ID, which a later document may get.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { documentKey, followKey, keptInMemory, noteDocument, takeOver } from '../src/app/documentKey';
import { claimFillingIn, isFillingIn, startFillingIn } from '../src/app/fillIn';
import { madeTime } from '../src/server/document-made';
import { createDocument } from '../src/server/create';
import { deleteDocument, duplicateDocument, restoreDocument } from '../src/server/documents';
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

test('the service says which folders OpenDoc made itself: for a new document, and for one that came back from Trash under another ID', async () => {
  const f = await fixture(); const w = new Workspace(f.root);
  const folder = resolve(f.root, 'documents/proof');
  const state = async (id = 'proof') => { await w.discover(); return w.states.get(id); };
  const create = () => createDocument(f.root, { id: 'proof', title: 'Another', projectId: 'test-project' });
  try {
    assert.equal((await state())?.origin, undefined, 'Written by hand.');
    // Removed by hand, and the next one is created under its ID, with no look in between.
    await rm(folder, { recursive: true });
    await create();
    const first = (await state())!.made!;
    const itself = async (id?: string) => { const { origin, made } = (await state(id))!; assert.ok(made); assert.deepEqual(origin, { made }); };
    await itself();
    const again = new Workspace(f.root);
    try { await again.discover(); assert.deepEqual(again.states.get('proof')?.origin, { made: first }, 'Also after a restart.'); } finally { await again.close(); }
    await itself((await duplicateDocument(f.root, 'proof', 'Another')).id);

    // Git or a copy makes its folder again, or an agent writes the next one by hand: nothing older than what OpenDoc made is theirs.
    await cp(folder, resolve(f.root, 'aside'), { recursive: true }); await rm(folder, { recursive: true }); await rename(resolve(f.root, 'aside'), folder);
    const { origin, made } = (await state())!;
    assert.ok(made! > first);
    assert.deepEqual(origin, { made: first });

    const { restoreId } = await deleteDocument(f.root, 'proof');
    await create();
    const back = await restoreDocument(f.root, restoreId, { newId: true });
    assert.equal(back.id, 'proof-2');
    const copy = (await state(back.id))!;
    assert.deepEqual(copy.origin, { made: copy.made, from: { id: 'proof', made } });
    await itself();

    // The folder from before is put back: the later note is not about it.
    await rename(folder, resolve(f.root, 'later'));
    await create(); await state();
    await rm(folder, { recursive: true }); await rename(resolve(f.root, 'later'), folder);
    assert.equal((await state())?.origin, undefined);

    // A record that cannot be read is no record, and never in the way.
    await writeFile(resolve(f.root, '.opendoc/origins.json'), '{not json');
    const without = new Workspace(f.root);
    try { await without.discover(); assert.equal(without.states.get('proof')?.origin, undefined); } finally { await without.close(); }
    await deleteDocument(f.root, 'proof'); await create();
    await itself();
    assert.deepEqual(Object.keys(JSON.parse(await readFile(resolve(f.root, '.opendoc/origins.json'), 'utf8'))), ['proof']);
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

test('a document that OpenDoc made gets nothing of one that was removed by hand, only what was noted for it by ID', () => {
  const removed = [['opendoc:text-draft:made%405', 'typed'], ['opendoc:comment-drafts:made@5', 'a remark']] as const;
  const kept = new Map<string, string>([...removed, ['opendoc:filling-in:made', 'yes']]);
  // Without the page open in between.
  noteDocument({ id: 'made', made: 9, origin: { made: 9 } }, storage(kept));
  assert.deepEqual([...kept], [...removed, ['opendoc:filling-in:made@9', 'yes']]);
  // While the page is open.
  kept.set('opendoc:comment-drafts:made@9', 'another remark');
  noteDocument({ id: 'made', made: 12, origin: { made: 12 } }, storage(kept));
  assert.equal(kept.get('opendoc:comment-drafts:made@12'), undefined);
  assert.equal(followKey('made@9'), 'made@9');
  // Its folder is made again by git, and the earlier one is put back: the same document each time.
  kept.set('opendoc:text-draft:made%4012', 'its own');
  const again = { id: 'made', made: 15, origin: { made: 12 } };
  noteDocument(again, storage(kept));
  assert.equal(kept.get('opendoc:text-draft:made%4015'), 'its own');
  // The reader asks again whenever it is opened.
  takeOver(again, storage(kept));
  assert.equal(kept.get('opendoc:comment-drafts:made@15'), undefined);
  noteDocument({ id: 'made', made: 12, origin: { made: 12 } }, storage(kept));
  assert.equal(kept.get('opendoc:text-draft:made%4012'), 'its own');
  // The one that was removed is put back, with what was typed for it and nothing else.
  noteDocument({ id: 'made', made: 5 }, storage(kept));
  assert.equal(documentKey({ id: 'made', made: 5 }), 'made@5');
  assert.equal(kept.get('opendoc:text-draft:made%405'), 'typed');
  assert.equal(kept.get('opendoc:text-draft:made%4012'), 'its own');
});

test('nor does it when its folder was made again while the page was closed, and what was typed for itself goes along', () => {
  const kept = new Map([['opendoc:text-draft:later%405', 'typed for the removed one'], ['opendoc:comment-drafts:later@9', 'its own remark']]);
  noteDocument({ id: 'later', made: 12, origin: { made: 9 } }, storage(kept));
  assert.deepEqual([...kept], [['opendoc:text-draft:later%405', 'typed for the removed one'], ['opendoc:comment-drafts:later@12', 'its own remark']]);
});

test('what was typed for a document goes with it when it comes back from Trash under another ID', () => {
  const kept = new Map([['opendoc:text-draft:back%405', 'typed']]), editors = keptInMemory<string>('opendoc:open-editor:');
  noteDocument({ id: 'back', made: 5 }, storage(kept));
  editors.set('back@5', 'half a word');
  noteDocument({ id: 'back', made: 9, trashed: [5] }, storage(kept));
  // It is no longer in Trash then.
  noteDocument({ id: 'back', made: 9 }, storage(kept));
  noteDocument({ id: 'back-2', made: 12, origin: { made: 12, from: { id: 'back', made: 5 } } }, storage(kept));
  assert.deepEqual([...kept], [['opendoc:text-draft:back-2%4012', 'typed']]);
  assert.deepEqual([editors.get('back@5'), editors.get('back-2@12')], [undefined, 'half a word']);
  // What the copy has itself is never replaced.
  kept.set('opendoc:text-draft:back%405', 'long ago');
  takeOver({ id: 'back-2', made: 12, origin: { made: 12, from: { id: 'back', made: 5 } } }, storage(kept));
  assert.equal(kept.get('opendoc:text-draft:back-2%4012'), 'typed');
});

test('a copy from Trash whose folder was made again while the page was closed has its own words, else those it came with', () => {
  const copy = (id: string) => ({ id: `${id}-2`, made: 15, origin: { made: 12, from: { id, made: 5 } } });
  const kept = new Map([['opendoc:text-draft:shelf%405', 'typed before'], ['opendoc:text-draft:shelf-2%4012', 'typed since'], ['opendoc:text-draft:shelf-2%408', 'of an earlier copy'],
    ['opendoc:comment-drafts:shelf@5', 'a remark'], ['opendoc:comment-drafts:shelf-2', 'of an earlier version']]);
  noteDocument(copy('shelf'), storage(kept));
  assert.equal(kept.get('opendoc:text-draft:shelf-2%4015'), 'typed since');
  assert.equal(kept.get('opendoc:comment-drafts:shelf-2@15'), 'a remark');
});

test('“fill in”, noted by ID before the document is known, stays with the document that was opened', () => {
  startFillingIn('report');
  assert.equal(claimFillingIn({ id: 'report', made: 5 }), true);
  assert.equal(claimFillingIn({ id: 'report', made: 9, trashed: [5] }), false);
  assert.equal(isFillingIn('report@5'), true);
  assert.equal(claimFillingIn({ id: 'report', made: 7 }), true, 'The same document, its folder made again.');
});
