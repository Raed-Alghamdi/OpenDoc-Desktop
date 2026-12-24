import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import test from 'node:test';
import { coversMatch, currentMatch, findInUnits, findUnits, layoutBoxes, matchLabel, matchPages, sameOccurrence } from '../src/app/findInDocument';
import { renderEntry } from '../src/server/render';
import { searchDocuments } from '../src/server/search';
import type { RenderArtifact } from '../src/shared/types';
import { fixture, source } from './helpers';

const line = (page: number, start: number, end: number, y = 10) => ({ page, start, end, x: 10, y, width: 100, height: 12, text: '' });
const target = (id: string, blockId: string, text: string, lines: ReturnType<typeof line>[]) => ({ id, blockId, slot: 'children', text, runs: [], lines, stable: true });
const artifact = (targets: ReturnType<typeof target>[], blocks: Record<string, string> = {}, fragments: string[][] = [[], []]) => ({
  textTargets: targets,
  blocks: Object.fromEntries(Object.entries(blocks).map(([id, text]) => [id, { id, kind: 'block', text }])),
  pages: fragments.map(ids => ({ width: 600, height: 800, fragments: ids.map(id => ({ id, x: 1, y: 2, width: 3, height: 4 })) })),
}) as unknown as RenderArtifact;

test('matches follow the pages, and a repeated table header counts once', () => {
  const units = findUnits(artifact([
    target('later', 'b', 'Word on two', [line(2, 0, 11)]),
    target('head', 't', 'Word header', [line(1, 0, 11), line(2, 0, 11)]),
  ]));
  const matches = findInUnits(units, 'word');
  assert.deepEqual(matches.map(match => [match.unit.blockId, match.page]), [['t', 1], ['b', 2]]);
  assert.deepEqual(matchPages(matches[0]), [1, 2]);
  assert.equal(layoutBoxes(artifact([]), matches[0], 2).length, 1);
});

test('a match on the second line of a paragraph is on that line\'s page', () => {
  const [match] = findInUnits(findUnits(artifact([target('p', 'p', 'first line second', [line(1, 0, 11), line(2, 11, 17, 40)])])), 'second');
  assert.equal(match.page, 2);
  assert.deepEqual(layoutBoxes(artifact([]), match, 2), [{ x: 10, y: 40, width: 100, height: 12 }]);
});

test('a page number not yet filled in is neither found nor read out, and the words around it keep their places', () => {
  const artifact = { pages: [{ fragments: [{ id: 'number' }, { id: 'footer' }] }], blocks: { number: { text: '{{pageNumber}} / {{totalPages}}' }, footer: { text: 'Page {{pageNumber}} of the report' } } } as unknown as RenderArtifact;
  const units = findUnits(artifact);
  assert.deepEqual(units.map(unit => unit.text), [`Page ${' '.repeat(14)} of the report`]);
  assert.equal(findInUnits(units, 'pageNumber').length, 0);
  assert.equal(findInUnits(units, 'report')[0].start, 'Page {{pageNumber}} of the '.length);
});

test('a block with text targets is not searched twice; one without uses its own text on its own page', () => {
  const made = artifact([target('p', 'p', 'alpha', [line(1, 0, 5)])], { p: 'alpha', chart: 'alpha', gone: 'alpha' }, [['p'], ['chart']]);
  const matches = findInUnits(findUnits(made), 'alpha');
  assert.deepEqual(matches.map(match => [match.unit.key, match.page]), [['text:p', 1], ['block:chart', 2]]);
  assert.deepEqual(layoutBoxes(made, matches[1], 2), [{ x: 1, y: 2, width: 3, height: 4 }]);
});

test('text whose lines the layout could not name is still found, and marked by its block', () => {
  const made = artifact([target('p', 'p', 'quiet words', []), target('gone', 'gone', 'quiet', [])], { p: 'QUIET WORDS' }, [[], ['p']]);
  const matches = findInUnits(findUnits(made), 'quiet');
  assert.deepEqual(matches.map(match => [match.unit.key, match.page]), [['text:p', 2]], 'a block on no page is not a match');
  assert.deepEqual(matchPages(matches[0]), [2]);
  assert.deepEqual(layoutBoxes(made, matches[0], 2), [{ x: 1, y: 2, width: 3, height: 4 }]);
});

