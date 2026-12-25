import test from 'node:test';
import assert from 'node:assert/strict';
import { noticeName, quietMs, WorkWatch, workingQuietMs, type WatchedDocument } from '../src/app/workWatch';
import { parseRounds, roundLifetime } from '../src/app/commentRounds';

const start = Date.UTC(2026, 9, 2, 9);
const doc = (id: string, change: Partial<WatchedDocument> = {}): WatchedDocument => ({ id, name: id === 'report' ? 'Report' : id, status: 'ready', hash: 'a', updatedAt: '2026-10-02T09:00:00Z', final: false, draft: false, ...change });
const titles = (watch: WorkWatch, now: number) => watch.due(now).map(notice => notice.title);
/** The source was saved and rendered anew. */
const edit = (mark: string): Partial<WatchedDocument> => ({ hash: mark, updatedAt: mark });
/** A library that was loaded once, with the user away. */
function away(...documents: WatchedDocument[]) {
  const watch = new WorkWatch(true);
  watch.update(documents, start);
  watch.focus(false);
  return watch;
}

test('a document asked for is ready when it settles, not when its folder appears', () => {
  const watch = away(doc('welcome'));
  watch.update([doc('welcome'), doc('report', { status: 'rendering', hash: undefined })], start + 1000);
  watch.expect('report');
  assert.deepEqual(titles(watch, start + 10 * quietMs), [], 'still rendering');
  watch.update([doc('welcome'), doc('report', { hash: 'scaffold' })], start + 2000);
  assert.equal(watch.nextAt(), start + 2000 + quietMs);
  assert.deepEqual(titles(watch, start + quietMs), []);
  // The agent writes on: the two minutes start again.
  watch.update([doc('welcome'), doc('report', { hash: 'draft', updatedAt: '2026-10-02T09:01:00Z' })], start + 60_000);
  assert.deepEqual(titles(watch, start + 2000 + quietMs), []);
  assert.deepEqual(watch.due(start + 60_000 + quietMs), [{ title: 'Report is ready', body: 'Click to open it.', documentId: 'report' }]);
  assert.equal(watch.nextAt(), null);
  watch.expect('report');
  assert.deepEqual(titles(watch, start + 100 * quietMs), [], 'said once, though the card stays a while');
});

test('a new document under the ID of a deleted one is ready in its own time', () => {
  const watch = away();
  watch.update([doc('report')], start);
  watch.expect('report');
  assert.deepEqual(titles(watch, start + quietMs), ['Report is ready']);
  watch.takeSettled();
  watch.update([], start + 2 * quietMs);
  const again = start + 3 * quietMs;
  watch.update([doc('report', { updatedAt: '2026-10-02T09:06:00Z' })], again);
  watch.expect('report');
  assert.deepEqual(titles(watch, again), [], 'the agent is still at it');
  assert.deepEqual(titles(watch, again + quietMs), ['Report is ready']);
  assert.deepEqual(watch.takeSettled(), ['report']);
});

test('the final status says it at once, and a draft gets longer before quiet counts', () => {
  const watch = away();
  watch.update([doc('report', { draft: true }), doc('deck')], start);
  watch.expect('report');
  assert.deepEqual(titles(watch, start + quietMs), [], 'the skill marks a draft before writing: two quiet minutes are not the end');
  assert.equal(watch.nextAt(), start + workingQuietMs);
  watch.update([doc('report', { final: true }), doc('deck')], start + quietMs);
  assert.deepEqual(titles(watch, start + quietMs), ['Report is ready']);

  const draft = away(doc('report', { draft: true }));
  draft.expect('report');
  assert.deepEqual(titles(draft, start + workingQuietMs), ['Report is ready'], 'a skill that never finished still ends');

  const saved = new WorkWatch(false);
  saved.update([doc('report', { updatedAt: '2026-10-02T08:55:00Z' })], start);
  saved.expect('report');
  assert.deepEqual(titles(saved, start), ['Report is ready'], 'finished while the page was closed: its quiet began with its last change');
});

