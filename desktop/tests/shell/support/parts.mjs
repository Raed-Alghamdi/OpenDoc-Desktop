// Splitting a run of the Playwright tests into parts that run at the same time (run.mjs --parts).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Every spec file under `folder`, subfolders included, with its length in lines, which is close enough to how long it runs. */
export function specFiles(folder) {
  return readdirSync(folder, { recursive: true }).filter(name => name.endsWith('.spec.mjs')).sort().map(name => ({ name, size: readFileSync(join(folder, name), 'utf8').split('\n').length }));
}

/** The files in at most `count` groups of about the same size: the longest first, each into the group that has the least so far. */
export function splitSpecs(files, count) {
  const groups = Array.from({ length: Math.min(count, files.length) }, () => ({ size: 0, names: [] }));
  for (const file of [...files].sort((a, b) => b.size - a.size || a.name.localeCompare(b.name))) {
    const group = groups.reduce((least, item) => item.size < least.size ? item : least);
    group.size += file.size;
    group.names.push(file.name);
  }
  return groups.map(group => group.names);
}

/**
 * `--parts 4` taken out of the arguments. The rest are spec files, which narrow what is split, and Playwright's own options.
 * `parts` is 0 when the run is not split.
 */
export function readParts(args) {
  const at = args.indexOf('--parts');
  if (at === -1) return { parts: 0, files: [], rest: args };
  const parts = Number(args[at + 1]);
  if (!Number.isInteger(parts) || parts < 1 || parts > 8) throw new Error('--parts takes a whole number from 1 to 8.');
  const others = [...args.slice(0, at), ...args.slice(at + 2)];
  return { parts, files: others.filter(item => item.endsWith('.spec.mjs')), rest: others.filter(item => !item.endsWith('.spec.mjs')) };
}
