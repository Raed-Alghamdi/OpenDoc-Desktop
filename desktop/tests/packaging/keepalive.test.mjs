// The daily job must not stop unnoticed (desktop/release/keepalive.mjs and the keepalive and quiet jobs of upstream-watch.yml):
// when the warning is due, what it says, that there is one issue per quiet spell, and that the workflow does what the script says.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { keepalive, TITLE_START, WARN_AFTER_DAYS } from '../../release/keepalive.mjs';
import { desktop, readYaml } from './builder-support.mjs';

const script = fileURLToPath(new URL('../../release/keepalive.mjs', import.meta.url));
const workflow = readYaml(path.join(desktop, '..', '.github', 'workflows', 'upstream-watch.yml'));
const newest = '2026-01-01T12:00:00+03:00';
const after = (days) => new Date(Date.parse(newest) + days * 24 * 60 * 60 * 1000).toISOString();
const title = `${TITLE_START}2026-03-02`;
const answer = (report) => [report.action, report.numbers];

test(`nothing is said until the newest commit is more than ${WARN_AFTER_DAYS} days old`, () => {
  for (const days of [0, 49, 50]) assert.equal(keepalive({ newest, now: after(days) }).action, 'none', String(days));
  const due = keepalive({ newest, now: after(51), owner: 'someone', repository: 'someone/OpenDoc-Desktop', branch: 'roadmap' });
  assert.equal(due.action, 'create');
  assert.equal(due.days, 51);
  assert.equal(due.title, title);
  for (const fact of ['@someone', '2026-01-01, 51 days ago', 'On 2026-03-02 GitHub switches off', 'push one commit to `roadmap`', 'git commit --allow-empty', 'gh workflow enable upstream-watch.yml --repo someone/OpenDoc-Desktop']) {
    assert.ok(due.body.includes(fact), fact);
  }
  assert.ok(!due.body.includes(String.fromCodePoint(0x2014)));
  assert.doesNotMatch(due.title, /^\[upstream-watch\]|^\[electron\]/, 'the other jobs\' issues are told apart by their titles');
  assert.throws(() => keepalive({ newest: '' }), /is not a date/);
});

test('one issue per quiet spell: an open one is rewritten, a closed one stays closed, a later spell gets its own', () => {
  const now = after(55);
  assert.deepEqual(answer(keepalive({ newest, now, issues: [{ number: 7, title, state: 'OPEN' }] })), ['update', [7]]);
  assert.deepEqual(answer(keepalive({ newest, now, issues: [{ number: 7, title, state: 'CLOSED' }] })), ['none', []]);
  assert.deepEqual(answer(keepalive({ newest, now, issues: [{ number: 3, title: `${TITLE_START}2025-07-01`, state: 'CLOSED' }] })), ['create', []]);
});

test('an issue another person opened under that title neither hides the warning nor gets rewritten or closed', () => {
  const by = (login, is_bot, state) => [{ number: 9, title, state, author: { login, is_bot } }];
  for (const state of ['OPEN', 'CLOSED']) assert.deepEqual(answer(keepalive({ newest, now: after(55), owner: 'someone', issues: by('stranger', false, state) })), ['create', []], state);
  assert.deepEqual(answer(keepalive({ newest, now: after(1), owner: 'someone', issues: by('stranger', false, 'OPEN') })), ['none', []]);
  for (const [login, isBot] of [['app/github-actions', true], ['someone', false]]) {
    assert.deepEqual(answer(keepalive({ newest, now: after(55), owner: 'someone', issues: by(login, isBot, 'OPEN') })), ['update', [9]], login);
  }
});

test('past the sixtieth day, with the run still going, the text does not announce a day that is gone', () => {
  assert.match(keepalive({ newest, now: after(59) }).body, /On 2026-03-02 GitHub switches off/);
  const late = keepalive({ newest, now: after(75) });
  assert.equal(late.title, title, 'the same quiet spell keeps its one issue');
  assert.doesNotMatch(late.body, /On 2026-03-02 GitHub switches off/);
  assert.match(late.body, /75 days ago\. GitHub disables scheduled workflows after 60 days without activity\. The daily upstream check still ran today/);
});