test('a draft with an error is not ready, and is said once the agent has left it alone for ten minutes', () => {
  const broken = { status: 'error' as const, final: true };
  const watch = away(doc('report', broken));
  watch.expect('report');
  assert.deepEqual(titles(watch, start + workingQuietMs - 1), []);
  // The library is loaded again for something else, which does not start the wait anew; the agent's next attempt does.
  watch.update([doc('report', broken), doc('deck')], start + quietMs);
  assert.equal(watch.nextAt(), start + workingQuietMs);
  watch.update([doc('report', { ...broken, updatedAt: 'b' }), doc('deck')], start + quietMs);
  assert.deepEqual(titles(watch, start + workingQuietMs), []);
  assert.deepEqual(watch.due(start + quietMs + workingQuietMs), [{ title: 'Report needs attention', body: 'Its latest version has an error. Click to open it.', documentId: 'report' }]);
  assert.deepEqual(watch.takeSettled(), ['report']);

  const mended = away(doc('report'));
  mended.update([doc('report', { ...edit('b'), status: 'error' })], start + 1);
  mended.update([doc('report', edit('c'))], start + quietMs);
  assert.deepEqual(titles(mended, start + workingQuietMs), ['Report was updated']);
});

test('what settles while the user is looking is not said later', () => {
  const watch = new WorkWatch(true);
  watch.update([doc('report', { final: true })], start);
  watch.expect('report');
  assert.deepEqual(titles(watch, start), []);
  watch.focus(false);
  assert.deepEqual(titles(watch, start + workingQuietMs), []);
});

test('a change while the user is away is said once, after two quiet minutes, and again only after the user has been back', () => {
  const watch = away(doc('report'));
  watch.update([doc('report', edit('b'))], start + 1000);
  assert.equal(watch.nextAt(), start + 1000 + quietMs);
  assert.deepEqual(titles(watch, start + quietMs), []);
  assert.deepEqual(titles(watch, start + 1000 + quietMs), ['Report was updated']);
  watch.update([doc('report', edit('c'))], start + 10 * quietMs);
  assert.deepEqual(titles(watch, start + 20 * quietMs), []);
  watch.focus(true);
  watch.focus(false);
  assert.deepEqual(titles(watch, start + 30 * quietMs), [], 'what the user came back to is seen');
  watch.update([doc('report', edit('d'))], start + 31 * quietMs);
  assert.deepEqual(titles(watch, start + 32 * quietMs), ['Report was updated']);
});

test('a change the user was there for, a first render and a new document are not updates', () => {
  const present = new WorkWatch(true);
  present.update([doc('report')], start);
  present.update([doc('report', edit('b'))], start + 1);
  present.focus(false);
  assert.deepEqual(titles(present, start + workingQuietMs), []);

  const starting = away(doc('report', { status: 'rendering', hash: undefined }));
  starting.update([doc('report')], start + 1);
  starting.update([doc('report', { status: 'rendering', hash: undefined }), doc('new')], start + 2);
  starting.update([doc('report'), doc('new')], start + 3);
  assert.deepEqual(titles(starting, start + workingQuietMs), [], 'a re-render of the same content and a document nobody asked for');

  // The same source rendered to other bytes, and a status change alone.
  starting.update([doc('report', { hash: 'again' }), doc('new')], start + 3);
  starting.update([doc('report', { final: true }), doc('new')], start + 4);
  assert.deepEqual(titles(starting, start + workingQuietMs), []);
});

test('many updates at once are said as one', () => {
  const ids = ['a', 'b', 'c', 'd'];
  const watch = away(...ids.map(id => doc(id)));
  watch.update(ids.map(id => doc(id, edit('b'))), start);
  assert.deepEqual(watch.due(start + quietMs), [{ title: '4 documents were updated', body: 'Click to open OpenDoc.' }]);
});

