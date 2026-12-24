import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { resolve } from 'node:path';
import { createOpenDocService } from '../src/server/service';
import { withLocalLock } from '../src/server/files';
import { Workspace } from '../src/server/workspace';
import { fixture } from './helpers';

// A workspace folder that is moved, or whose drive is taken out, while it is open. Writing at the old path would start a
// second workspace there, which takes the new work and stands in the way of putting the folder back.

const exists = (path: string) => stat(path).then(() => true, () => false);

test('neither the context file nor a manifest lock makes a folder at the old path of a moved workspace', async () => {
  const f = await fixture(), moved = `${f.root}-moved`;
  const workspace = new Workspace(f.root);
  try {
    await workspace.discover();
    await rename(f.root, moved);
    await assert.rejects(workspace.writeContext(), { code: 'ENOENT' });
    await assert.rejects(withLocalLock(f.root, 'projects.lock', () => new Error('busy'), async () => {}), { code: 'ENOENT' });
    assert.equal(await exists(f.root), false);
  } finally { await workspace.close(); await rm(moved, { recursive: true, force: true }); }
});

test('the service refuses a change once the workspace folder is gone, and says why', async () => {
  const f = await fixture(), moved = `${f.root}-moved`;
  const service = await createOpenDocService({ root: f.root, production: false, client: (_req, res) => { res.end(); } });
  const server: Server = createServer((req, res) => void service.handle(req, res));
  try {
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    await rename(f.root, moved);
    const answer = await fetch(`${origin}/api/projects`, { method: 'POST', headers: { 'x-opendoc-token': service.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Ghost' }) });
    assert.equal(answer.status, 503);
    assert.match((await answer.json()).error, /no longer there/);
    assert.equal(await exists(f.root), false);
  } finally { server.close(); await service.close(); await rm(moved, { recursive: true, force: true }); }
});

test('a folder that stays behind empty, as a mount point does, gets nothing written in it', async () => {
  const f = await fixture(), moved = `${f.root}-moved`;
  await writeFile(resolve(f.root, 'package.json'), '{}');
  const workspace = new Workspace(f.root);
  try {
    await workspace.discover();
    await rename(f.root, moved);
    await mkdir(f.root);
    await workspace.writeContext();
    assert.equal(workspace.present(), false);
    assert.deepEqual(await readdir(f.root), []);
  } finally { await workspace.close(); await rm(f.root, { recursive: true, force: true }); await rm(moved, { recursive: true, force: true }); }
});