test('a commit that arrives closes the open warning and leaves every other issue alone', () => {
  const issues = [{ number: 7, title, state: 'OPEN' }, { number: 6, title, state: 'CLOSED' }, { number: 9, title: '[electron] Electron 45.3.3 is behind the 45.x line', state: 'OPEN' }];
  assert.deepEqual(answer(keepalive({ newest, now: after(1), issues })), ['close', [7]]);
});

test('the workflow: enabling needs actions: write and nothing else, both jobs run on the schedule only and cannot turn a run red', () => {
  const { keepalive: enable, quiet, ...others } = workflow.jobs;
  assert.deepEqual(enable.permissions, { actions: 'write' });
  assert.deepEqual(quiet.permissions, { contents: 'read', issues: 'write' });
  for (const job of [enable, quiet]) {
    assert.equal(job.if, "github.event_name == 'schedule'");
    assert.equal(job['continue-on-error'], true);
    assert.equal(job.needs, undefined);
    for (const step of job.steps) if (step.uses) assert.match(step.uses, /@[0-9a-f]{40}$/);
  }
  // Asking for another try (machines.test.mjs) is the only other job that may change anything about a run; finish only reads them.
  assert.deepEqual(Object.entries(others).filter(([, job]) => job.permissions?.actions).map(([name, job]) => `${name} ${job.permissions.actions}`), ['finish read', 'again write']);
  assert.match(enable.steps[0].run, /gh api --method PUT "repos\/\$GITHUB_REPOSITORY\/actions\/workflows\/upstream-watch\.yml\/enable"/);
});

test('the workflow\'s own shell, with a stand-in gh: each answer of the script becomes the right gh command', (t) => {
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'opendoc-keepalive-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const calls = path.join(scratch, 'calls');
  writeFileSync(path.join(scratch, 'gh'), `#!/bin/sh\necho "$@" >> '${calls}'\n`);
  chmodSync(path.join(scratch, 'gh'), 0o755);
  const [, , check, act] = workflow.jobs.quiet.steps;
  assert.equal(act.if, "steps.check.outputs.action != 'none'");
  assert.match(check.run, /gh issue list .*--state all .*--json number,title,state,author/);
  for (const argument of ['--newest "$(git log -1 --format=%cI)"', '--branch "$BRANCH"']) assert.ok(check.run.includes(argument), argument);

  // The script as the first step runs it, then the second step's shell with that step's outputs: what gh was asked to do.
  const play = (issues, days) => {
    const outputs = path.join(scratch, 'outputs');
    writeFileSync(outputs, '');
    writeFileSync(calls, '');
    writeFileSync(path.join(scratch, 'issues.json'), JSON.stringify(issues));
    const run = spawnSync(process.execPath, [script, '--newest', newest, '--now', after(days), '--issues', path.join(scratch, 'issues.json'), '--out', path.join(scratch, 'quiet-issue.md')], { encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: outputs } });
    assert.equal(run.status, 0, run.stderr);
    const made = Object.fromEntries(readFileSync(outputs, 'utf8').trim().split('\n').map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
    if (made.action === 'none') return '';
    const env = { PATH: `${scratch}${path.delimiter}${process.env.PATH}`, RUNNER_TEMP: scratch, GITHUB_REPOSITORY: 'o/r', ACTION: made.action, TITLE: made.title, NUMBERS: made.numbers };
    const shell = spawnSync('bash', ['-c', act.run], { encoding: 'utf8', env });
    assert.equal(shell.status, 0, shell.stderr);
    return readFileSync(calls, 'utf8').trim();
  };

  assert.equal(play([], 51), `issue create --repo o/r --title ${title} --body-file ${scratch}/quiet-issue.md`);
  assert.equal(play([{ number: 7, title, state: 'OPEN' }], 52), `issue edit 7 --repo o/r --body-file ${scratch}/quiet-issue.md`);
  const closed = play([{ number: 7, title, state: 'OPEN' }, { number: 8, title: `${TITLE_START}2025-01-01`, state: 'OPEN' }], 2);
  assert.deepEqual(closed.split('\n').map((line) => line.split(' ').slice(0, 3).join(' ')), ['issue close 7', 'issue close 8']);
  assert.equal(play([], 2), '');
});