test('a round is said when every one of its comments is resolved, and nothing else is said about that document', () => {
  const watch = away(doc('report'));
  watch.round('report', ['1', '2', '3', '4'], start);
  const rows = (status: string, ...ids: string[]) => ids.map(id => ({ id, status }));
  watch.update([doc('report', edit('b'))], start);
  assert.deepEqual(titles(watch, start + quietMs), [], 'the agent is still on the round: two minutes are not the end of it');
  assert.deepEqual(watch.comments('report', [...rows('resolved', '1', '2'), ...rows('open', '3', '4', '9')], start), { done: false });
  const { done, notice } = watch.comments('report', [...rows('resolved', '1', '2', '3', '4'), ...rows('open', '9')], start);
  assert.equal(done, true);
  assert.deepEqual(notice, { title: '4 comments resolved in Report', body: 'Click to see the changes.', documentId: 'report' });
  watch.update([doc('report', edit('c'))], start + quietMs);
  assert.deepEqual(titles(watch, start + 10 * quietMs), []);

  watch.round('report', ['5'], start + 1);
  assert.equal(watch.comments('report', rows('resolved', '5'), start + 1).notice?.title, '1 comment resolved in Report');
  // A comment the user deleted is not waited for; a round with nothing resolved says nothing.
  watch.round('report', ['6'], start + 2);
  assert.deepEqual(watch.comments('report', [], start + 2), { done: true });
  watch.focus(true);
  watch.round('report', ['7'], start + 3);
  assert.deepEqual(watch.comments('report', rows('resolved', '7'), start + 3), { done: true });
});

test('a round with comments the agent left open is said after ten quiet minutes, once, and again when the rest is done', () => {
  const rows = (resolved: number, open: number) => [...Array(resolved + open).keys()].map(index => ({ id: String(index), status: index < resolved ? 'resolved' : 'open' }));
  const ids = rows(0, 5).map(row => row.id);
  const watch = away(doc('report'));
  watch.round('report', ids, start);
  watch.comments('report', rows(3, 2), start + quietMs);
  // One more: the ten minutes start again.
  watch.comments('report', rows(4, 1), start + workingQuietMs);
  watch.round('report', ids, start);
  watch.comments('report', rows(4, 1), start + workingQuietMs + 1);
  assert.equal(watch.nextAt(), start + 2 * workingQuietMs);
  assert.deepEqual(titles(watch, start + 2 * workingQuietMs - 1), []);
  assert.deepEqual(watch.due(start + 2 * workingQuietMs), [{ title: '4 of 5 comments resolved in Report', body: '1 is still open. Click to see the changes.', documentId: 'report' }]);
  watch.focus(true); watch.focus(false);
  assert.equal(watch.nextAt(), null);
  assert.equal(watch.comments('report', rows(5, 0), start + 3 * workingQuietMs).notice?.title, '5 comments resolved in Report');

  // What the user was there for, and what an older load of the page may have said, is not said.
  const seen = away(doc('report'));
  seen.round('report', ids, start);
  seen.focus(true);
  seen.comments('report', rows(4, 1), start);
  seen.focus(false);
  assert.deepEqual(titles(seen, start + 2 * workingQuietMs), []);
  const older = away(doc('report'));
  older.round('report', ids, start - 1);
  older.comments('report', rows(4, 1), start);
  assert.deepEqual(titles(older, start + 2 * workingQuietMs), []);
});

test('titles are the user’s own words as one plain line, cut, with Arabic kept in its own direction', () => {
  assert.equal(noticeName('  Q2\n\treport\u202e  '), 'Q2 report');
  assert.equal(noticeName('تقرير الربع Q2'), '\u200e\u2068تقرير الربع Q2\u2069');
  assert.equal([...noticeName('😀'.repeat(200))].length, 80);
  assert.ok(noticeName('x'.repeat(200)).endsWith('…'));
});

test('rounds are kept for a day, and damaged storage is nothing', () => {
  const round = { documentId: 'report', commentIds: ['1'], at: start };
  assert.deepEqual(parseRounds(JSON.stringify([round]), start + 1000), [round]);
  assert.deepEqual(parseRounds(JSON.stringify([round]), start + roundLifetime), []);
  for (const text of [null, '', 'x', '{}', '[1,null,{}]']) assert.deepEqual(parseRounds(text, start), []);
});

test('a settled document is handed back once, so it can be kept beyond a reload, said or not', () => {
  const watch = away(doc('welcome'), doc('report', { final: true }), doc('deck', { final: true }));
  watch.expect('report');
  assert.deepEqual(watch.takeSettled(), []);
  assert.deepEqual(titles(watch, start), ['Report is ready']);
  assert.deepEqual(watch.takeSettled(), ['report']);
  assert.deepEqual(watch.takeSettled(), []);
  watch.focus(true);
  watch.expect('deck');
  assert.deepEqual(titles(watch, start), []);
  assert.deepEqual(watch.takeSettled(), ['deck'], 'the user was there for it');
});
