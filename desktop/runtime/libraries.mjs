#!/usr/bin/env node
// Which versions of the core's libraries the runtime gets. npm would take the newest that fit, which can be hours old and seen by nobody.
// A version has to be out for some days first, and what changed since the last release is listed for whoever decides about the next one.
//
// Usage: node desktop/runtime/libraries.mjs <package-lock.json of the last release> [<that of the new runtime>]
//   prints the list as Markdown (desktop.yml puts it into the job's summary)
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** How many days a version has to be out. */
export const waitingDays = 7;

/** The library npm found no version of that is old enough, from what it said; null when it failed for another reason. */
export function tooNew(output) {
  return /No matching version found for ((?:@[^/\s]+\/)?[^@\s]+)@.* with a date before /.exec(output)?.[1] ?? /No versions available for (\S+)/.exec(output)?.[1] ?? null;
}

/**
 * Write package-lock.json for the package.json in `folder`, with versions that were out seven days before the commit. It counts from the
 * commit's own date, not from now, so the Linux job, a Mac job that finds its machine hours later and every new try of either choose the same
 * versions, unless one was withdrawn or marked as deprecated on npm in between.
 *
 * Where something asks for a version that was not out by then, every library waits a day less, until all can be had: an OpenDoc release may
 * raise a library the day before, or raise it on purpose to get a repair at once, and could not be built otherwise, however often it is
 * tried. (npm's own exception for one name has no date at all, and leaves out the platform packages that such a library brings.)
 * Returns { before, days, asked }: the limit, how many days that is, and which libraries were asked for in a newer version.
 */
export function writeLock({ folder, commitDate, npm = runNpm }) {
  const time = Date.parse(commitDate);
  if (Number.isNaN(time)) throw new Error(`Not a date: "${commitDate}".`);
  const asked = [];
  for (let days = waitingDays; ; days--) {
    const before = new Date(time - days * 86_400_000).toISOString();
    const { status, output } = npm(['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund', `--before=${before}`], folder);
    if (status === 0) return { before, days, asked };
    const name = tooNew(output);
    // npm says the same of a version that does not exist at all, so that ends here too.
    if (!name || days === 0) throw new Error(`npm could not choose the libraries${name ? `: no version of ${name} that fits was out when this commit was made, or there is none` : ''}:\n${output.trim()}`);
    if (!asked.includes(name)) asked.push(name);
  }
}

function runNpm(args, cwd) {
  const { status, stdout, stderr, error } = spawnSync('npm', args, { cwd, encoding: 'utf8' });
  if (error) throw error;
  return { status, output: `${stdout}${stderr}` };
}

/** Each library of a lock with its versions: one can be there more than once, for different parents. */
function versions(lock) {
  const found = new Map();
  for (const [place, { version, link }] of Object.entries(lock.packages ?? {})) {
    const name = place.split('node_modules/').at(-1);
    // Not the runtime itself, and not OpenDoc, whose version the release has in its name.
    if (!place || link || !version || place === 'node_modules/opendoc') continue;
    found.set(name, (found.get(name) ?? new Set()).add(version));
  }
  return new Map([...found].map(([name, set]) => [name, [...set].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).join(', ')]));
}

/** What differs between two locks, by name: `from` or `to` is null for a library that is new or gone. */
export function changedLibraries(last, next) {
  const [from, to] = [versions(last), versions(next)];
  return [...new Set([...from.keys(), ...to.keys()])].sort()
    .map((name) => ({ name, from: from.get(name) ?? null, to: to.get(name) ?? null }))
    .filter((library) => library.from !== library.to);
}

export function changesAsMarkdown(changes) {
  const title = '### Libraries in the runtime, against the last release';
  if (!changes.length) return `${title}\n\nThe same versions.\n`;
  return `${title}\n\n| Library | Last release | This build |\n|---|---|---|\n${changes.map(({ name, from, to }) => `| ${name} | ${from ?? 'none'} | ${to ?? 'none'} |`).join('\n')}\n`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const runtime = fileURLToPath(new URL(`../build/runtime/${process.platform}-${process.arch}/package-lock.json`, import.meta.url));
  const [last, next = runtime] = process.argv.slice(2);
  if (!last) {
    console.error('Usage: node desktop/runtime/libraries.mjs <package-lock.json of the last release> [<that of the new runtime>]');
    process.exit(2);
  }
  const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
  process.stdout.write(changesAsMarkdown(changedLibraries(read(last), read(next))));
}
