import assert from 'node:assert/strict';
import test from 'node:test';
import { exportOfRender, printSaved } from '../src/app/print';
import type { ExportHistoryEntry } from '../src/shared/export';

const entry = (id: string, hash: string, more: Partial<ExportHistoryEntry> = {}): ExportHistoryEntry => ({ id, hash, documentId: 'a', filename: `${id}.pdf`, path: `/w/output/${id}.pdf`, bytes: 1, createdAt: '2026-01-01T00:00:00.000Z', available: true, ...more });

test('printing reuses only a PDF export of the very render shown, whose file is still there', () => {
  const list = [entry('deck', 'now', { format: 'pptx' }), entry('gone', 'now', { available: false }), entry('command', ''), entry('old', 'before'), entry('fresh', 'now'), entry('earlier', 'now')];
  assert.equal(exportOfRender(list, 'now')?.id, 'fresh');
  assert.equal(exportOfRender(list, 'next'), undefined);
});

test('the reader is told what is left to do', async () => {
  const saved = entry('fresh', 'now');
  const bridge = (result: 'printed' | 'canceled' | 'manual' | 'refused') => ({ onChange: () => () => {}, printFile: async () => result });
  assert.equal(await printSaved(saved, bridge('printed'), null), '');
  assert.equal(await printSaved(saved, bridge('canceled'), null), '');
  assert.match(await printSaved(saved, bridge('manual'), null), /print button/);
  assert.match(await printSaved(saved, bridge('refused'), null), /Show in folder/);
  assert.match(await printSaved(saved, undefined, null), /blocked the new tab/);
  let opened = '';
  const tab = { opener: {}, location: { replace: (url: string) => { opened = url; } } } as unknown as Window;
  await printSaved(saved, undefined, tab);
  assert.equal(opened, '/api/exports/fresh/open');
  assert.equal(tab.opener, null);
});
