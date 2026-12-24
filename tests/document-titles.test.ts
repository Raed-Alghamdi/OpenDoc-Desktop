import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Workspace } from '../src/server/workspace';
import { documentName } from '../src/shared/types';
import { fixture, source } from './helpers';

// A workspace that has just been opened has rendered nothing. People find documents by name, so each has its own at once.

test('a document is named from its saved files before it has rendered', async () => {
  const f = await fixture();
  const add = async (id: string, index: string, data?: string) => {
    const folder = resolve(f.root, 'documents', id);
    await mkdir(folder, { recursive: true });
    await writeFile(resolve(folder, 'index.tsx'), index);
    if (data !== undefined) await writeFile(resolve(folder, 'data.json'), data);
  };
  try {
    // A data template computes its meta, so the title is only in data.json.
    const computed = "import data from './data.json';\nexport const meta = { ...bound.meta };\n";
    await add('document-2', computed, JSON.stringify({ title: 'فاتورة خدمات' }));
    await add('document-3', computed, 'half writt');
    await add('document-4', source(), JSON.stringify({ title: 'Not the title' }));
    const workspace = new Workspace(f.root);
    await workspace.discover();
    const names = Object.fromEntries(workspace.list().map(state => [state.id, documentName(state)]));
    assert.deepEqual(names, { proof: 'Proof document', 'document-2': 'فاتورة خدمات', 'document-3': 'document-3', 'document-4': 'Proof document' });
    await workspace.close();
  } finally { await f.cleanup(); }
});