test('the current match stays with its words when the document changes, and starts from the page being read', () => {
  const before = findInUnits(findUnits(artifact([target('a', 'a', 'cat', [line(1, 0, 3)]), target('b', 'b', 'a cat', [line(2, 0, 5)])])), 'cat');
  assert.equal(currentMatch(before, { page: 2 }), 1);
  assert.equal(currentMatch(before, { page: 3 }), 0, 'past the last page wraps');
  const after = findInUnits(findUnits(artifact([target('a', 'a', 'cat cat', [line(1, 0, 7)]), target('b', 'b', 'now a cat', [line(2, 0, 9)])])), 'cat');
  assert.equal(currentMatch(after, { key: 'text:b', start: 2, page: 2 }), 2);
  assert.equal(currentMatch(after, { key: 'text:gone', start: 0, page: 2 }), 2);
  assert.equal(currentMatch([], { page: 1 }), -1);
});

test('a highlight follows the text layer only when it proves the whole match', () => {
  const [match] = findInUnits(findUnits(artifact([target('p', 'p', 'two words', [line(1, 0, 9)])])), 'two words');
  assert.equal(coversMatch(match, 1, [{ start: 0, end: 3 }, { start: 4, end: 9 }]), true);
  assert.equal(coversMatch(match, 1, [{ start: 0, end: 3 }]), false);
});

test('the count says what was found', () => {
  assert.equal(matchLabel('a', 2, 17), '3 of 17');
  assert.equal(matchLabel('a', -1, 0), 'No matches');
  assert.equal(matchLabel('  ', -1, 0), '');
});

test('in a real render, words in nested blocks are found once, as the author wrote them', async () => {
  const workspace = await fixture();
  try {
    await writeFile(workspace.entry, source(`
      <Section id="outer" title="Outer title" lead="Outer lead"><Callout id="note" title="Aside"><Paragraph id="inner">A zanzibar nested three deep.</Paragraph></Callout></Section>
      <Paragraph id="shout" style={{ textTransform: 'uppercase' }}>shouted quokka words</Paragraph>
      <Paragraph id="arabic" style={{ direction: 'rtl' }}>اللُّغَةُ العربيّة جميلة</Paragraph>
    `).replace('Document,', 'Document,Section,Callout,'));
    const { artifact } = await renderEntry(workspace.root, workspace.entry, 'proof', 60_000);
    const units = findUnits(artifact);
    assert.deepEqual(findInUnits(units, 'zanzibar').map(match => [match.unit.blockId, match.page]), [['inner', 1]]);
    assert.equal(findInUnits(units, 'اللغه العربيه').length, 1);
    assert.equal(findInUnits(units, 'office efficiency').length, 1);
    assert.deepEqual(findInUnits(units, 'quokka').map(match => [match.unit.blockId, match.page]), [['shout', 1]], 'capitals set by a style');
    // The search inside all documents opens the reader at these words, so it has to count what the bar will find.
    for (const query of ['zanzibar', 'quokka', 'اللغه', 'office efficiency', 'outer', 'aside', 'source', 'proof', 'an', 'ed']) {
      const [found] = searchDocuments([{ id: 'proof', status: 'ready', artifact }], query).results;
      const matches = findInUnits(units, query);
      assert.equal(found?.matches ?? 0, matches.length, query);
      if (found) assert.equal(found.snippets[0].page, matches[0].page, query);
    }
  } finally { await workspace.cleanup(); }
});

test('a match on a line the PDF hands over with its full stop first is still placed by its order in the line', () => {
  const line = 'الكبد والكلى ثم الكبد الأخير.';
  const drawn = '.الكبد والكلى ثم الكبد الأخير';
  const second = line.lastIndexOf('الكبد');
  assert.deepEqual(sameOccurrence(line, second, second + 5, drawn), { start: second + 1, end: second + 6 });
  assert.equal(sameOccurrence(line, second, second + 5, '.الكبد فقط'), undefined, 'not when the drawn text holds another number of them');
});
