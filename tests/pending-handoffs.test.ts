import test from 'node:test';
import assert from 'node:assert/strict';
import { belongsHere, briefExcerpt, filteredHandoffs, forgetDocument, ignoreDocument, handoffLifetime, markSettled, parseHandoffs, pendingHandoffs, savePendingHandoffs, readyLifetime, reconcileHandoffs, recordHandoff, visibleHandoffs, type HandoffDocument, type PendingHandoff } from '../src/app/pendingHandoffStore';

const start = Date.UTC(2026, 9, 2, 9);
const workspace = [
  { id: 'welcome', projectId: 'getting-started', format: 'document' as const },
  { id: 'q2-report', projectId: 'client-work', format: 'document' as const },
];
function handoff(overrides: Partial<PendingHandoff> = {}): PendingHandoff {
  return { id: 'a', copiedAt: start, format: 'document', projectId: 'client-work', projectName: 'Client work', brief: 'A board summary', prompt: 'Create a document…', knownIds: workspace.map(item => item.id), ...overrides };
}

test('a handoff waits until a new document appears in its project', () => {
  const waiting = [handoff()];
  const unchanged = reconcileHandoffs(waiting, workspace, start + 60_000);
  assert.equal(unchanged.handoffs, waiting, 'Nothing new keeps the same list, so nothing is saved');
  assert.deepEqual(unchanged.resolved, []);

  const elsewhere = reconcileHandoffs(waiting, [...workspace, { id: 'other', projectId: 'getting-started', format: 'document' }], start + 60_000);
  assert.equal(elsewhere.resolved.length, 0, 'A new document in another project is not the answer');

  const now = start + 120_000;
  const arrived = reconcileHandoffs(waiting, [...workspace, { id: 'board-summary', projectId: 'client-work', format: 'document' }], now);
  assert.deepEqual(arrived.resolved.map(item => [item.documentId, item.resolvedAt]), [['board-summary', now]]);
  assert.equal(arrived.handoffs[0].documentId, 'board-summary');
  assert.equal(reconcileHandoffs(arrived.handoffs, [...workspace, { id: 'board-summary', projectId: 'client-work' }], now + 1000).resolved.length, 0, 'A resolved handoff resolves once');
});

test('documents that existed when the prompt was copied never count, even when moved into the project', () => {
  const moved = workspace.map(item => item.id === 'welcome' ? { ...item, projectId: 'client-work' } : item);
  assert.equal(reconcileHandoffs([handoff()], moved, start + 1000).resolved.length, 0);
});

test('each new document answers one handoff, oldest first, preferring the requested format', () => {
  const deck = handoff({ id: 'deck', format: 'presentation', copiedAt: start + 10 });
  const report = handoff({ id: 'report', copiedAt: start + 20 });
  const later = handoff({ id: 'later', copiedAt: start + 30 });
  const added = [...workspace, { id: 'new-report', projectId: 'client-work', format: 'document' as const }, { id: 'new-deck', projectId: 'client-work', format: 'presentation' as const }];
  const { handoffs, resolved } = reconcileHandoffs([later, report, deck], added, start + 1000);
  const answers = Object.fromEntries(handoffs.map(item => [item.id, item.documentId]));
  assert.deepEqual(answers, { later: undefined, report: 'new-report', deck: 'new-deck' });
  assert.equal(resolved.length, 2);
  // Without a matching format, the agent's actual choice still answers the wait.
  const onlyDeck = reconcileHandoffs([report], [...workspace, { id: 'new-deck', projectId: 'client-work', format: 'presentation' }], start + 1000);
  assert.equal(onlyDeck.handoffs[0].documentId, 'new-deck');
});

test('a handoff without a project accepts a new document in any project', () => {
  const open = handoff({ projectId: undefined, projectName: undefined });
  const { handoffs } = reconcileHandoffs([open], [...workspace, { id: 'fresh', projectId: 'getting-started' }], start + 1000);
  assert.equal(handoffs[0].documentId, 'fresh');
});

