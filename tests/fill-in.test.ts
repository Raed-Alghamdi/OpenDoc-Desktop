// "Fill it in yourself": what the templates say about themselves, the ID asked for, and what one click selects.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createFromTemplate, TemplateCatalog } from '../src/server/templates';
import { handDocumentId, replaceableRange } from '../src/app/fillIn';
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
    assert.deepEqual(items.find(item => item.id === 'own-letter')!.hand, { data: true, pictures: true });
    assert.equal(items.find(item => item.id === 'image-story')!.hand!.pictures, true);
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
