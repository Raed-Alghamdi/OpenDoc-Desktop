// The page GitHub shows for the repository (.github/README.md): its links and pictures resolve from .github/, the downloads
// do not go stale at the next release, and its pictures stay out of the npm packages.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { excludedFromCopy } from '../../../scripts/package-rules.mjs';
import { fixedNames } from '../../release/fixed-names.mjs';
import { desktop } from './builder-support.mjs';

const root = path.join(desktop, '..');
const folder = path.join(root, '.github');
const page = readFileSync(path.join(folder, 'README.md'), 'utf8');
const links = [...page.matchAll(/\]\(([^)\s]+)\)|(?:src|srcset|href)="([^"]+)"/g)].map(match => match[1] ?? match[2]);
/** A heading as GitHub names its anchor. */
const slug = heading => heading.toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replaceAll(' ', '-');
const anchors = file => [...readFileSync(file, 'utf8').matchAll(/^#{1,6} (.+)$/gm)].map(match => slug(match[1]));

test('every relative link and picture leads to a file of the repository, and every anchor to a heading', () => {
  const relative = links.filter(link => !link.startsWith('https://'));
  assert.ok(relative.length > 8);
  for (const link of relative) {
    const [file, anchor] = link.split('#');
    const target = file ? path.resolve(folder, file) : path.join(folder, 'README.md');
    assert.ok(target.startsWith(root + path.sep) && existsSync(target), link);
    if (anchor) assert.ok(anchors(target).includes(anchor), link);
  }
});

test('the downloads are the latest release, under names that stay, and each command names its file', () => {
  const latest = 'https://github.com/Raed-Alghamdi/OpenDoc-Desktop/releases/latest/download/';
  const names = ['opendoc-desktop-x86_64.AppImage', ...fixedNames.map(entry => entry.fixed)].sort();
  assert.deepEqual(links.filter(link => link.startsWith(latest)).map(link => link.slice(latest.length)).sort(), names);
  for (const name of names.filter(name => /\.(deb|rpm|pacman)$/.test(name))) assert.match(page, new RegExp(`sudo [a-z]+ [^\`]*\\./${name.replaceAll('.', '\\.')}\``), name);
  assert.doesNotMatch(page, /desktop-v\d|\d+\.\d+\.\d+|releases\/tag\//, 'no version that the next release makes old');
});

test('what a newcomer would otherwise trip on is said', () => {
  // A command that names a file works only in that file's folder, and a password that does not show looks like a terminal that hangs.
  assert.match(page, /On Ubuntu, open that folder in Files, right-click an empty spot, choose \*\*Open in Terminal\*\*.*nothing shows while you type it/);
  // apt says this last about every file that its own user cannot read, such as one in Downloads, and it reads like a failure.
  assert.match(page, /“Download is performed unsandboxed as root”, that is only a note: the app is installed/);
  // pacman -U reads <package>.sig beside the package as its own PGP signature, and the release's .sig is not one.
  assert.match(page, /On Arch, keep that `\.sig` file in a different folder/);
  // What the update check gives away (the updater's own test proves the first half: updater-classes.test.mjs).
  assert.match(page, /The check carries nothing that tells your installation from another\. GitHub sees your network address/);
  // The copied prompt speaks of "this OpenDoc workspace": an agent that is not connected has to be in it.
  assert.match(page, /start it in your workspace folder, click \*\*Copy prompt\*\*/);
});

test('it credits OpenDoc near the top, mentions nobody and has no long dash', () => {
  assert.match(page.slice(0, 600), /fork of \[OpenDoc\]\(https:\/\/github\.com\/RyanYahya\/OpenDoc\) by Ryan Yahya, released under the \[MIT license\]/);
  assert.doesNotMatch(page, /(^|[\s(])@[A-Za-z0-9-]+/m);
  assert.ok(!page.includes(String.fromCodePoint(0x2014)));
});

test('its pictures are small PNG files, all used, and in no npm package', () => {
  const pictures = path.join(root, 'docs', 'showcase', 'desktop');
  for (const name of readdirSync(pictures)) {
    assert.ok(links.includes(`../docs/showcase/desktop/${name}`), `${name} is on the page`);
    assert.match(name, /\.png$/);
    assert.ok(statSync(path.join(pictures, name)).size < 300_000, name);
    assert.ok(excludedFromCopy(`docs/showcase/desktop/${name}`, ''), name);
  }
  assert.match(page, /<source media="\(prefers-color-scheme: dark\)" srcset="\.\.\/docs\/showcase\/desktop\/reader-dark\.png">/);
});
