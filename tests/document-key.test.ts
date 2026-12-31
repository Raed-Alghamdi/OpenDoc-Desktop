// What the page keeps for a document belongs to that document, not to its ID, which a later document may get.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { documentKey, followKey, keptInMemory, noteDocument, takeOver } from '../src/app/documentKey';
import { claimFillingIn, isFillingIn, startFillingIn } from '../src/app/fillIn';
import { madeTime } from '../src/server/document-made';
import { had, type DocumentOrigin } from '../src/shared/origin';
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

test('the service says since when the ID is a document’s, and which one in Trash it was before', async () => {
  const f = await fixture(); const w = new Workspace(f.root);
  const folder = resolve(f.root, 'documents/proof');
  const state = async (id = 'proof') => { await w.discover(); return structuredClone(w.states.get(id)); };
  const create = () => createDocument(f.root, { id: 'proof', title: 'Another', projectId: 'test-project' });
  try {
    assert.equal((await state())?.origin, undefined, 'Written by hand.');
    // Removed by hand, and the next one is created under its ID, with no look in between.
    await rm(folder, { recursive: true });
    await create();
    const first = (await state())!.made!;
    /** Its own since its folder was made, or a moment later. */
    const itself = async (id?: string) => { const { origin, made } = (await state(id))!; assert.ok(made && origin!.since >= made); assert.deepEqual(origin, { since: origin!.since, made }); return origin; };
    const created = await itself();
    const again = new Workspace(f.root);
    try { await again.discover(); assert.deepEqual(again.states.get('proof')?.origin, created, 'Also after a restart.'); } finally { await again.close(); }
    await itself((await duplicateDocument(f.root, 'proof', 'Another')).id);

    // Git or a copy makes its folder again: the ID is its own since it was created.
    await cp(folder, resolve(f.root, 'aside'), { recursive: true }); await rm(folder, { recursive: true }); await rename(resolve(f.root, 'aside'), folder);
    const { origin, made } = (await state())!;
    assert.ok(made! > first);
    assert.deepEqual(origin, created);

    const { restoreId } = await deleteDocument(f.root, 'proof');
    await create();
    const back = await restoreDocument(f.root, restoreId, { newId: true });
    assert.equal(back.id, 'proof-2');
    const copy = (await state(back.id))!;
    const { until } = copy.origin!.from!;
    assert.ok(made! <= until && until <= copy.made! && copy.made! <= copy.origin!.since);
    assert.deepEqual(copy.origin, { since: copy.origin!.since, made: copy.made, from: { id: 'proof', until, origin } });
    await itself();

    // Whoever has the ID after a delete is another one, also when an agent writes it by hand. The one from Trash has it again since it is back.
    const next = await state(), gone = await deleteDocument(f.root, 'proof');
    await mkdir(folder); await writeFile(f.entry, source());
    const byHand = (await state())!;
    assert.ok(byHand.origin!.since > next!.made! && byHand.origin!.since <= byHand.made! && !byHand.origin!.from);
    await deleteDocument(f.root, 'proof');
    await restoreDocument(f.root, gone.restoreId);
    const returned = (await state())!;
    assert.equal(returned.made, next!.made);
    const { from, since } = returned.origin!;
    assert.ok(next!.made! <= from!.until && from!.until <= byHand.origin!.since && byHand.made! < since);
    assert.deepEqual(returned.origin, { since, made: next!.made, from: { id: 'proof', until: from!.until, origin: next!.origin } });
    assert.ok(had(returned, returned as { id: string; made: number }) && !had(returned, byHand as { id: string; made: number }));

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

/** A copy of the workspace, a restored backup or a sync program makes every folder again, one after the other. */
async function copied(root: string) {
  const trash = resolve(root, '.opendoc/trash'), documents = resolve(root, 'documents');
  const entries = (await readdir(trash)).map(entry => resolve(trash, entry));
  for (const folder of [...entries, ...entries.map(entry => resolve(entry, 'document')), ...(await readdir(documents)).map(id => resolve(documents, id))]) await again(folder);
}
async function again(folder: string) {
  const aside = `${folder}-aside`;
  await cp(folder, aside, { recursive: true }); await rm(folder, { recursive: true }); await new Promise(done => setTimeout(done, 2)); await rename(aside, folder);
}

test('what was typed stays with its document when another one had the ID while it was in Trash', async () => {
  const name = (id: string, made?: number) => `opendoc:text-draft:${encodeURIComponent(`${id}@${made}`)}`;
  // With the page open all the time, with one that is opened again for each look, and with every folder made again after each delete.
  for (const way of ['open', 'closed', 'copied']) {
    const f = await fixture(), w = new Workspace(f.root), kept = new Map<string, string>(), folder = resolve(f.root, 'documents/proof');
    let page = await import(`../src/app/documentKey?way-${way}`), loads = 0;
    /** What each document shows. */
    const look = async () => {
      if (way !== 'open') page = await import(`../src/app/documentKey?load-${way}-${++loads}`);
      await w.discover();
      for (const state of structuredClone(w.list())) page.noteDocument(state, storage(kept));
      return Object.fromEntries(w.list().map(({ id, made }) => [id, kept.get(name(id, made))]));
    };
    const seen = async () => { if (way === 'open') await look(); };
    const type = (words: string) => kept.set(name('proof', w.states.get('proof')!.made), words);
    const made = async (id = 'proof') => { await again(resolve(f.root, 'documents', id)); await seen(); };
    const toTrash = async () => { const { restoreId } = await deleteDocument(f.root, 'proof'); await seen(); if (way === 'copied') await copied(f.root); return restoreId; };
    const back = async (restoreId: string, newId = false) => { const { id } = await restoreDocument(f.root, restoreId, { newId }); await seen(); return id; };
    try {
      await look(); type('of the first');
      await made();
      let first = await toTrash();
      await mkdir(folder); await writeFile(f.entry, source());
      assert.deepEqual(await look(), { proof: undefined }, 'The next one, written by hand, starts with nothing.');
      type('of the second');
      let second = await toTrash();
      await back(first);
      assert.deepEqual(await look(), { proof: 'of the first' });
      await made();
      assert.deepEqual(await look(), { proof: 'of the first' });
      first = await toTrash();
      await back(second); await made();
      assert.equal(await back(first, true), 'proof-2');
      assert.deepEqual(await look(), { proof: 'of the second', 'proof-2': 'of the first' });
      // And the other way round, with a third one there.
      second = await toTrash();
      await createDocument(f.root, { id: 'proof', title: 'Third', projectId: 'test-project' }); await seen();
      assert.equal(await back(second, true), 'proof-3');
      await made();
      assert.deepEqual(await look(), { proof: undefined, 'proof-2': 'of the first', 'proof-3': 'of the second' });
      assert.equal(kept.size, 2);
      // A fourth one has words of its own, and a copy of the third must not take them, although every folder is newer than them.
      const third = await toTrash();
      await createDocument(f.root, { id: 'proof', title: 'Fourth', projectId: 'test-project' });
      await look(); type('of the fourth');
      if (way === 'copied') await copied(f.root);
      assert.equal(await back(third, true), 'proof-4');
      assert.deepEqual(await look(), { proof: 'of the fourth', 'proof-2': 'of the first', 'proof-3': 'of the second', 'proof-4': undefined });
      // The fourth is in Trash while a fifth has the ID, and in a copy of the workspace its folder there is from that time.
      const fourth = await toTrash();
      await createDocument(f.root, { id: 'proof', title: 'Fifth', projectId: 'test-project' }); await look();
      if (way === 'copied') await copied(f.root);
      const { restoreId: fifth } = await deleteDocument(f.root, 'proof'); await seen();
      await back(fourth);
      assert.equal((await look()).proof, 'of the fourth');
      const copy = await back(fifth, true);
      assert.deepEqual(await look(), { proof: 'of the fourth', 'proof-2': 'of the first', 'proof-3': 'of the second', 'proof-4': undefined, [copy]: undefined });
      // Also when the fourth goes to Trash again before anybody looks at the copy, and when it comes back.
      const last = await toTrash(); await made(copy);
      assert.equal((await look())[copy], undefined);
      await back(last);
      assert.equal((await look()).proof, 'of the fourth');
    } finally { await w.close(); await f.cleanup(); }
  }
});

test('however often a document was in Trash, and also after a restore that failed, nobody gets the words of another one', async () => {
  const f = await fixture(), w = new Workspace(f.root), folder = resolve(f.root, 'documents/proof'), trash = resolve(f.root, '.opendoc/trash');
  const known = async (id = 'proof') => { await w.discover(); return structuredClone(w.states.get(id))! as { id: string; made: number; origin?: DocumentOrigin }; };
  try {
    const removed = await known();
    await rm(folder, { recursive: true }); await createDocument(f.root, { id: 'proof', title: 'Another', projectId: 'test-project' });
    const one = await known();
    for (let time = 1; time <= 12; time++) {
      await restoreDocument(f.root, (await deleteDocument(f.root, 'proof')).restoreId);
      if (time % 4 === 0) await again(folder);
      const now = await known();
      assert.ok(had(now, one) && !had(now, removed), `After ${time} times.`);
    }
    // Its tags cannot be put back, so a restore fails, in place and as a second copy: the ID is nobody's then.
    await writeFile(resolve(f.root, 'tags.json'), JSON.stringify({ version: 2, documents: { proof: ['client'] } }));
    const before = await known(), { restoreId } = await deleteDocument(f.root, 'proof');
    await writeFile(resolve(f.root, 'tags.json'), '{');
    await assert.rejects(restoreDocument(f.root, restoreId));
    assert.deepEqual((await readdir(resolve(trash, restoreId))).sort(), ['document', 'receipt.json']);
    await mkdir(folder); await writeFile(f.entry, source());
    await assert.rejects(restoreDocument(f.root, restoreId, { newId: true }));
    await cp(folder, `${folder}-2`, { recursive: true });
    for (const id of ['proof', 'proof-2']) assert.equal(had(await known(id), before), false, id);
    assert.deepEqual((await readdir(resolve(f.root, '.opendoc'))).filter(name => name.startsWith('now-')), []);
  } finally { await w.close(); await f.cleanup(); }
});

test('a document can be restored however many in Trash had its ID in a copy of the workspace', async () => {
  const f = await fixture(), trash = resolve(f.root, '.opendoc/trash');
  try {
    await createDocument(f.root, { id: 'many', title: 'Many', projectId: 'test-project' });
    await Promise.all(Array.from({ length: 1000 }, async () => {
      const entry = resolve(trash, randomUUID());
      await mkdir(resolve(entry, 'document'), { recursive: true });
      await writeFile(resolve(entry, 'receipt.json'), JSON.stringify({ id: 'many', projectId: null, deletedAt: new Date().toISOString() }));
    }));
    const { restoreId } = await deleteDocument(f.root, 'many');
    assert.equal((await restoreDocument(f.root, restoreId)).id, 'many');
    assert.match(await readFile(resolve(f.root, 'documents/many/index.tsx'), 'utf8'), /Many/);
  } finally { await f.cleanup(); }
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

test('the desktop app hears that a draft or a comment has another key, for its copy, and not of what it has no copy of', () => {
  const scope = globalThis as unknown as Record<string, unknown>, before = Object.getOwnPropertyDescriptor(scope, 'window');
  let told = 0;
  Object.defineProperty(scope, 'window', { value: { opendocDesktop: { draftsChanged: async () => { told++; } } }, configurable: true, writable: true });
  try {
    for (const [kind, times] of [['text-draft', 1], ['saved-draft', 1], ['comment-drafts', 1], ['comment-edits', 1], ['kept-text', 1], ['open-editor', 0], ['export', 0]] as const) {
      told = 0;
      const kept = new Map([[`opendoc:${kind}:told-${kind}`, 'words']]);
      noteDocument({ id: `told-${kind}`, made: 5 }, storage(kept));
      assert.deepEqual([...kept.keys()].map(decodeURIComponent), [`opendoc:${kind}:told-${kind}@5`]);
      assert.equal(told, times, kind);
    }
  } finally { if (before) Object.defineProperty(scope, 'window', before); else delete scope.window; }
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

test('a folder that comes back a second time, after another document had the ID, does not send the page round in circles', () => {
  const kept = new Map([['opendoc:text-draft:round%405', 'typed']]);
  const lists = [{ made: 5 }, { made: 7 }, { made: 9, origin: { since: 9 } }, { made: 5 }, { made: 7 }];
  // With a limit: a page that never comes back from this must fail the test, not hang the run.
  runInNewContext('note()', { note: () => { for (const document of lists) noteDocument({ id: 'round', ...document }, storage(kept)); } }, { timeout: 5000 });
  assert.equal(documentKey({ id: 'round', made: 7 }), 'round@7');
  assert.deepEqual([...kept], [['opendoc:text-draft:round%407', 'typed']]);
});

test('a document that OpenDoc made gets nothing of one that was removed by hand, only what was noted for it by ID', () => {
  const removed = [['opendoc:text-draft:made%405', 'typed'], ['opendoc:comment-drafts:made@5', 'a remark']] as const;
  const kept = new Map<string, string>([...removed, ['opendoc:filling-in:made', 'yes']]);
  // Without the page open in between.
  noteDocument({ id: 'made', made: 9, origin: { since: 9 } }, storage(kept));
  assert.deepEqual([...kept], [...removed, ['opendoc:filling-in:made@9', 'yes']]);
  // While the page is open.
  kept.set('opendoc:comment-drafts:made@9', 'another remark');
  noteDocument({ id: 'made', made: 12, origin: { since: 12 } }, storage(kept));
  assert.equal(kept.get('opendoc:comment-drafts:made@12'), undefined);
  assert.equal(followKey('made@9'), 'made@9');
  // Its folder is made again by git, and the earlier one is put back: the same document each time.
  kept.set('opendoc:text-draft:made%4012', 'its own');
  const again = { id: 'made', made: 15, origin: { since: 12 } };
  noteDocument(again, storage(kept));
  assert.equal(kept.get('opendoc:text-draft:made%4015'), 'its own');
  // The reader asks again whenever it is opened.
  takeOver(again, storage(kept));
  assert.equal(kept.get('opendoc:comment-drafts:made@15'), undefined);
  noteDocument({ id: 'made', made: 12, origin: { since: 12 } }, storage(kept));
  assert.equal(kept.get('opendoc:text-draft:made%4012'), 'its own');
  // The one that was removed is put back, with what was typed for it and nothing else.
  noteDocument({ id: 'made', made: 5 }, storage(kept));
  assert.equal(documentKey({ id: 'made', made: 5 }), 'made@5');
  assert.equal(kept.get('opendoc:text-draft:made%405'), 'typed');
  assert.equal(kept.get('opendoc:text-draft:made%4012'), 'its own');
});

test('nor does it when its folder was made again while the page was closed, and what was typed for itself goes along', () => {
  const kept = new Map([['opendoc:text-draft:later%405', 'typed for the removed one'], ['opendoc:comment-drafts:later@9', 'its own remark']]);
  noteDocument({ id: 'later', made: 12, origin: { since: 9 } }, storage(kept));
  assert.deepEqual([...kept], [['opendoc:text-draft:later%405', 'typed for the removed one'], ['opendoc:comment-drafts:later@12', 'its own remark']]);
});

test('what was typed for a document goes with it when it comes back from Trash under another ID', () => {
  const kept = new Map([['opendoc:text-draft:back%405', 'typed']]), editors = keptInMemory<string>('opendoc:open-editor:');
  noteDocument({ id: 'back', made: 5 }, storage(kept));
  editors.set('back@5', 'half a word');
  noteDocument({ id: 'back', made: 9, trashed: [5] }, storage(kept));
  // It is no longer in Trash then.
  noteDocument({ id: 'back', made: 9 }, storage(kept));
  noteDocument({ id: 'back-2', made: 12, origin: { since: 12, from: { id: 'back', until: 6 } } }, storage(kept));
  assert.deepEqual([...kept], [['opendoc:text-draft:back-2%4012', 'typed']]);
  assert.deepEqual([editors.get('back@5'), editors.get('back-2@12')], [undefined, 'half a word']);
  // What the copy has itself is never replaced.
  kept.set('opendoc:text-draft:back%405', 'long ago');
  takeOver({ id: 'back-2', made: 12, origin: { since: 12, from: { id: 'back', until: 6 } } }, storage(kept));
  assert.equal(kept.get('opendoc:text-draft:back-2%4012'), 'typed');
});

test('a copy from Trash whose folder was made again while the page was closed has its own words, else those it came with', () => {
  const copy = (id: string) => ({ id: `${id}-2`, made: 15, origin: { since: 12, from: { id, until: 6 } } });
  const kept = new Map([['opendoc:text-draft:shelf%405', 'typed before'], ['opendoc:text-draft:shelf-2%4012', 'typed since'], ['opendoc:text-draft:shelf-2%408', 'of an earlier copy'],
    ['opendoc:comment-drafts:shelf@5', 'a remark'], ['opendoc:comment-drafts:shelf-2', 'of an earlier version']]);
  noteDocument(copy('shelf'), storage(kept));
  assert.equal(kept.get('opendoc:text-draft:shelf-2%4015'), 'typed since');
  assert.equal(kept.get('opendoc:comment-drafts:shelf-2@15'), 'a remark');
});

test('where a sync program shares the workspace, a delete and Undo on the other computer hides nothing here', () => {
  // The folder there was made at 5 and the copy of it here at 6. It was deleted at 8 and back at 10, and here at 12.
  const kept = new Map([['opendoc:text-draft:shared%406', 'typed here']]);
  noteDocument({ id: 'shared', made: 12, origin: { since: 10, from: { id: 'shared', until: 8, origin: { since: 5 } } } }, storage(kept));
  assert.deepEqual([...kept], [['opendoc:text-draft:shared%4012', 'typed here']]);
});

test('“fill in”, noted by ID before the document is known, stays with the document that was opened', () => {
  startFillingIn('report');
  assert.equal(claimFillingIn({ id: 'report', made: 5 }), true);
  assert.equal(claimFillingIn({ id: 'report', made: 9, trashed: [5] }), false);
  assert.equal(isFillingIn('report@5'), true);
  assert.equal(claimFillingIn({ id: 'report', made: 7 }), true, 'The same document, its folder made again.');
});
