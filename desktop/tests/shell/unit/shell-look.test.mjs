// The app's own windows use a copy of the workspace page's tokens and fonts (src/app is not in the packaged app). This fails
// when the copy and its source drift apart, which an upstream release can cause.
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { renderer, shellFontFiles, shellLookFiles } from '../../../scripts/shell-look.mjs';
import { backgrounds } from '../../../src/main/appearance.mjs';
import { shellContentSecurityPolicy } from '../../../src/main/policy.mjs';

const refresh = 'Refresh the copy with: node desktop/scripts/shell-look.mjs';

test('tokens.css and fonts.css match src/app', async () => {
  for (const [name, expected] of Object.entries(await shellLookFiles())) {
    assert.equal((await readFile(join(renderer, name), 'utf8')).replace(/\r\n/g, '\n'), expected, `desktop/src/renderer/${name} no longer matches src/app. ${refresh}`);
  }
});

test('the copy follows the system\'s theme where the workspace page follows its own attribute', async () => {
  const tokens = (await shellLookFiles())['tokens.css'];
  assert.doesNotMatch(tokens, /data-appearance/);
  assert.match(tokens, /@media \(prefers-color-scheme: dark\) \{\n:root:root \{[^}]*--background: #181818;/);
  assert.match(tokens, /@media \(prefers-contrast: more\)[\s\S]*@media \(prefers-color-scheme: dark\) \{\n\s*:root:root \{[^}]*--background: #000000;/);
});

test('the window backgrounds are the workspace\'s --background values', async () => {
  const colors = await readFile(join(renderer, 'tokens.css'), 'utf8');
  const found = [...colors.matchAll(/--background: (#[0-9a-f]{6});/g)].map(match => match[1]);
  assert.deepEqual(found, [backgrounds.light, backgrounds.dark, backgrounds.darkContrast], 'Update backgrounds in src/main/appearance.mjs.');
});

test('the fonts and their licences are byte for byte the ones in assets/ui-fonts', async () => {
  const files = await shellFontFiles();
  for (const [from, name] of files) assert.ok((await readFile(from)).equals(await readFile(join(renderer, name))), `desktop/src/renderer/${name} differs from assets/ui-fonts. ${refresh}`);
  assert.equal(files.filter(([, name]) => name.endsWith('OFL.txt')).length, 2);
});

test('every file of the app\'s own pages is served, with its type, and the pages may load their fonts', async () => {
  const source = await readFile(join(renderer, '..', 'main', 'shell-pages.mjs'), 'utf8');
  const entries = await readdir(renderer, { recursive: true, withFileTypes: true });
  const files = entries.filter(entry => entry.isFile() && /\.(html|js|css|woff2)$/.test(entry.name)).map(entry => relative(renderer, join(entry.parentPath, entry.name)).replaceAll('\\', '/'));
  // shell-pages.mjs imports Electron, so its list is read by evaluating just that expression.
  const served = new Set(new Function(`return ${source.match(/const pages = (new Set\(\[[\s\S]*?\]\));/)[1]}`)());
  assert.deepEqual(files.filter(name => !served.has(name)), []);
  assert.deepEqual([...served].filter(name => !files.includes(name)), []);
  assert.match(source, /'\.woff2': 'font\/woff2'/);
  assert.match(shellContentSecurityPolicy, /font-src 'self';/);
});
