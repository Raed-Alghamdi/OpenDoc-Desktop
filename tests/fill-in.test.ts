// "Fill it in yourself": what the templates say about themselves, the ID asked for, and what one click selects.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createFromTemplate, TemplateCatalog } from '../src/server/templates';
import { handDocumentId, replaceableRange } from '../src/app/fillIn';
import { canFillByHand } from '../src/shared/templates';
import type { TextTarget } from '../src/shared/selection';
import { fixture, projectRoot } from './helpers';

async function catalog() {
  const f = await fixture();
  await cp(resolve(projectRoot, 'templates'), resolve(f.root, 'templates'), { recursive: true });
  return f;
}

test('each shipped template says from its own files whether it can be filled in by hand', async () => {
  const f = await catalog();
  try {
    const items = await new TemplateCatalog(f.root).list();
    const where = (test: (item: typeof items[number]) => boolean | undefined) => items.filter(test).map(item => item.id);
    assert.equal(items.length, (await readdir(resolve(f.root, 'templates'))).filter(name => !name.startsWith('_') && !name.includes('.')).length);
    assert.deepEqual(where(item => item.hand?.data), ['business-proposal', 'invoice', 'monthly-report', 'quotation']);
    assert.deepEqual(where(item => item.hand?.pictures), ['image-story']);
    assert.deepEqual(where(item => item.hand?.picturePlaces), ['brand-guidelines', 'company-profile', 'pitch-deck', 'proposal-deck']);
    // The PDF of these four calls itself an example, with dates and amounts that no click can change.
    const offered = where(item => canFillByHand(item.hand!));
    for (const id of ['business-proposal', 'invoice', 'monthly-report', 'quotation', 'image-story']) assert.ok(!offered.includes(id), id);
    for (const id of ['executive-brief', 'scientific-paper', 'pitch-deck']) assert.ok(offered.includes(id), id);
  } finally { await f.cleanup(); }
});

test('a copy of the invoice is an example too, until its data file says that it is none', async () => {
  const f = await catalog();
  try {
    const folder = resolve(f.root, 'templates/own-invoice'), data = resolve(folder, 'data.json');
    await cp(resolve(f.root, 'templates/invoice'), folder, { recursive: true });
    const own = async () => { const item = (await new TemplateCatalog(f.root).list()).find(item => item.id === 'own-invoice')!; assert.equal(item.error, undefined); return item.hand!; };
    assert.deepEqual(await own(), { data: true, pictures: false, picturePlaces: false, sample: true });
    const sample = await readFile(data, 'utf8');
    // The mark is the file's own: a line item that happens to have one says nothing about the rest.
    for (const text of [sample.replace('"synthetic": true', '"synthetic": false'), sample.replace('"synthetic": true,', ''), '{ "pricing": { "synthetic": true } }', '{ "synthetic": "true" }',
      // Making a document from one of these says what is wrong with the file, as before.
      '{ "synthetic": true', '', 'null', '[]']) {
      assert.notEqual(text, sample);
      await writeFile(data, text);
      assert.deepEqual(await own(), { data: true, pictures: false, picturePlaces: false, sample: false }, text.slice(0, 60));
      assert.equal(canFillByHand(await own()), true);
    }
    await rm(data);
    assert.deepEqual(await own(), { data: false, pictures: false, picturePlaces: false, sample: false });
  } finally { await f.cleanup(); }
});

test('a template of the user’s own is judged the same way, and so is the Image story copy without the marker', async () => {
  const f = await catalog();
  try {
    const folder = resolve(f.root, 'templates/own-letter');
    await cp(resolve(f.root, 'templates/invoice'), folder, { recursive: true });
    const starter = resolve(f.root, 'templates/image-story/starter.tsx');
    await writeFile(starter, (await readFile(starter, 'utf8')).replace(/opendoc-needs-pictures:[^\n]*\n\s*/, ''));
    await writeFile(resolve(folder, 'starter.tsx'), `// opendoc-needs-pictures\n${await readFile(resolve(folder, 'starter.tsx'), 'utf8')}`);
    const items = await new TemplateCatalog(f.root).list();
    assert.deepEqual(items.find(item => item.id === 'own-letter')!.hand, { data: true, pictures: true, picturePlaces: false, sample: true });
    assert.equal(items.find(item => item.id === 'image-story')!.hand!.pictures, true);
  } finally { await f.cleanup(); }
});

test('picture places are known in the copies that workspaces already have, and in a template of the user’s own that says so', async () => {
  const f = await catalog();
  try {
    const four = ['brand-guidelines', 'company-profile', 'pitch-deck', 'proposal-deck'];
    for (const id of four) {
      const starter = resolve(f.root, 'templates', id, 'starter.tsx'), text = await readFile(starter, 'utf8');
      assert.match(text, /^\/\/ opendoc-picture-places:.*\n/m, id);
      await writeFile(starter, text.replace(/^\/\/ opendoc-picture-places:.*\n/m, ''));
    }
    const own = resolve(f.root, 'templates/executive-brief/starter.tsx');
    await writeFile(own, `// opendoc-picture-places\n${await readFile(own, 'utf8')}`);
    const items = await new TemplateCatalog(f.root).list(), found = items.filter(item => item.hand?.picturePlaces);
    assert.deepEqual(found.map(item => item.id).sort(), [...four, 'executive-brief'].sort());
    // It says so, and is offered all the same.
    assert.ok(found.every(item => canFillByHand(item.hand!)));
  } finally { await f.cleanup(); }
});

test('a name the ID cannot carry gets the next free ID; a Latin name is left to the service', async () => {
  assert.equal(handDocumentId('Quarterly plan', new Set(['quarterly-plan'])), undefined);
  assert.equal(handDocumentId('Café déjà vu', new Set()), undefined);
  assert.equal(handDocumentId('الخطة الفصلية', new Set()), 'document');
  assert.equal(handDocumentId('الخطة السنوية', new Set(['document', 'document-2'])), 'document-3');
  assert.equal(handDocumentId('تقرير 2027', new Set(['2027'])), '2027-2');
  assert.equal(handDocumentId('!!!', new Set()), 'document');
  const f = await catalog();
  try {
    // Both Arabic names make documents; without the ID, the second is refused because neither name leaves an ID of its own.
    const taken = new Set<string>();
    for (const title of ['الخطة الفصلية', 'الخطة السنوية']) {
      const created = await createFromTemplate(f.root, 'executive-brief', { title, projectId: 'test-project', id: handDocumentId(title, taken) });
      taken.add(created.id);
    }
    assert.deepEqual([...taken], ['document', 'document-2']);
  } finally { await f.cleanup(); }
});

test('one click selects the value that can be replaced, not the fixed words around it', () => {
  const target = (text: string, runs: [number, number, boolean][]) => ({ text, runs: runs.map(([start, end, own]) => ({ start, end,
    ...(own ? { source: { value: text.slice(start, end) } } : { protected: true }) })) }) as unknown as TextTarget;
  assert.deepEqual(replaceableRange(target('A title', [[0, 7, true]])), { start: 0, end: 7 });
  assert.deepEqual(replaceableRange(target('No. 001', [[0, 4, false], [4, 7, true]])), { start: 4, end: 7 });
  assert.equal(replaceableRange(target('one two', [[0, 3, true], [4, 7, true]])), undefined);
  assert.equal(replaceableRange(undefined), undefined);
});
