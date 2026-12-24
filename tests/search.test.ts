import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fixture, source, until } from './helpers';
import { searchDocuments, searchWarmer, type Searchable } from '../src/server/search';
import { findInUnits, findUnits } from '../src/app/findInDocument';
import { runDocumentsCli } from '../src/server/documents-cli';
import { prepareOpenDocService } from '../src/server/service';

/** A rendered document as far as the search reads it: blocks in order, and the pages each one is drawn on. */
function rendered(id: string, blocks: Record<string, [text: string, ...pages: number[]]>, extra: Partial<Searchable> & { textTargets?: unknown[] } = {}): Searchable {
  const count = Math.max(1, ...Object.values(blocks).flatMap(([, ...pages]) => pages));
  const pages = Array.from({ length: count }, (_, page) => ({ fragments: Object.entries(blocks).filter(([, [, ...on]]) => (on.length ? on : [1]).includes(page + 1)).map(([block]) => ({ id: block })) }));
  const { textTargets, ...state } = extra;
  return { id, status: 'ready', format: 'document', projectId: 'one', artifact: { meta: { title: `Title of ${id}` }, blocks: Object.fromEntries(Object.entries(blocks).map(([block, [text]]) => [block, { kind: 'paragraph', text }])), pages, textTargets } as never, ...state };
}
const marked = (parts: { text: string; match?: true }[]) => parts.map(part => part.match ? `[${part.text}]` : part.text).join('');

test('finds words the way they are typed, counts every match, and quotes the line around the first', () => {
  const long = `${'Opening words. '.repeat(10)}The   Budget\nwas approved. ${'Closing words. '.repeat(10)}`;
  const answer = searchDocuments([
    rendered('one', { a: [long, 2], b: ['A second budget, and a third BUDGET.', 3] }),
    rendered('two', { a: ['Nothing to see.'] }),
    rendered('arabic', { a: ['ناقشت اللَّجنة المعايير، ثم اجتمعت اللجنة مرة أخرى.'] }, { format: 'presentation', name: 'محضر' }),
  ], 'budget');
  assert.deepEqual(answer.results.map(result => [result.id, result.name, result.matches]), [['one', 'Title of one', 3]]);
  const [first, second] = answer.results[0].snippets;
  assert.equal(first.page, 2);
  assert.match(marked(first.parts), /^….*Opening words\. The \[Budget\] was approved\. Closing.*…$/);
  assert.ok(marked(first.parts).length < 150, 'One line, not the paragraph.');
  assert.doesNotMatch(marked(first.parts), /^…\S*ords|Closin…$/, 'Cut between words.');
  assert.equal(marked(second.parts), 'A second [budget], and a third [BUDGET].');
  assert.equal(answer.results[0].snippets.length, 2, 'A match already marked needs no line of its own.');

  const arabic = searchDocuments([rendered('arabic', { a: ['ناقشت اللَّجنة المعايير، ثم اجتمعت اللجنة مرة أخرى.'] }, { format: 'presentation', name: 'محضر' })], 'اللجنه').results[0];
  assert.deepEqual([arabic.name, arabic.format, arabic.matches], ['محضر', 'presentation', 2]);
  assert.equal(marked(arabic.snippets[0].parts), 'ناقشت [اللَّجنة] المعايير، ثم اجتمعت [اللجنة] مرة أخرى.');
});

test('never splits a character, stops at three lines and fifty documents, and starts at two characters', () => {
  const states = Array.from({ length: 60 }, (_, index) => rendered(`doc-${String(index).padStart(2, '0')}`, Object.fromEntries(Array.from({ length: index === 7 ? 5 : 1 }, (_, block) => [`b${block}`, ['needle']]))));
  const answer = searchDocuments(states, 'needle');
  assert.deepEqual([answer.results.length, answer.total], [50, 60]);
  assert.deepEqual([answer.results[0].id, answer.results[0].matches, answer.results[0].snippets.length], ['doc-07', 5, 3], 'Most matches first.');
  for (const query of ['n', ' n ', '  ', '']) assert.equal(searchDocuments(states, query).total, 0, JSON.stringify(query));
  const emoji = `${'😀'.repeat(60)}needle${'😀'.repeat(60)}`;
  assert.ok(searchDocuments([rendered('e', { a: [emoji] })], 'needle').results[0].snippets[0].parts.every(part => !/\p{Surrogate}/u.test(part.text)));
});

