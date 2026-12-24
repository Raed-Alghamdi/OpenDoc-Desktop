import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { HistoryStore } from '../src/server/history';
import { createOpenDocService } from '../src/server/service';
import { Workspace } from '../src/server/workspace';
import { fixture } from './helpers';

// Once closing is over, the folder belongs to whoever comes next: the app may move it, a restore replaces it, a test deletes it.

const exists = (path: string) => stat(path).then(() => true, () => false);
const later = () => new Promise(done => setTimeout(done, 600));

test('a look at the folder that is still going on when the workspace closes writes nothing afterwards', async () => {
  const f = await fixture();
  try {
    for (const look of ['refreshProjects', 'flushChanges'] as const) {
      const workspace = new Workspace(f.root);
      const problems: unknown[] = [];
      workspace.on('workspace-error', error => problems.push(error));
      const looking = workspace[look]();
      await workspace.close();
      await rm(resolve(f.root, '.opendoc'), { recursive: true, force: true });
      await looking; await later();
      assert.equal(await exists(resolve(f.root, '.opendoc')), false, look);
      assert.deepEqual(problems, []);
    }
  } finally { await f.cleanup(); }
});

test('a service that is closed while it records the first versions records none after that', async t => {
  const f = await fixture();
  const capture = HistoryStore.prototype.capture;
  let recorded = 0;
  t.mock.method(HistoryStore.prototype, 'capture', async function (this: HistoryStore, ...args: Parameters<typeof capture>) {
    recorded++;
    await new Promise(done => setTimeout(done, 400)); // As on a slow disk: the service closes long before the last document's turn.
    return capture.apply(this, args);
  });
  try {
    const ids = ['proof', ...Array.from({ length: 24 }, (_, index) => `more-${index}`)];
    for (const id of ids.slice(1)) await cp(resolve(f.root, 'documents/proof'), resolve(f.root, 'documents', id), { recursive: true });
    const manifest = JSON.parse(await readFile(resolve(f.root, 'projects.json'), 'utf8'));
    await writeFile(resolve(f.root, 'projects.json'), JSON.stringify({ ...manifest, assignments: Object.fromEntries(ids.map(id => [id, 'test-project'])) }));
    const service = await createOpenDocService({ root: f.root, production: false, client: (_req, res) => { res.end(); } });
    await service.close();
    const atClose = recorded;
    await later();
    assert.equal(recorded, atClose);
    assert.ok(atClose < ids.length, 'it closed before every document had its turn');
  } finally { await f.cleanup(); }
});
