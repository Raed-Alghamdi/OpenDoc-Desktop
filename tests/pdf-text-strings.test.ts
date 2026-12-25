import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createElement as h } from 'react';
import * as F from '@formepdf/react';
import { renderPdfWithLayout } from '@formepdf/core';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { withReadableText } from '../src/rendering/pdf-text-strings';
import { renderOnce } from '../src/server/render';
import { fixture } from './helpers';

type Node = { alt?: string; children?: Node[] };
const latin1 = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1');

/** What a PDF reader shows outside the pages, and the text of the first page. */
async function read(bytes: Uint8Array) {
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0, stopAtErrors: true });
  try {
    const pdf = await task.promise;
    const { info } = await pdf.getMetadata() as { info: { Title?: string; Author?: string } };
    const outline = await pdf.getOutline() ?? [];
    const pages = await Promise.all(outline.map(async item => (await pdf.getPageIndex((item.dest as [{ num: number; gen: number }])[0])) + 1));
    const page = await pdf.getPage(1);
    const alts: string[] = [];
    const walk = (node?: Node | null) => { if (node?.alt) alts.push(node.alt); node?.children?.forEach(walk); };
    walk(await page.getStructTree() as Node | null);
    return { title: info.Title, author: info.Author, outline: outline.map(item => item.title), pages, alts, text: (await page.getTextContent()).items.map(item => 'str' in item ? item.str : '').join('') };
  } finally { await task.destroy(); }
}

/** The table at the end of the file names the start of every object. */
function assertPositions(bytes: Uint8Array) {
  const file = latin1(bytes);
  const table = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(file)![1]);
  const [head, count] = /^xref\n0 (\d+)\n0000000000 65535 f \n/.exec(file.slice(table))!;
  const entries = file.slice(table + head.length).split('\n').slice(0, Number(count) - 1);
  assert.equal(entries.length, Number(count) - 1);
  entries.forEach((entry, index) => {
    const start = Number(/^(\d{10}) 00000 n $/.exec(entry)![1]);
    assert.ok(file.startsWith(`${index + 1} 0 obj\n`, start), `object ${index + 1} starts at ${start}`);
  });
}

/** A document as the engine writes it. */
async function engine(title: string, author: string, bookmarks: string[]) {
  const items = bookmarks.map((bookmark, index) => h(F.View, { key: index, bookmark, style: { height: 40 } }, h(F.Text, {}, `Part ${index + 1}`)));
  return (await renderPdfWithLayout(JSON.stringify(F.serialize(h(F.Document, { title, author, tagged: true }, h(F.Page, { size: 'A4' }, ...items)))))).pdf;
}

test('a title, an author and an outline in any script read as they were written', async t => {
  const title = 'تقرير اختبار الطباعة', author = 'Zoë Müller – قسم الجودة', bookmarks = ['المقدمة (الجزء 1)', 'Résumé \\ “quoted”', 'Plain (ASCII) \\ text', 'Emoji 😀'];
  const raw = await engine(title, author, bookmarks);
  // An OpenDoc whose engine writes them right is merged by itself, and must not be held back: it is only the end of this repair.
  if ((await read(raw)).title === title) t.diagnostic('The engine writes these right now: src/rendering/pdf-text-strings.ts can go.');
  const pdf = withReadableText(raw);
  assert.equal(Buffer.isBuffer(pdf), false, 'plain bytes, as the engine returns them');
  const shown = await read(pdf);
  assert.equal(shown.title, title);
  assert.equal(shown.author, author);
  assert.deepEqual(shown.outline, bookmarks);
  assert.deepEqual(shown.pages, [1, 1, 1, 1]);
  assertPositions(pdf);
  assert.ok(latin1(pdf).includes('/Title (Plain \\(ASCII\\) \\\\ text)'), 'what was right stays as it was');
  assert.equal(withReadableText(pdf), pdf, 'nothing is left to do');
  assert.deepEqual(Buffer.from(withReadableText(raw)), Buffer.from(pdf), 'the same document gives the same file');
});

test('a file with plain names, or one that is laid out differently, is not touched', async () => {
  const plain = await engine('Quarterly report', 'Finance', ['Overview']);
  assert.equal(withReadableText(plain), plain);
  const arabic = Buffer.from(await engine('تقرير', '', []));
  const [cut, moved] = [arabic.subarray(0, arabic.length - 9), Buffer.concat([Buffer.from('\n'), arabic])];
  for (const other of [cut, moved, Buffer.from('%PDF-1.7\nstartxref\n5\n%%EOF\n'), Buffer.alloc(0)]) assert.equal(withReadableText(other), other);
});

test('an exported Arabic document has its name, outline and picture description', { timeout: 60_000 }, async () => {
  const f = await fixture();
  try {
    await writeFile(f.entry, `import * as F from '@formepdf/react';
import { Document, Pages, Heading, Paragraph } from '../../src/document';
export const meta = { title: 'تقرير الأداء', description: '', kind: 'report', theme: 'neutral' };
const dot = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
export default function Proof() {
  return <Document title="تقرير الأداء – 2026" direction="rtl" lang="ar"><Pages title="تقرير">
    <Heading id="one" level={1}>المقدمة (1)</Heading><Paragraph id="two">نص عربي.</Paragraph>
    <F.Image src={dot} alt="شعار المركز" style={{ width: 40, height: 40 }} />
  </Pages></Document>;
}
`);
    const { directory } = await renderOnce(f.root, 'proof');
    const pdf = await readFile(resolve(directory, 'document.pdf'));
    const shown = await read(pdf);
    assert.equal(shown.title, 'تقرير الأداء – 2026');
    assert.deepEqual(shown.outline, ['المقدمة (1)']);
    assert.deepEqual(shown.alts, ['شعار المركز']);
    assertPositions(pdf);
  } finally { await f.cleanup(); }
});
