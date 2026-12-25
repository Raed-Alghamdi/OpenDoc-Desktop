import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createDraftKeeper, draftsFile } from '../../../src/main/drafts.mjs';

const draft = ['opendoc:text-draft:report', '{"version":1}'];
const exists = path => stat(path).then(() => true, () => false);

async function world() {
  const dataDir = await mkdtemp(join(tmpdir(), 'drafts-'));
  const page = { entries: [] };
  const keeper = () => createDraftKeeper({ dataDir, root: '/work/reports', read: async () => page.entries, log: () => {} });
  return { dataDir, page, keeper, file: draftsFile(dataDir, '/work/reports') };
}

test('a draft is written, comes back once at the next start, and goes when the page has none', async () => {
  const { dataDir, page, keeper, file } = await world();
  page.entries = [draft, ['opendoc:export:report', 'not a draft']];
  await keeper().keep();
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).entries, [draft]);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const next = keeper();
  await next.load();
  assert.deepEqual(next.take(), [draft]);
  assert.deepEqual(next.take(), []);
  page.entries = [];
  await next.keep();
  assert.equal(await exists(file), false);
  await rm(dataDir, { recursive: true });
});

test('what the page held a moment ago comes back as it was, not the copy on disk, which has the drafts alone', async () => {
  const { dataDir, page, keeper } = await world();
  page.entries = [draft];
  await keeper().keep();
  const held = [[draft[0], '{"version":1,"later":true}'], ['opendoc:comment-drafts:report', '{"title":"Shorter"}']];
  const next = keeper();
  await next.load([...held]);
  assert.deepEqual(next.take(), held);
  // A page that held nothing, as the crash screen: the copy.
  const other = keeper();
  await other.load([]);
  assert.deepEqual(other.take(), [draft]);
  await rm(dataDir, { recursive: true });
});

test('changes that arrive while one is written are written after it; a page that cannot be read changes nothing', async () => {
  const { dataDir, page, keeper, file } = await world();
  const one = keeper();
  page.entries = [draft];
  const first = one.keep();
  page.entries = [[draft[0], '{"version":1,"later":true}']];
  await Promise.all([first, one.keep()]);
  assert.match(await readFile(file, 'utf8'), /later/);
  page.entries = null;
  await one.keep();
  assert.equal(await exists(file), true);
  await rm(dataDir, { recursive: true });
});

test('after Leave nothing is kept, not even by a write that was under way', async () => {
  const { dataDir, page, keeper, file } = await world();
  const one = keeper();
  page.entries = [draft];
  const writing = one.keep();
  await one.forget();
  await writing;
  await one.keep();
  assert.equal(await exists(file), false);
  await rm(dataDir, { recursive: true });
});
