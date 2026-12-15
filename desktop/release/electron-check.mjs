#!/usr/bin/env node
// Has the Electron the app ships fallen behind? upstream-watch.yml asks once a day, so that nobody has to remember: the watch itself only
// reacts to a new OpenDoc version, and Electron's own fixes (Chromium, V8, Node) reach people only through a rebuild of the app.
//
//   electronStatus  the pinned version against Electron's published versions: the newest of the same major, how long a newer one has
//                   been out, and whether that major is still one of the lines Electron supports
//   electronReport  the issue's title and text
//
// Usage:
//   node desktop/release/electron-check.mjs --package <desktop/package.json> --registry <file> --out <issue.md>
//        [--owner <login>] [--grace-days <n>] [--now <ISO date>]
// <file> is what `npm view electron time dist-tags --json` prints. With $GITHUB_OUTPUT set, `state`, `behind` and `title` are also
// written there. This script reads two files and writes one: it never asks the network and never opens the issue itself.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;
const DAY = 24 * 60 * 60 * 1000;
// A newer release of the same major has to be out this long before the issue opens. Electron ships a release of each line about once
// a week, so a shorter wait would ask for a rebuild after every one of them.
export const GRACE_DAYS = 30;
// Electron supports its latest three stable majors (electronjs.org/docs/latest/tutorial/electron-timelines).
export const SUPPORTED_MAJORS = 3;

const parts = (version) => VERSION.exec(version).slice(1).map(Number);
const compare = (a, b) => { const [left, right] = [parts(a), parts(b)]; for (let index = 0; index < 3; index += 1) if (left[index] !== right[index]) return left[index] - right[index]; return 0; };

/** The version `desktop/package.json` pins. It has to be exact: a range would let two builds of one commit differ. */
export function pinnedElectron(packageJson) {
  const pinned = packageJson?.devDependencies?.electron ?? packageJson?.dependencies?.electron;
  if (!pinned || !VERSION.test(pinned)) throw new Error(`desktop/package.json pins Electron as "${pinned}", which is not an exact x.y.z version.`);
  return pinned;
}

// state: current      nothing newer in this major, or the first newer release is younger than the wait
//        behind       a newer release of this major has been out for at least `graceDays`
//        unsupported  this major is no longer one of Electron's supported lines (said even when it is also behind)
export function electronStatus({ pinned, registry, now = new Date(), graceDays = GRACE_DAYS }) {
  if (!VERSION.test(pinned)) throw new Error(`"${pinned}" is not an exact x.y.z version.`);
  const times = registry?.time ?? {};
  const latest = registry?.['dist-tags']?.latest;
  if (!latest || !VERSION.test(latest)) throw new Error(`Electron's latest version reads "${latest}": the registry file is not what \`npm view electron time dist-tags --json\` prints.`);
  const [major] = parts(pinned);
  const [latestMajor] = parts(latest);
  // Stable versions only: the keys also hold "created", "modified" and every alpha, beta and nightly.
  const line = Object.keys(times).filter((version) => VERSION.test(version) && parts(version)[0] === major).sort(compare);
  const newer = line.filter((version) => compare(version, pinned) > 0);
  const newest = newer.at(-1) ?? pinned;
  const firstNewer = newer[0] ?? null;
  const daysBehind = firstNewer ? Math.max(0, Math.floor((new Date(now) - new Date(times[firstNewer])) / DAY)) : 0;
  const supported = latestMajor - major < SUPPORTED_MAJORS;
  const state = !supported ? 'unsupported' : newer.length > 0 && daysBehind >= graceDays ? 'behind' : 'current';
  return {
    state, pinned, major, newest, newestDate: times[newest]?.slice(0, 10) ?? null, firstNewer, firstNewerDate: firstNewer ? times[firstNewer].slice(0, 10) : null,
    releasesBehind: newer.length, daysBehind, latest, latestMajor, supported, graceDays,
  };
}

export function electronReport(status, { owner = '' } = {}) {
  const { state, pinned, major, newest, newestDate, firstNewer, firstNewerDate, releasesBehind, daysBehind, latest, latestMajor } = status;
  if (state === 'current') return { title: '', body: '' };
  const body = [];
  if (owner) body.push(`@${owner}`, '');
  let title;
  if (state === 'unsupported') {
    title = `[electron] Electron ${major} is no longer a supported line`;
    body.push(
      `The app ships Electron ${pinned}. Electron's latest stable version is ${latest}, and Electron supports only its latest ${SUPPORTED_MAJORS} majors (${latestMajor - SUPPORTED_MAJORS + 1} to ${latestMajor}), so the ${major}.x line may get no more fixes.`,
      '',
      'Moving to a newer major is a change to the app, not a refresh: read its breaking changes, raise `electron` in `desktop/package.json`, and run every desktop test before a release.',
    );
  } else {
    title = `[electron] Electron ${pinned} is behind the ${major}.x line`;
    body.push(
      `The app ships Electron ${pinned}. The newest ${major}.x release is ${newest} (${newestDate}), ${releasesBehind} release${releasesBehind === 1 ? '' : 's'} later. The first of them, ${firstNewer}, came out on ${firstNewerDate}, ${daysBehind} days ago.`,
      '',
      "Electron's releases carry Chromium, V8 and Node fixes, and they reach installed apps only through a new build of the app.",
      '',
      'To refresh:',
      '',
      `1. Raise \`electron\` in \`desktop/package.json\` to ${newest} and update the lockfile (\`pnpm install\`).`,
      '2. Open a pull request and let the desktop workflow build and test every installer.',
      '3. After the merge, run the "Upstream watch" workflow with mode `rebuild`. It makes a draft release of the next build number, which waits for you to publish.',
    );
  }
  body.push(
    '',
    `Release notes: https://github.com/electron/electron/releases/tag/v${state === 'unsupported' ? latest : newest}`,
    '',
    'This issue is opened once per shipped version. Close it when the new build is out, or to say "not now": it is not opened again for the same version.',
  );
  return { title, body: `${body.join('\n')}\n` };
}

function emit(outputs) {
  console.log(JSON.stringify(outputs));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(outputs).map(([key, value]) => `${key}=${String(value).replace(/\r?\n/g, ' ')}\n`).join(''));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ strict: true, options: Object.fromEntries(['package', 'registry', 'out', 'owner', 'grace-days', 'now'].map((name) => [name, { type: 'string' }])) });
  if (!values.package || !values.registry || !values.out) {
    console.error('usage: electron-check.mjs --package <desktop/package.json> --registry <file> --out <issue.md> [--owner <login>] [--grace-days <n>] [--now <ISO date>]');
    process.exit(2);
  }
  const status = electronStatus({
    pinned: pinnedElectron(JSON.parse(readFileSync(values.package, 'utf8'))),
    registry: JSON.parse(readFileSync(values.registry, 'utf8')),
    now: values.now ? new Date(values.now) : new Date(),
    graceDays: values['grace-days'] === undefined ? GRACE_DAYS : Number(values['grace-days']),
  });
  const report = electronReport(status, { owner: values.owner });
  writeFileSync(values.out, report.body);
  emit({ state: status.state, behind: status.state !== 'current', title: report.title, pinned: status.pinned, newest: status.newest, days: status.daysBehind });
}