test('waiting handoffs expire after a day, finished ones soon after the agent is done, and deleted results drop', () => {
  const stale = reconcileHandoffs([handoff()], workspace, start + handoffLifetime);
  assert.deepEqual(stale.handoffs, []);
  const ready = handoff({ documentId: 'q2-report', resolvedAt: start, settledAt: start + 1000 });
  assert.equal(reconcileHandoffs([ready], workspace, start + readyLifetime).handoffs.length, 1);
  assert.deepEqual(reconcileHandoffs([ready], workspace, start + 1000 + readyLifetime).handoffs, []);
  // An agent that writes for longer than a finished card stays keeps its card.
  const writing = handoff({ documentId: 'q2-report', resolvedAt: start + 1000 });
  assert.equal(reconcileHandoffs([writing], workspace, start + 10 * readyLifetime).handoffs.length, 1);
  assert.deepEqual(reconcileHandoffs([writing], workspace, start + 1000 + handoffLifetime).handoffs, []);
  assert.deepEqual(reconcileHandoffs([ready], workspace.filter(item => item.id !== 'q2-report'), start + 2000).handoffs, []);
});

test('handoffs copied in another workspace on the same address stay out of sight and untouched', () => {
  const foreign = handoff({ knownIds: ['someone-else'] });
  const ids = new Set(workspace.map(item => item.id));
  assert.equal(belongsHere(foreign, ids), false);
  assert.equal(belongsHere(handoff({ knownIds: [] }), ids), true, 'An empty workspace snapshot belongs anywhere');
  const result = reconcileHandoffs([foreign], [...workspace, { id: 'fresh', projectId: 'client-work' }], start + 1000);
  assert.equal(result.handoffs[0].documentId, undefined);
  assert.deepEqual(visibleHandoffs([foreign], workspace, { projectId: 'client-work' }), []);
});

test('pages show their own handoffs, newest first', () => {
  const deck = handoff({ id: 'deck', format: 'presentation', copiedAt: start + 10 });
  const report = handoff({ id: 'report', copiedAt: start + 20 });
  const unfiled = handoff({ id: 'unfiled', projectId: undefined, copiedAt: start + 30 });
  const all = [deck, report, unfiled];
  assert.deepEqual(visibleHandoffs(all, workspace, { projectId: 'client-work' }).map(item => item.id), ['report', 'deck']);
  assert.deepEqual(visibleHandoffs(all, workspace, { format: 'document' }).map(item => item.id), ['unfiled', 'report']);
  assert.deepEqual(visibleHandoffs(all, workspace, { format: 'presentation' }).map(item => item.id), ['deck']);
  // An answered handoff follows the format of what actually arrived.
  const answered = handoff({ id: 'answered', documentId: 'q2-report', resolvedAt: start });
  assert.deepEqual(visibleHandoffs([{ ...answered, format: 'presentation' }], workspace, { format: 'document' }).map(item => item.id), ['answered']);
});

test('a page’s format choice and filters apply to its waiting cards', () => {
  const deck = handoff({ id: 'deck', format: 'presentation' });
  const report = handoff({ id: 'report' });
  const answered = handoff({ id: 'answered', format: 'presentation', documentId: 'q2-report', resolvedAt: start });
  const all = [deck, report, answered];
  assert.deepEqual(filteredHandoffs(all, workspace, { format: 'all', narrowed: false }).map(item => item.id), ['deck', 'report', 'answered']);
  assert.deepEqual(filteredHandoffs(all, workspace, { format: 'presentation', narrowed: false }).map(item => item.id), ['deck']);
  // A ready card follows the format of what arrived, as the document it opens does.
  assert.deepEqual(filteredHandoffs(all, workspace, { format: 'document', narrowed: false }).map(item => item.id), ['report', 'answered']);
  // A search or filter never leaves a card above its “No matching items” message.
  assert.deepEqual(filteredHandoffs(all, workspace, { format: 'all', narrowed: true }), []);
});

