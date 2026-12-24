#!/usr/bin/env node
// The workspace page's look, copied for the app's own windows. src/app is not inside the packaged app, so this writes
// tokens.css (colours from src/app/colors.css, sizes from src/app/ui/ui.css), fonts.css (from src/app/ui/fonts.css) and
// the font files with their licences into src/renderer/. Run it again after either side changes:
//
//   node desktop/scripts/shell-look.mjs
//
// tests/shell/unit/shell-look.test.mjs fails while the copy differs from what this would write.
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../', import.meta.url));
export const renderer = join(repo, 'desktop', 'src', 'renderer');
const fontSource = join(repo, 'assets', 'ui-fonts');
const note = source => `/* Copied from ${source} by desktop/scripts/shell-look.mjs. Do not edit here: change the source, then run the script. */\n`;

// The workspace marks dark with an attribute its own script sets. These pages run no such script: the app tells Chromium which
// theme is in use (nativeTheme.themeSource), so the same block follows prefers-color-scheme. :root:root keeps its specificity.
const followScheme = css => css.replace(/^([ \t]*):root\[data-appearance="dark"\] \{([^}]*)\}/gm,
  (_match, indent, body) => `${indent}@media (prefers-color-scheme: dark) {\n${indent}:root:root {${body}}\n${indent}}`);

/** The text files, by name under src/renderer, as they should be now. */
export async function shellLookFiles() {
  const source = async path => (await readFile(join(repo, path), 'utf8')).replace(/\r\n/g, '\n');
  const colors = await source('src/app/colors.css');
  const ui = await source('src/app/ui/ui.css');
  const sizes = ui.match(/^:root \{[^}]*\}/m)?.[0];
  const touch = ui.match(/^@media \(pointer: coarse\) \{\s*:root \{[^}]*\}\s*\}/m)?.[0];
  if (!sizes || !touch || !colors.includes(':root[data-appearance="dark"]')) throw new Error('src/app no longer has the blocks that desktop/scripts/shell-look.mjs copies. Update the script.');
  const fonts = await source('src/app/ui/fonts.css');
  return {
    'tokens.css': `${note('src/app/colors.css and src/app/ui/ui.css')}${followScheme(colors)}\n${sizes}\n${touch}\n`,
    'fonts.css': `${note('src/app/ui/fonts.css')}${fonts.replaceAll("url('/assets/ui-fonts/", "url('fonts/")}`,
  };
}

/** The font files and their licences: [source path, path under src/renderer]. */
export async function shellFontFiles() {
  const files = [];
  for (const family of ['geist', 'noto-naskh-arabic']) {
    for (const name of (await readdir(join(fontSource, family))).sort()) files.push([join(fontSource, family, name), `fonts/${family}/${name}`]);
  }
  return files;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const [name, text] of Object.entries(await shellLookFiles())) await writeFile(join(renderer, name), text);
  for (const [from, name] of await shellFontFiles()) {
    await mkdir(join(renderer, name, '..'), { recursive: true });
    await copyFile(from, join(renderer, name));
  }
  console.log('Copied the workspace look into desktop/src/renderer.');
}