test('a match over two blocks is none, and each block counts its own words once', () => {
  const answer = searchDocuments([rendered('a', { section: ['Heading words'], child: ['nested words'] })], 'words nested');
  assert.equal(answer.total, 0);
  assert.equal(searchDocuments([rendered('a', { section: ['Heading'], child: ['nested words'] })], 'nested').results[0].matches, 1);
});

test('a block that runs over pages says the page its match is laid out on', () => {
  const text = 'first part of a long paragraph, and at the end the needle.';
  const at = text.indexOf('the end');
  const state = rendered('a', { p: [text, 1, 2] }, { textTargets: [{ blockId: 'p', text, lines: [{ page: 1, start: 0, end: at }, { page: 2, start: at, end: text.length }] }] });
  assert.equal(searchDocuments([state], 'needle').results[0].snippets[0].page, 2);
});

test('the page’s filters choose before the fifty are taken', () => {
  const states = Array.from({ length: 60 }, (_, index) => rendered(`doc-${index}`, { p: ['needle '.repeat(index < 55 ? 2 : 1)] }));
  const answer = searchDocuments([...states, { id: 'new', status: 'rendering' }], 'needle', undefined, new Set(['doc-57', 'doc-3']));
  assert.deepEqual([answer.total, answer.results.map(result => result.id), answer.unsearched.rendering], [2, ['doc-3', 'doc-57'], 0]);
});

test('matches what the find bar matches: a block’s text fields one by one, and only words whose block is on a page', () => {
  const lines = (text: string, page: number) => [{ page, start: 0, end: text.length }];
  const field = (blockId: string, text: string, page?: number) => ({ blockId, text, lines: page ? lines(text, page) : [] });
  const state = rendered('a', { table: ['Item Hours Research 237', 1, 2], capitals: ['QUIET WORDS', 2], plain: ['A plain plate', 2] }, {
    textTargets: [field('table', 'Research', 2), field('table', '237', 2), field('table', 'Item', 1), field('table', 'Hours', 1),
      field('capitals', 'quiet words'), field('cut', 'never drawn'), { blockId: 'table', text: 'Seen and unseen', lines: [{ page: 2, start: 0, end: 4 }] }],
  });
  const total = (query: string) => searchDocuments([state], query).results[0]?.matches ?? 0;
  // Two cells side by side are not a phrase, and a block that is on no page cannot be shown.
  assert.deepEqual(['Item Hours', 'Research 237', 'never'].map(total), [0, 0, 0]);
  assert.deepEqual(['hours', 'plain', 'seen'].map(total), [1, 1, 2]);
  // The layout names no lines for words a style sets in capitals. They are on the page all the same, where their block is.
  assert.deepEqual(searchDocuments([state], 'quiet').results[0].snippets.map(snippet => [snippet.page, marked(snippet.parts)]), [[2, '[quiet] words']]);
  const units = findUnits(state.artifact!);
  for (const query of ['Item Hours', 'never', 'hours', 'seen', 'quiet', 'plain', 'se', 'ar', 'ou', 're']) assert.equal(total(query), findInUnits(units, query).length, query);
  // The first line quoted is the first by page, where the find bar starts too.
  assert.deepEqual(searchDocuments([state], 'se').results[0].snippets.map(snippet => [snippet.page, marked(snippet.parts)]), [[2, 'Re[se]arch'], [2, '[Se]en and un[se]en']]);
  assert.deepEqual(searchDocuments([state], 'ar').results[0].snippets.map(snippet => snippet.page), [2]);
  assert.deepEqual(searchDocuments([state], 'ou').results[0].snippets.map(snippet => snippet.page), [1]);
});

test('counts what it could not look in, and searches one project when asked', () => {
  const states: Searchable[] = [
    rendered('a', { p: ['needle'] }), rendered('b', { p: ['needle'] }, { projectId: 'two' }),
    { id: 'new', status: 'rendering', projectId: 'one' }, { id: 'broken', status: 'error', projectId: 'two' },
    // A document that fails now is still searched in its last good render.
    rendered('stale', { p: ['needle'] }, { status: 'error' }),
  ];
  assert.deepEqual(searchDocuments(states, 'needle').unsearched, { rendering: 1, failed: 1 });
  assert.equal(searchDocuments(states, 'needle').total, 3);
  const one = searchDocuments(states, 'needle', 'two');
  assert.deepEqual([one.results.map(result => result.id), one.unsearched], [['b'], { rendering: 0, failed: 1 }]);
});