test('stored handoffs are validated and brief excerpts stay short', () => {
  assert.deepEqual(parseHandoffs('not json'), []);
  assert.deepEqual(parseHandoffs('{"id":"a"}'), []);
  assert.deepEqual(parseHandoffs(JSON.stringify([handoff(), { id: 'broken' }])).map(item => item.id), ['a']);
  assert.equal(briefExcerpt('  one two\nthree  '), 'one two three');
  assert.equal(briefExcerpt('a b c d e', 3), 'a b c…');
  assert.equal(briefExcerpt(''), '');
});

test('a card says who it was sent to and keeps that through storage; cards from an older version still load', () => {
  const sent = handoff({ sentTo: 'codex', sentAt: start + 5 });
  assert.deepEqual(parseHandoffs(JSON.stringify([sent, handoff({ id: 'old' })])), [sent, handoff({ id: 'old' })]);
});

test('a finished document turns its own card once, and the card keeps that through storage', () => {
  const ids = new Set(['report', 'deck', ...workspace.map(item => item.id)]);
  const elsewhere = handoff({ id: 'elsewhere', documentId: 'report', knownIds: ['someone-else'] });
  savePendingHandoffs([handoff({ documentId: 'report' }), handoff({ id: 'other', documentId: 'deck' }), handoff({ id: 'waiting' }), elsewhere]);
  assert.deepEqual(markSettled(['report'], ids, start + 5).map(item => [item.id, item.settledAt]), [['a', start + 5]]);
  assert.deepEqual(markSettled(['report'], ids, start + 9), [], 'announced once');
  assert.deepEqual(markSettled([], ids), []);
  assert.deepEqual(parseHandoffs(JSON.stringify(pendingHandoffs())).map(item => [item.id, item.settledAt]).sort(), [['a', start + 5], ['elsewhere', undefined], ['other', undefined], ['waiting', undefined]]);
  savePendingHandoffs([]);
});

test('a new document with the ID of a deleted one answers a card that waits; one brought back does not', () => {
  const card: PendingHandoff = { id: 'h', copiedAt: 0, format: 'document', brief: '', prompt: '', knownIds: ['welcome', 'document'] };
  const listed = (...documents: HandoffDocument[]) => {
    const { handoffs, resolved } = reconcileHandoffs(pendingHandoffs(), documents, 1);
    savePendingHandoffs(handoffs);
    assert.equal(handoffs.length, 1, 'The card stays.');
    return resolved.map(item => item.documentId);
  };
  const welcome = { id: 'welcome', made: 1 }, first = { id: 'document', made: 5 }, second = { id: 'document', made: 9 };
  savePendingHandoffs([card]);
  forgetDocument(first);
  // Another tab may not have caught up yet: the list goes to and fro, and the deleted one is never the answer.
  for (const list of [[welcome, first], [welcome], [welcome, first]]) assert.deepEqual(listed(...list), []);
  recordHandoff({ ...card, prompt: 'copied again' });
  assert.deepEqual(listed(welcome, second), ['document']);
  savePendingHandoffs([card]);
  forgetDocument(first);
  listed(welcome);
  ignoreDocument('document'); // Undo, or restored from Trash later: also when its files were put into a new folder.
  assert.deepEqual(listed(welcome, first), []);
  assert.deepEqual(listed(welcome, second), []);
  // Where the time is not known, the ID stays known.
  savePendingHandoffs([card]);
  forgetDocument({ id: 'document' });
  assert.deepEqual(listed(welcome, { id: 'document' }), []);
  savePendingHandoffs([]);
});

test('a card still belongs to a workspace whose documents were all deleted since', () => {
  savePendingHandoffs([{ id: 'h', copiedAt: 0, format: 'document', brief: '', prompt: '', knownIds: ['document'] }]);
  forgetDocument({ id: 'document', made: 5 });
  assert.deepEqual(reconcileHandoffs(pendingHandoffs(), [{ id: 'report', made: 9 }], 1).resolved.map(item => item.documentId), ['report']);
  savePendingHandoffs([]);
});
