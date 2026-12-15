// The daily Electron check of upstream-watch.yml (desktop/release/electron-check.mjs): when the shipped Electron counts as behind its
// line, when its major is no longer supported, what the issue says, and how the workflow job is wired.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { electronReport, electronStatus, GRACE_DAYS, pinnedElectron, SUPPORTED_MAJORS } from '../../release/electron-check.mjs';
import { desktop } from './builder-support.mjs';

const script = fileURLToPath(new URL('../../release/electron-check.mjs', import.meta.url));
const now = new Date('2026-12-15T12:00:00Z');
const daysAgo = (days) => new Date(now - days * 24 * 60 * 60 * 1000).toISOString();
/** A registry answer shaped like `npm view electron time dist-tags --json`. */
const registry = (time, latest = '45.7.0') => ({ time: { created: '2013-05-22T00:00:00.000Z', modified: daysAgo(0), ...time }, 'dist-tags': { latest, beta: '46.0.0-beta.4' } });

test('the pin has to be an exact version', () => {
  assert.equal(pinnedElectron({ devDependencies: { electron: '45.3.3' } }), '45.3.3');
  assert.throws(() => pinnedElectron({ devDependencies: { electron: '^45.3.3' } }), /not an exact x\.y\.z/);
  assert.throws(() => pinnedElectron({ devDependencies: {} }), /not an exact x\.y\.z/);
});

test('the newest release of the line is current, and so is a newer one that is younger than the wait', () => {
  const newest = electronStatus({ pinned: '45.7.0', registry: registry({ '45.3.3': daysAgo(60), '45.7.0': daysAgo(40) }), now });
  assert.equal(newest.state, 'current');
  assert.equal(newest.releasesBehind, 0);
  assert.equal(newest.newest, '45.7.0');
  const young = electronStatus({ pinned: '45.3.3', registry: registry({ '45.3.3': daysAgo(60), '45.7.0': daysAgo(GRACE_DAYS - 1) }), now });
  assert.equal(young.state, 'current');
  assert.equal(young.releasesBehind, 1);
  assert.deepEqual(electronReport(young), { title: '', body: '' });
});

test('behind counts from the first newer release, not from the newest one', () => {
  const status = electronStatus({
    pinned: '45.3.3',
    registry: registry({ '45.3.3': daysAgo(60), '45.3.4': daysAgo(GRACE_DAYS), '45.10.0': daysAgo(3), '45.7.0': daysAgo(6) }, '45.10.0'),
    now,
  });
  assert.equal(status.state, 'behind');
  assert.equal(status.firstNewer, '45.3.4');
  assert.equal(status.daysBehind, GRACE_DAYS);
  assert.equal(status.newest, '45.10.0', 'versions compare as numbers: 45.10.0 is after 45.7.0');
  assert.equal(status.releasesBehind, 3);
});

test('other majors, pre-releases and the registry\'s own date keys never count', () => {
  const status = electronStatus({
    pinned: '45.7.0',
    registry: registry({ '45.7.0': daysAgo(90), '44.9.9': daysAgo(80), '46.0.0': daysAgo(70), '45.8.0-beta.1': daysAgo(60), '46.1.0-nightly.20261101': daysAgo(50) }, '46.0.0'),
    now,
  });
  assert.equal(status.state, 'current');
  assert.equal(status.releasesBehind, 0);
});

test(`a major outside Electron's latest ${SUPPORTED_MAJORS} is unsupported, even when it is also behind`, () => {
  const time = { '45.3.3': daysAgo(300), '45.9.0': daysAgo(200), '47.0.0': daysAgo(100), '48.0.0': daysAgo(10) };
  assert.equal(electronStatus({ pinned: '45.9.0', registry: registry(time, '47.0.0'), now }).state, 'current', 'two majors back is still supported');
  const status = electronStatus({ pinned: '45.3.3', registry: registry(time, '48.0.0'), now });
  assert.equal(status.state, 'unsupported');
  const report = electronReport(status, { owner: 'someone' });
  assert.equal(report.title, '[electron] Electron 45 is no longer a supported line');
  assert.match(report.body, /^@someone\n\n/);
  assert.match(report.body, /latest stable version is 48\.0\.0/);
  assert.match(report.body, /\(46 to 48\)/);
  assert.match(report.body, /releases\/tag\/v48\.0\.0/);
});

