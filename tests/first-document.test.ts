import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseFirstDocument, examplesNote, firstDocumentChoice, firstDocumentShown, starterDocuments } from '../src/app/firstDocumentChoice';

const base = { documentIds: ['welcome', 'welcome-presentation'], waiting: false, choice: null, asked: null, loaded: true, readOnly: false } as const;

test('the first-document card shows while a workspace holds only what it started with', () => {
  assert.equal(firstDocumentShown(base), true);
  assert.equal(firstDocumentShown({ ...base, documentIds: [] }), true);
  assert.equal(firstDocumentShown({ ...base, documentIds: ['welcome', 'report'] }), false);
});

test('it gives way to a waiting card, and never shows while loading or in a read-only workspace', () => {
  assert.equal(firstDocumentShown({ ...base, waiting: true }), false);
  assert.equal(firstDocumentShown({ ...base, waiting: true, asked: [] }), true, 'asked for from the Help menu: a menu item must do something');
  assert.equal(firstDocumentShown({ ...base, loaded: false }), false);
  assert.equal(firstDocumentShown({ ...base, readOnly: true, asked: [] }), false);
});

test('closed or done, it stays away until it is asked for from the Help menu', () => {
  assert.equal(firstDocumentShown({ ...base, choice: 'closed' }), false);
  assert.equal(firstDocumentShown({ ...base, choice: 'made' }), false);
  const asked = { ...base, choice: 'made' as const, documentIds: ['report'], asked: ['report'] };
  assert.equal(firstDocumentShown(asked), true);
  assert.equal(firstDocumentShown({ ...asked, documentIds: ['report', 'letter'] }), false, 'until another one is made');
  chooseFirstDocument('closed'); // without storage, as here, the choice still holds for this run
  assert.equal(firstDocumentChoice(), 'closed');
});

test('the starter documents are the ones a new workspace is packed with', async () => {
  const { readFile } = await import('node:fs/promises');
  const pack = await readFile(new URL('../scripts/pack.mjs', import.meta.url), 'utf8');
  assert.ok(pack.includes(`const documentIds = [${starterDocuments.map(id => `'${id}'`).join(', ')}];`));
});

test('the card names as examples only the welcome files that are still there', () => {
  assert.equal(examplesNote(['welcome', 'welcome-presentation', 'report']), 'The welcome document and presentation are examples.');
  assert.equal(examplesNote(['welcome-presentation']), 'The welcome presentation is an example.');
  assert.equal(examplesNote([]), '');
});
