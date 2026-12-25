// renderer/text.js: how names and paths are cut into isolated runs. A plain stand-in for the DOM is enough to read the cuts.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const source = await readFile(new URL('../../../src/renderer/text.js', import.meta.url), 'utf8');
const element = () => ({ parts: [], set textContent(value) { this.parts = [value]; }, replaceChildren(...parts) { this.parts = parts; } });
const { fileName } = new Function('document', `${source}; return { fileName };`)({ createElement: element });
/** The Arabic pieces a Latin-first name is cut into. */
const runs = name => fileName(name).parts.filter(part => typeof part !== 'string').map(part => part.parts.join(''));

test('an Arabic run in a name that starts in English is one piece, its marks and joined words with it', () => {
  assert.deepEqual(runs('upgrade-اسم-2026'), ['اسم']);
  assert.deepEqual(runs('report-مُستند-2026'), ['مُستند']); // a vowel mark is not "Arabic script" to Unicode
  assert.deepEqual(runs('report-الـتقرير'), ['الـتقرير']); // nor is the stretching stroke
  assert.deepEqual(runs('report-التقرير-السنوي_العام.الأول 2026'), ['التقرير-السنوي_العام.الأول']); // apart, they would read in the wrong order
  assert.deepEqual(runs('a-تقرير-b-سنوي'), ['تقرير', 'سنوي']);
});