test('a new render is read in place of the old one, and warming folds it ahead of the search', async () => {
  const state = rendered('a', { p: ['before'] });
  assert.equal(searchDocuments([state], 'before').total, 1);
  state.artifact = rendered('a', { p: ['after'] }).artifact;
  assert.deepEqual([searchDocuments([state], 'before').total, searchDocuments([state], 'after').total], [0, 1]);
  let read = 0;
  const cold = rendered('b', { p: ['warm me'] });
  const blocks = cold.artifact!.blocks;
  Object.defineProperty(cold.artifact, 'blocks', { get: () => { read++; return blocks; } });
  const warm = searchWarmer(() => [cold]);
  warm(); warm();
  await until(() => read === 1);
  assert.equal(searchDocuments([cold], 'warm').total, 1);
  assert.equal(read, 1, 'Folded once.');
});

test('documents search renders and answers like the app', { timeout: 120_000 }, async t => {
  const f = await fixture();
  const lines: string[] = [];
  t.mock.method(console, 'log', (line: string) => { lines.push(line); });
  const run = async (...args: string[]) => { lines.length = 0; await runDocumentsCli(args, f.root); return lines.join('\n'); };
  try {
    await mkdir(resolve(f.root, 'documents/broken'));
    await writeFile(resolve(f.root, 'documents/broken/index.tsx'), 'export default =');
    const answer = JSON.parse(await run('search', 'stable', 'paragraph', '--json'));
    assert.deepEqual([answer.query, answer.total, answer.results[0].id, answer.results[0].matches, answer.unsearched], ['stable paragraph', 1, 'proof', 1, { rendering: 0, failed: 1 }]);
    assert.match(await run('search', 'STABLE PARAGRAPH'), /1 document contains “STABLE PARAGRAPH”:\nproof {2}Proof document {2}\(1 match\)\n {2}page 1: .*A stable paragraph.*\n1 document could not be searched/);
    assert.equal(JSON.parse(await run('search', 'stable', '--project', 'test-project', '--json')).unsearched.failed, 0);
    await assert.rejects(run('search', 'stable', '--project', 'gone'), /no longer exists/);
    await assert.rejects(run('search', 's'), /2 to 200/);
    assert.deepEqual(await readdir(resolve(f.root, '.opendoc/renders')), [], 'Its renders are removed.');
  } finally { await f.cleanup(); }
});

test('GET /api/search answers from the service’s renders, read-only too', { timeout: 120_000 }, async () => {
  const f = await fixture();
  await writeFile(f.entry, source());
  const client = (_req: IncomingMessage, res: ServerResponse) => { res.end('client'); };
  const prepared = await prepareOpenDocService({ root: f.root, production: false, client, readOnly: { reason: 'newer-patch', message: 'Read only.' } });
  await prepared.start();
  const { service } = prepared;
  const server = createServer((req, res) => { service.handle(req, res).catch(() => {}); });
  await new Promise<void>(accept => server.listen(0, '127.0.0.1', accept));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const search = (query: string) => fetch(`${origin}/api/search?${query}`);
  try {
    await until(async () => (await fetch(`${origin}/api/documents/proof`).then(r => r.json())).status === 'ready');
    const answer = await (await search('q=stable+paragraph&project=test-project')).json();
    assert.deepEqual([answer.total, answer.results[0].id, answer.results[0].snippets[0].page], [1, 'proof', 1]);
    assert.equal((await (await search('q=stable&project=other')).json()).total, 0);
    assert.equal((await (await search('q=stable&only=proof,other')).json()).total, 1);
    for (const only of ['other', '']) assert.equal((await (await search(`q=stable&only=${only}`)).json()).total, 0, only);
    assert.equal((await search(`q=${'a'.repeat(201)}`)).status, 400);
    assert.equal((await search('q=ab&project=Not+one')).status, 400);
    assert.equal((await (await search('')).json()).total, 0);
  } finally {
    server.closeAllConnections(); server.close();
    await service.close(); await f.cleanup();
  }
});