test('the issue for a line that is behind names the versions, the dates and the three steps', () => {
  const status = electronStatus({ pinned: '45.3.3', registry: registry({ '45.3.3': '2026-11-16T05:55:50.152Z', '45.3.4': '2026-11-17T19:08:00.000Z', '45.7.0': '2026-12-09T16:50:34.957Z' }), now, graceDays: 14 });
  const report = electronReport(status, { owner: 'someone' });
  assert.equal(report.title, '[electron] Electron 45.3.3 is behind the 45.x line');
  assert.match(report.body, /^@someone\n\nThe app ships Electron 45\.3\.3\. The newest 45\.x release is 45\.7\.0 \(2026-12-09\), 2 releases later\. The first of them, 45\.3\.4, came out on 2026-11-17, 27 days ago\./);
  assert.match(report.body, /Raise `electron` in `desktop\/package\.json` to 45\.7\.0/);
  assert.match(report.body, /mode `rebuild`/);
  assert.match(report.body, /releases\/tag\/v45\.7\.0/);
  assert.ok(!report.body.includes(String.fromCharCode(0x2014)), 'the text uses commas and colons, never the long dash');
  assert.doesNotMatch(electronReport(status).body, /^@/, 'without an owner nobody is mentioned');
  // The watch reads "[upstream-watch] OpenDoc <version>:" titles as its own waiting issues (decide.mjs, findWaitingIssue). This one must not be one.
  assert.doesNotMatch(report.title, /^\[upstream-watch\]/);
});

test('a registry file of another shape is an error, not a silent "current"', () => {
  assert.throws(() => electronStatus({ pinned: '45.3.3', registry: { time: {} }, now }), /npm view electron time dist-tags --json/);
  assert.throws(() => electronStatus({ pinned: '45.3', registry: registry({}), now }), /not an exact x\.y\.z/);
});

test('the command writes the issue text and the outputs the workflow reads', () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'electron-check-'));
  try {
    const files = { package: path.join(folder, 'package.json'), registry: path.join(folder, 'electron.json'), out: path.join(folder, 'issue.md'), outputs: path.join(folder, 'outputs') };
    writeFileSync(files.package, JSON.stringify({ devDependencies: { electron: '45.3.3' } }));
    writeFileSync(files.registry, JSON.stringify(registry({ '45.3.3': daysAgo(90), '45.7.0': daysAgo(45) })));
    const run = (extra = []) => spawnSync(process.execPath, [script, '--package', files.package, '--registry', files.registry, '--out', files.out, '--owner', 'someone', '--now', now.toISOString(), ...extra],
      { encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: files.outputs } });
    const behind = run();
    assert.equal(behind.status, 0, behind.stderr);
    assert.match(readFileSync(files.out, 'utf8'), /^@someone\n\nThe app ships Electron 45\.3\.3\./);
    assert.match(readFileSync(files.outputs, 'utf8'), /^state=behind\nbehind=true\ntitle=\[electron\] Electron 45\.3\.3 is behind the 45\.x line\npinned=45\.3\.3\nnewest=45\.7\.0\ndays=45\n$/);
    writeFileSync(files.outputs, '');
    const waiting = run(['--grace-days', '60']);
    assert.equal(waiting.status, 0, waiting.stderr);
    assert.equal(readFileSync(files.out, 'utf8'), '');
    assert.match(readFileSync(files.outputs, 'utf8'), /^state=current\nbehind=false\ntitle=\n/);
    assert.equal(spawnSync(process.execPath, [script, '--package', files.package], { encoding: 'utf8' }).status, 2, 'a missing option is a usage error');
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('upstream-watch.yml: the Electron job cannot fail a release run, runs on real runs only and opens one issue per title', () => {
  const watchYml = readFileSync(path.join(desktop, '..', '.github', 'workflows', 'upstream-watch.yml'), 'utf8');
  const start = watchYml.indexOf('\n  electron:\n');
  assert.ok(start > 0, 'no electron job');
  const next = watchYml.slice(start + 1).search(/\n  [a-z_-]+:\n/);
  const job = watchYml.slice(start, next < 0 ? undefined : start + 1 + next);
  assert.match(job, /\n    continue-on-error: true\n/, 'a failure here never turns a release run red');
  assert.doesNotMatch(job, /\n    needs:/, 'it waits for no release job, and none waits for it');
  assert.doesNotMatch(watchYml.replace(job, ''), /needs:.*\belectron\b/);
  assert.match(job, /if: github\.event_name == 'schedule' \|\| \(inputs\.mode == 'auto' && inputs\.target_branch == 'roadmap' && inputs\.upstream_ref == ''\)/, 'never in a rehearsal, a rebuild or a hand-merged run');
  assert.match(job, /\n    permissions:\n      contents: read\n      issues: write\n/);
  assert.doesNotMatch(job, /secrets\./, 'it needs no secret');
  assert.match(job, /npm view electron time dist-tags --json > "\$RUNNER_TEMP\/electron\.json"/);
  assert.match(job, /node desktop\/release\/electron-check\.mjs --package desktop\/package\.json --registry "\$RUNNER_TEMP\/electron\.json"/);
  assert.match(job, /if: steps\.check\.outputs\.behind == 'true'/);
  assert.match(job, /gh issue list --repo "\$GITHUB_REPOSITORY" --state all /, 'a closed issue of the same title counts: closing it means "not now"');
  for (const action of job.matchAll(/uses: (\S+)/g)) assert.match(action[1], /@[0-9a-f]{40}$/, `${action[1]} is pinned by commit`);
});
