import test from 'node:test';
import assert from 'node:assert/strict';
import { findMatches, foldText } from '../src/shared/textMatch';

const found = (text: string, query: string) => findMatches(text, query).map(match => text.slice(match.start, match.end));

test('case, accents, width and typographic marks do not matter', () => {
  assert.deepEqual(found('Résumé, RESUME and resume', 'resume'), ['Résumé', 'RESUME', 'resume']);
  assert.deepEqual(found('The client’s plan', "client's"), ['client’s']);
  assert.deepEqual(found('ＡＢＣ', 'abc'), ['ＡＢＣ']);
  assert.deepEqual(found('Straße', 'strasse'), ['Straße']);
  assert.deepEqual(found('İstanbul', 'istanbul'), ['İstanbul']);
  // Every hyphen, dash and the minus sign.
  for (const code of [0x2010, 0x2011, 0x2012, 0x2013, 0x2014, 0x2015, 0x2212]) {
    const years = `2024${String.fromCodePoint(code)}2026`;
    assert.deepEqual(found(years, '2024-2026'), [years]);
  }
});

test('Arabic is found as it is usually typed, and the match keeps its vowels', () => {
  assert.deepEqual(found('الإدارة العامّة', 'الاداره'), ['الإدارة']);
  assert.deepEqual(found('كَتَبَ الرسالة', 'كتب'), ['كَتَبَ']);
  assert.deepEqual(found('مستشفى الملك', 'مستشفي'), ['مستشفى']);
  assert.deepEqual(found('محـــمد', 'محمد'), ['محـــمد']);
  assert.equal(found('آخر أخبار إنجاز', 'ا').length, 5);
  assert.deepEqual(found('عام ٢٠٢٦ و ۲۰۲۶', '2026'), ['٢٠٢٦', '۲۰۲۶']);
  // Shaped letters, as some PDFs carry them.
  assert.deepEqual(found('ﻣﺤﻤﺪ', 'محمد'), ['ﻣﺤﻤﺪ']);
});

test('spaces and line breaks are one space, and direction marks are not seen', () => {
  assert.deepEqual(found('annual\n   report', 'annual report'), ['annual\n   report']);
  assert.deepEqual(found('annual\u00a0report', 'annual report'), ['annual\u00a0report']);
  assert.deepEqual(found('Q\u200f3 re\u00adport', 'q3 report'), ['Q\u200f3 re\u00adport']);
  assert.deepEqual(found('annual \u200f report', 'annual report'), ['annual \u200f report']);
  assert.deepEqual(found('end  ', 'end'), ['end']);
  assert.deepEqual(found('a report', '  report  '), ['report']);
});

test('a character that stands for two letters is taken whole, and one beside emoji keeps its place', () => {
  assert.deepEqual(found('ﬁnal oﬃce', 'fi'), ['ﬁ', 'ﬃ']);
  assert.deepEqual(found('ﬁnal', 'final'), ['ﬁnal']);
  assert.deepEqual(found('ﬁnal', 'f'), ['ﬁ']);
  assert.deepEqual(found('📄📄 report 📄', 'report'), ['report']);
  assert.deepEqual(found('👩‍💻 ok', '👩‍💻'), ['👩‍💻']);
});

test('scripts that write vowels as marks keep them', () => {
  assert.deepEqual(found('कि का', 'का'), ['का']);
  assert.deepEqual(found('กิน', 'กน'), []);
});

test('nothing to look for finds nothing, and matches do not overlap', () => {
  for (const query of ['', '   ', '\u064e', '\u200f']) assert.deepEqual(findMatches('a text', query), []);
  assert.deepEqual(findMatches('', 'a'), []);
  assert.equal(found('aaaa', 'aa').length, 2);
  assert.deepEqual(found('a.b*c (d', '.b*c ('), ['.b*c (']);
});

test('the map has a place for every folded character, and the end', () => {
  const text = 'Aﬁ é\n\nكَ';
  const { folded, map } = foldText(text);
  assert.equal(folded, 'afi e ك');
  assert.equal(map.length, folded.length + 1);
  assert.equal(map.at(-1), text.length);
  assert.deepEqual(map, [...map].sort((a, b) => a - b));
  assert.deepEqual(findMatches(foldText(text), 'e'), findMatches(text, 'e'));
});

test('a long text is searched quickly', () => {
  const text = 'The board approved الميزانية السنوية for 2026. '.repeat(20_000);
  const started = performance.now();
  assert.equal(findMatches(text, 'الميزانيه').length, 20_000);
  assert.ok(performance.now() - started < 2000);
});
