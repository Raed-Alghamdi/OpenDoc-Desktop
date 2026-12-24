#!/usr/bin/env node
// A second copy of each installer under a name without the version, so that a link such as
// .../releases/latest/download/opendoc-desktop-amd64.deb keeps working when a new release publishes itself (the front page,
// .github/README.md, links to them). The AppImage has one name already.
//
// The copies are only for people. The updater and the AUR package read latest-*.yml and the versioned names, which stay
// as they are: no metadata lists a copy. desktop.yml makes the copies before it signs, so each one gets its own .sig.
//
// Usage: node desktop/release/fixed-names.mjs <folder>...   (the downloaded desktop-linux and desktop-mac-* folders)
import { copyFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Each fixed name, and the versioned file it is a copy of (the names of electron-builder.yml). */
export const fixedNames = [
  { fixed: 'opendoc-desktop-amd64.deb', from: /^opendoc-desktop_\d+\.\d+\.\d+-[1-9]\d*_amd64\.deb$/ },
  { fixed: 'opendoc-desktop-x86_64.rpm', from: /^opendoc-desktop-\d+\.\d+\.\d+-[1-9]\d*\.x86_64\.rpm$/ },
  { fixed: 'opendoc-desktop-x64.pacman', from: /^opendoc-desktop-\d+\.\d+\.\d+-[1-9]\d*-x64\.pacman$/ },
  { fixed: 'opendoc-desktop-arm64.dmg', from: /^opendoc-desktop-\d+\.\d+\.\d+-[1-9]\d*-arm64\.dmg$/ },
];

/**
 * Make the copies beside their originals. Every name needs exactly one original in the folders: a renamed or missing
 * installer must stop the release here, not leave a dead link on the front page. Returns the files written.
 */
export function addFixedNames(folders) {
  const files = folders.flatMap(folder => readdirSync(folder).map(name => ({ folder, name })));
  const copies = fixedNames.map(({ fixed, from }) => {
    const found = files.filter(file => from.test(file.name));
    if (found.length !== 1) throw new Error(`${fixed} needs exactly one file like ${from.source}, found ${found.length}.`);
    return { source: path.join(found[0].folder, found[0].name), target: path.join(found[0].folder, fixed) };
  });
  for (const { source, target } of copies) copyFileSync(source, target);
  return copies.map(copy => copy.target);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const folders = process.argv.slice(2);
  if (folders.length === 0) { console.error('usage: fixed-names.mjs <folder>...'); process.exit(2); }
  try {
    for (const file of addFixedNames(folders)) console.log(`added ${path.basename(file)}`);
  } catch (error) {
    console.error(`fixed-names.mjs: ${error.message}`);
    process.exit(1);
  }
}
