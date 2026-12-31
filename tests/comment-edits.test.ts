// The new wording of a saved comment that was typed and not saved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCommentEditStore } from '../src/app/commentEdits';

function storage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}
const one = { id: 'one', text: 'Shorter, please.', was: 'Shorter.' }, two = { id: 'two', text: 'سطر واحد', was: 'سطران' };

test('each comment keeps its own wording, for a fresh page too, and the last one typed is the one to show', () => {
  const session = storage(), edits = createCommentEditStore(() => session);
  edits.keep('report', one);
  edits.keep('report', two);
  assert.deepEqual(edits.last('report'), two);
  edits.keep('report', { ...one, text: 'Shorter, please!' });
  const fresh = createCommentEditStore(() => session);
  assert.deepEqual(fresh.read('report'), [two, { ...one, text: 'Shorter, please!' }]);
  assert.equal(fresh.last('report')?.id, 'one');
  assert.equal(fresh.last('article'), null);
  fresh.drop('report', 'one');
  assert.deepEqual(fresh.last('report'), two);
  fresh.drop('report', 'two');
  assert.deepEqual([...session.values], []);
});

test('an empty field and the wording the comment had are nothing to keep', () => {
  const session = storage(), edits = createCommentEditStore(() => session);
  for (const text of [one.was, ` ${one.was}\n`, '', '  \n']) {
    edits.keep('report', one);
    edits.keep('report', { ...one, text });
    assert.equal(edits.last('report'), null);
    assert.deepEqual([...session.values], []);
  }
});

test('after somebody else changed the comment, its first wording is one to keep, and the new one is not', () => {
  const session = storage(), edits = createCommentEditStore(() => session);
  edits.keep('report', { ...one, text: one.was }, 'Changed by the agent.');
  assert.deepEqual(edits.last('report'), { ...one, text: one.was });
  edits.keep('report', { ...one, text: 'Changed by the agent. ' }, 'Changed by the agent.');
  assert.equal(edits.last('report'), null);
});

test('each change is reported once it can be read, for the copy that the desktop app keeps, and nothing else is', () => {
  const session = storage(), seen: (string | null)[] = [];
  const edits = createCommentEditStore(() => session, undefined, () => { seen.push(session.getItem('opendoc:comment-edits:report')); });
  edits.keep('report', { ...one, text: one.was });
  edits.drop('report', 'one');
  assert.deepEqual(seen, []);
  edits.keep('report', one);
  edits.drop('report', 'one');
  assert.deepEqual(seen, [JSON.stringify([one]), null]);
});

test('a wording that its comment has by now is no longer kept, and the others are', () => {
  const session = storage(), edits = createCommentEditStore(() => session);
  edits.keep('report', { ...one, text: `${one.text} ` });
  edits.keep('report', two);
  assert.deepEqual(edits.settle('report', [{ id: 'one', text: one.was }, { id: 'two', text: one.text }]), []);
  assert.deepEqual(edits.settle('report', [{ id: 'one', text: one.text }, { id: 'two', text: two.was }]), ['one']);
  assert.deepEqual(createCommentEditStore(() => session).read('report'), [two]);
});

test('damaged data gives nothing, and without storage the page still has the words', () => {
  const read = (value: string) => createCommentEditStore(() => ({ getItem: () => value, setItem: () => {}, removeItem: () => {} })).read('report');
  for (const value of ['{', 'null', '{"id":"one"}', '"one"', '42']) assert.deepEqual(read(value), [], value);
  assert.deepEqual(read(JSON.stringify([null, 7, { id: 'one' }, { ...one, text: 'x'.repeat(8001) }, { ...two, more: 1 }])), [two]);
  const off = createCommentEditStore(() => { throw new Error('Storage is unavailable'); });
  off.keep('report', one);
  assert.deepEqual(off.last('report'), one);
});
