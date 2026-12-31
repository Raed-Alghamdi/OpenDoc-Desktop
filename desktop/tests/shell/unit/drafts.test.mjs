import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createDraftKeeper, draftsFile, readDraftsScript } from '../../../src/main/drafts.mjs';

const draft = ['opendoc:text-draft:report', '{"version":1}'];
const receipt = ['opendoc:saved-draft:report', '{"id":"a","revision":1}'];
const refused = ['opendoc:kept-text:report@5', '{"targetId":"title:children","text":"Half a word"}'];
const comment = ['opendoc:comment-drafts:report@5', '{"title":"Shorter"}'];
const rewording = ['opendoc:comment-edits:report@5', '[{"id":"one","text":"Shorter","was":"Short"}]'];
const brief = ['opendoc:create-brief', 'Two pages for the board'];
const exists = path => stat(path).then(() => true, () => false);

async function world() {
  const dataDir = await mkdtemp(join(tmpdir(), 'drafts-'));
  const page = { entries: [] };
  const keeper = () => createDraftKeeper({ dataDir, root: '/work/reports', read: async () => page.entries, log: () => {} });
  return { dataDir, page, keeper, file: draftsFile(dataDir, '/work/reports') };
}

test('a draft is written, comes back once at the next start, and goes when the page has none', async () => {
  const { dataDir, page, keeper, file } = await world();
  page.entries = [draft, comment, brief, ['opendoc:export:report', 'not a draft']];
  await keeper().keep();
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).entries, [draft, comment, brief]);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const next = keeper();
  await next.load();
  assert.deepEqual(next.take(), [draft, comment, brief]);
  assert.deepEqual(next.take(), []);
  page.entries = [];
  await next.keep();
  assert.equal(await exists(file), false);
  await rm(dataDir, { recursive: true });
});

test('what the page held a moment ago comes back as it was, not the copy on disk, which is older', async () => {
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

test('after Leave the text edits are gone, also from a write that was under way, and what the question did not name stays', async () => {
  const { dataDir, page, keeper, file } = await world();
  const kept = async () => JSON.parse(await readFile(file, 'utf8')).entries;
  const one = keeper();
  page.entries = [draft, receipt, refused, comment, rewording, brief];
  const writing = one.keep();
  await one.forget();
  await writing;
  assert.deepEqual(await kept(), [comment, rewording, brief]);
  // The page still has them until its window is closed.
  await one.keep();
  assert.deepEqual(await kept(), [comment, rewording, brief]);
  page.entries = [draft];
  await one.keep();
  assert.equal(await exists(file), false);
  await rm(dataDir, { recursive: true });
});

test('Leave does not need the page: without an answer from it, the copy on disk loses its text edits all the same', async () => {
  const { dataDir, page, keeper, file } = await world();
  page.entries = [draft, comment];
  await keeper().keep();
  page.entries = null;
  const one = keeper();
  await one.keep();
  await one.forget();
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).entries, [comment]);
  await rm(dataDir, { recursive: true });
});

test('Leave with no room for the shorter copy: the text edits are gone all the same, and the comment is kept', async () => {
  const { dataDir, page, keeper, file } = await world();
  page.entries = [draft, comment];
  await keeper().keep();
  await mkdir(`${file}.tmp`); // the write beside the old copy fails, as on a full disk
  await keeper().forget();
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).entries, [comment]);
  await rm(dataDir, { recursive: true });
});

test('a write that fails is said, and the next one is made', async () => {
  const { dataDir, file } = await world(), said = [];
  const answers = [() => { throw new Error('gone'); }, () => [comment]];
  const one = createDraftKeeper({ dataDir, root: '/work/reports', read: async () => answers.shift()(), log: line => said.push(line) });
  await one.keep();
  assert.deepEqual(said, ['Could not keep the unsaved words: gone']);
  await one.keep();
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).entries, [comment]);
  await rm(dataDir, { recursive: true });
});

test('the page is asked for what was typed and not saved or sent, and another page than the workspace\u2019s says nothing about it', () => {
  class Storage { getItem(key) { return this[key]; } }
  const ask = (origin, entries) => {
    const answer = runInNewContext(readDraftsScript, { location: { origin }, sessionStorage: Object.assign(new Storage(), Object.fromEntries(entries)) });
    return answer && JSON.parse(JSON.stringify(answer));
  };
  const others = [['opendoc:export:report', 'x'], ['opendoc:open-editor:report', 'x'], ['opendoc:filling-in:report', 'x']];
  assert.deepEqual(ask('app://opendoc', [draft, ...others, receipt, refused, comment, rewording, brief]), [draft, receipt, refused, comment, rewording, brief]);
  assert.deepEqual(ask('app://opendoc', others), []);
  assert.equal(ask('app://shell', []), null);
});
