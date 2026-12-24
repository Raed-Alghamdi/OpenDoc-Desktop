// A release must not wait for a person because GitHub had no Mac (desktop/release/machines.mjs, the waiting outcome of decide.mjs,
// upstream-watch.yml's finish and again jobs and ask-again.yml). The job lists are real answers of GitHub's API, trimmed
// (machines.fixtures.json). The story at the end runs the workflows' own shell against a stand-in gh and a scratch repository.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { decideRelease, finalReport, leftovers, noticeTitle, planWatch } from '../../release/decide.mjs';
import { askAgain, jobsVerdict, missingMachine, readJobs, TRIES, watchVerdict } from '../../release/machines.mjs';
import { desktop, readYaml } from './builder-support.mjs';

const real = JSON.parse(readFileSync(fileURLToPath(new URL('machines.fixtures.json', import.meta.url)), 'utf8'));
const workflows = path.join(desktop, '..', '.github', 'workflows');
const [watch, ask, desktopYml, verifyYml] = ['upstream-watch.yml', 'ask-again.yml', 'desktop.yml', 'verify.yml'].map((name) => readYaml(path.join(workflows, name)));

// Jobs in the shapes GitHub gave, under any name.
const dropped = real.dropped.jobs.jobs.find((job) => job.name === 'mac');
const green = real.dropped.jobs.jobs.find((job) => job.name === 'linux');
const retired = real.pools.jobs.find((job) => job.name === 'probe (macos-14)');
const shapes = {
  ok: green,
  dropped,
  retired,
  red: { ...green, conclusion: 'failure' },
  // a step ran out of its time on a machine it had
  timedOut: { ...green, conclusion: 'cancelled', labels: ['macos-latest'] },
  // cancelled by a newer push or a person after five minutes of waiting
  replaced: { ...dropped, completed_at: new Date(Date.parse(dropped.started_at) + 5 * 60 * 1000).toISOString() },
  skipped: real.dropped.jobs.jobs.find((job) => job.name === 'release'),
};
const job = (name, shape, more = {}) => ({ ...shapes[shape], name, labels: /mac/.test(name) ? ['macos-latest'] : ['ubuntu-latest'], ...more });
// One try of the watch, as its finish job lists it: the called workflows' jobs, and the watch's own.
const tryOfWatch = ({ mac = 'ok', verifyMac = 'ok', linux = 'ok', verifyLinux = 'ok' } = {}) => [
  job('prepare', 'ok'),
  job('verify / verify (ubuntu-latest)', verifyLinux),
  job('verify / verify (macos-latest)', verifyMac),
  job('desktop / linux', linux),
  job('desktop / integrations', 'ok'),
  job('desktop / mac', mac),
  job('desktop / release', linux === 'ok' && mac === 'ok' ? 'ok' : 'skipped'),
  job('finish', 'ok', { status: 'in_progress', conclusion: null }),
];
// GitHub's word for a whole called workflow.
const resultOf = (jobs, name) => {
  const found = jobs.filter((each) => each.name.startsWith(`${name} / `)).map((each) => each.conclusion);
  return found.includes('failure') ? 'failure' : found.includes('cancelled') ? 'cancelled' : 'success';
};
const results = (jobs) => ({ verify: resultOf(jobs, 'verify'), desktop: resultOf(jobs, 'desktop') });

test('a missing machine is told apart by what GitHub reports: cancelled, no runner, no steps, and ten minutes of waiting', () => {
  assert.equal(missingMachine(dropped), true);
  assert.deepEqual(real.pools.jobs.map((each) => [each.name.slice(7, -1), missingMachine(each)]), [
    ['macos-latest', true], ['macos-26', true], ['macos-15-intel', false], ['macos-14', false], ['macos-15', false]]);
  for (const name of ['retired', 'replaced', 'red', 'timedOut', 'ok', 'skipped']) assert.equal(missingMachine(shapes[name]), false, name);
  assert.equal(missingMachine({ ...dropped, runner_id: null }), false);
  assert.equal(missingMachine({ ...dropped, steps: undefined }), false);
  assert.equal(missingMachine({ ...dropped, completed_at: '' }), false);
});

test('a list of jobs is green, only missing machines, or red', () => {
  assert.equal(jobsVerdict(real.dropped.jobs.jobs), 'waiting');
  for (const answer of [real.fiveTries.first, real.fiveTries.second]) assert.equal(jobsVerdict(answer.jobs), 'waiting');
  assert.equal(jobsVerdict(real.fiveTries.last.jobs), 'green');
  assert.equal(jobsVerdict(real.pools.jobs), 'red', 'the retired label among dropped jobs');
  assert.equal(jobsVerdict([]), 'red', 'no list says nothing');
  assert.equal(jobsVerdict([...real.dropped.jobs.jobs, job('other', 'red')]), 'red');
  assert.equal(jobsVerdict([job('a', 'ok', { status: 'in_progress', conclusion: null })]), 'red');
});

test('a list of jobs that is not whole, or not a list, is refused', () => {
  const { jobs } = real.dropped.jobs;
  assert.equal(readJobs(real.dropped.jobs).length, 4);
  assert.equal(readJobs([{ total_count: 4, jobs: jobs.slice(0, 3) }, { total_count: 4, jobs: jobs.slice(3) }]).length, 4);
  for (const answer of [[{ total_count: 4, jobs: jobs.slice(0, 3) }], { message: 'Not Found' }, [], [{ total_count: 1 }], null]) assert.throws(() => readJobs(answer), JSON.stringify(answer));
});

test('the watch looks at the two called workflows only, and needs GitHub’s results to agree', () => {
  const verdict = (jobs, given = results(jobs)) => watchVerdict(jobs, given).machines;
  assert.equal(verdict(tryOfWatch()), 'green');
  assert.equal(verdict(tryOfWatch({ mac: 'dropped', verifyMac: 'dropped' })), 'waiting');
  assert.equal(verdict(tryOfWatch({ mac: 'dropped' })), 'waiting', 'only desktop lacked one');
  assert.equal(verdict(tryOfWatch({ verifyMac: 'dropped' })), 'waiting', 'only verify lacked one');
  for (const wrong of ['red', 'retired', 'replaced', 'timedOut']) {
    assert.equal(verdict(tryOfWatch({ mac: wrong })), 'red', wrong);
    assert.equal(verdict(tryOfWatch({ mac: 'dropped', verifyLinux: wrong })), 'red', `${wrong} beside a missing machine`);
  }
  // Nothing in the list for a workflow that did not succeed (it never started), and a list that says otherwise than GitHub.
  const noVerify = tryOfWatch({ mac: 'dropped' }).filter((each) => !each.name.startsWith('verify'));
  assert.equal(verdict(noVerify, { verify: 'failure', desktop: 'cancelled' }), 'red');
  assert.equal(verdict(tryOfWatch({ mac: 'dropped' }), { verify: 'failure', desktop: 'cancelled' }), 'red');
  assert.equal(watchVerdict(tryOfWatch({ mac: 'dropped' }), { verify: 'success', desktop: 'cancelled' }).mac, true);
  assert.equal(watchVerdict(tryOfWatch({ linux: 'dropped' }), { verify: 'success', desktop: 'cancelled' }).mac, false);
  // What `needs` said about a job that got no machine in run 51552936420, while the list said "cancelled". GitHub's documentation has no such word.
  assert.deepEqual(watchVerdict(tryOfWatch({ mac: 'dropped' }), { verify: 'success', desktop: 'abandoned' }), { machines: 'waiting', mac: true });
});

const release = (input) => decideRelease({ version: '0.6.2', build: 1, kind: 'patch', gate: 'true', verify: 'success', desktop: 'cancelled', minorPublished: true, machines: 'waiting', ...input });

test('waiting moves and publishes nothing, is no failure, and asks again while there are tries', () => {
  for (const kind of ['patch', 'minor', 'rebuild', 'hand-merged']) {
    const decision = release({ kind, attempt: 3 });
    assert.deepEqual([decision.outcome, decision.release, decision.publish, decision.promote, decision.fail, decision.again], ['waiting', 'none', false, false, false, true], kind);
  }
  assert.equal(release({ attempt: TRIES - 1 }).again, true);
  assert.equal(release({ attempt: TRIES }).again, false);
  assert.equal(release({ attempt: TRIES + 1 }).again, false, 'a person re-ran it after the last one');
  // The installers are there and only verify lacked its Mac: not a draft that waits for the owner.
  assert.equal(release({ verify: 'cancelled', desktop: 'success' }).outcome, 'waiting');
  for (const kind of ['conflict', 'stopped']) assert.equal(release({ kind }).outcome, 'stopped', kind);
  assert.equal(release({ machines: 'red' }).outcome, 'stopped');
});

test('nothing but a patch with a green run and the gate on ever publishes, whatever the list of jobs says (every combination)', () => {
  const states = ['success', 'failure', 'cancelled', 'skipped', 'abandoned'];
  for (const kind of ['patch', 'minor', 'rebuild', 'hand-merged', 'conflict']) for (const gate of ['true', 'false', '']) for (const verify of states) for (const desktopResult of states) {
    for (const machines of ['waiting', 'green', 'red', undefined]) for (const minorOut of [true, false]) {
      const decision = release({ kind, gate, verify, desktop: desktopResult, machines, minorPublished: minorOut });
      const expected = kind === 'patch' && gate === 'true' && verify === 'success' && desktopResult === 'success' && minorOut && machines !== 'waiting';
      const told = JSON.stringify({ kind, gate, verify, desktopResult, machines, minorOut });
      assert.equal(decision.publish, expected, told);
      if (decision.promote) assert.ok(verify === 'success' && desktopResult === 'success' && machines !== 'waiting', told);
    }
  }
});

const url = 'https://github.com/owner/OpenDoc-Desktop/actions/runs/7';
const told = (decision, more = {}) => finalReport(decision, { owner: 'owner', runUrl: url, ...more });
const notice = (version, more = {}) => ({ number: 40, title: noticeTitle(version), state: 'OPEN', author: { login: 'app/github-actions', is_bot: true }, ...more });

test('while tries are left nobody is told: one sentence for the summary', () => {
  const report = told(release({ attempt: 3 }));
  assert.deepEqual([report.issue, report.again, report.fail, report.published], ['none', true, false, false]);
  assert.equal(report.body, `No Mac was free. This run asks again by itself; that was try 3 of ${TRIES}.\n`);
  assert.match(told(release({ attempt: 3, mac: false })).body, /^No machine was free/);
});

test('when the tries are used up the owner is told once per version, in plain words, and the daily run is not held back', () => {
  const report = told(release({ attempt: TRIES }));
  assert.deepEqual([report.issue, report.again, report.fail, report.title], ['notice', false, false, '[upstream-watch] OpenDoc 0.6.2 is waiting for a Mac']);
  for (const fact of ['@owner', 'Nothing is wrong with OpenDoc 0.6.2', 'You do not need to do anything', `In ${TRIES} tries`, 'the next daily check starts again',
    'closes itself', 'Re-run failed jobs', 'mailed you that this run failed', `Run: ${url}`]) assert.ok(report.body.includes(fact), fact);
  assert.doesNotMatch(report.body, /draft release/);
  assert.match(told(release({ attempt: TRIES, verify: 'cancelled', desktop: 'success' })).body, /draft release for 0\.6\.2 may already be listed\. Leave it/);
  assert.ok(!report.body.includes(String.fromCodePoint(0x2014)));
  assert.equal(planWatch({ targetVersion: '0.6.1', upstreamVersion: '0.6.2', issues: [notice('0.6.2')] }).action, 'merge');
  assert.equal(told(release({ attempt: TRIES }), { issues: [notice('0.6.2')] }).issue, 'none');
  assert.equal(told(release({ attempt: TRIES }), { issues: [notice('0.6.2', { state: 'CLOSED' })] }).issue, 'none', 'said once');
  const stranger = notice('0.6.2', { author: { login: 'stranger', is_bot: false } });
  assert.deepEqual([told(release({ attempt: TRIES }), { issues: [stranger] }).issue, told(release({ attempt: TRIES }), { issues: [stranger] }).close], ['notice', []]);
});

test('a run that a person started makes no promise about a daily run', () => {
  for (const input of [{ kind: 'rebuild' }, { kind: 'hand-merged' }, { rehearsal: true }]) {
    const report = told(release({ attempt: TRIES, ...input }));
    assert.equal(report.issue, 'notice');
    assert.doesNotMatch(report.body, /daily|do not need to do anything|goes on by itself/, JSON.stringify(input));
    assert.match(report.body, /started by hand[^]*To try again[^]*Re-run failed jobs/);
  }
  assert.equal(told(release({ attempt: TRIES, rehearsal: true })).title, '[upstream-watch][rehearsal] OpenDoc 0.6.2 is waiting for a Mac');
});

test('every other outcome for that version or a later one closes the notice, and so does a newer version that waits', () => {
  const issues = [notice('0.6.2'), notice('0.6.1', { number: 39 }), notice('0.6.3', { number: 41 }),
    { number: 12, title: '[upstream-watch][rehearsal] OpenDoc 0.6.2 is waiting for a Mac', state: 'OPEN' }, { number: 13, title: '[upstream-watch] OpenDoc 0.6.2: draft waiting for you', state: 'OPEN' }];
  const closes = (decision) => told(decision, { issues, promotion: 'success', publication: 'success' }).close;
  const through = release({ machines: 'green', verify: 'success', desktop: 'success' });
  assert.deepEqual(closes(through), [40, 39], 'published');
  assert.deepEqual(closes({ ...through, ...release({ machines: 'red', desktop: 'failure' }) }), [40, 39], 'red');
  assert.deepEqual(closes(release({ machines: undefined, kind: 'minor', verify: 'success', desktop: 'success' })), [40, 39], 'a draft');
  assert.deepEqual(closes(release({ kind: 'conflict' })), [40, 39], 'a conflict');
  assert.deepEqual(closes(release({ attempt: 2 })), [39], 'the same version still waits');
  assert.match(told(release({ attempt: 2 }), { issues }).closing, /OpenDoc 0\.6\.2 has taken its place/);
  assert.deepEqual(closes(release({ rehearsal: true, attempt: 2, version: '0.6.3' })), [12]);
});

test('candidate branches go once their version is in the branch: never a newer one, and a rehearsal only its own', () => {
  const refs = ['watch/v0.6.1-r3', 'watch/v0.6.2-r7', 'watch/v0.6.2-r8', 'watch/v0.6.3-r9', 'watch/v0.10.0-r2', 'watch/mine', 'watch-rehearsal/v0.6.1-r4', 'watch-rehearsal/mirror-r4']
    .map((branch) => `0123456789\trefs/heads/${branch}`);
  assert.deepEqual(leftovers(refs, '0.6.2'), ['watch/v0.6.1-r3', 'watch/v0.6.2-r7', 'watch/v0.6.2-r8']);
  // A candidate's name carries the try; one without is from before it did.
  assert.deepEqual(leftovers(['x\trefs/heads/watch/v0.6.2-r7-2', 'x\trefs/heads/watch/v0.6.3-r9-1'], '0.6.2'), ['watch/v0.6.2-r7-2']);
  assert.deepEqual(leftovers(refs, '0.6.2', { rehearsal: true, own: 'watch-rehearsal/v0.6.2-r11' }), ['watch-rehearsal/v0.6.2-r11']);
  assert.deepEqual(leftovers(refs, '0.6.2', { rehearsal: true, own: '' }), []);
  assert.deepEqual(leftovers(refs, '0.6.2', { rehearsal: true, own: 'watch/v0.6.2-r7' }), []);
});

const run = (more = {}) => ({ ...real.dropped.run, ...more });
const asked = (input = {}) => askAgain({ run: run(), jobs: real.dropped.jobs.jobs, head: real.dropped.run.head_sha, runs: [run()], repository: 'owner/OpenDoc-Desktop', ...input });

test('the failed jobs are asked for again only when every condition holds', () => {
  assert.deepEqual(asked(), { action: 'ask', say: `Asked for the jobs that got no machine: that will be try 2 of ${TRIES}.` });
  assert.equal(asked({ attempt: '1' }).action, 'ask');
  const refused = (input, why) => { const answer = asked(input); assert.equal(answer.action, 'leave', why.source); assert.match(answer.say, why); };
  refused({ jobs: [...real.dropped.jobs.jobs, job('linux 2', 'red')] }, /something other than a missing machine/);
  refused({ jobs: [job('mac', 'retired')] }, /something other than a missing machine/);
  refused({ jobs: real.fiveTries.last.jobs }, /or nothing is/);
  // a newer push replaced it, or a person cancelled it, after GitHub had already dropped nothing
  refused({ run: run({ conclusion: 'cancelled' }) }, /ended as cancelled/);
  refused({ run: run({ status: 'in_progress', conclusion: null }) }, /has not ended/);
  refused({ run: run({ run_attempt: TRIES }) }, /tries are used up/);
  refused({ attempt: '1', run: run({ run_attempt: 2 }) }, /try 2 has been started meanwhile/);
  refused({ run: run({ head_repository: { full_name: 'stranger/OpenDoc-Desktop' } }) }, /another repository/);
  refused({ head: 'a'.repeat(40) }, /next has moved on/);
  refused({ head: undefined }, /has moved on/);
  refused({ run: run({ path: '.github/workflows/aur-bump.yml' }) }, /not a run of Desktop/);
  const watchRun = run({ path: '.github/workflows/upstream-watch.yml', head_branch: 'roadmap', run_number: 5 });
  assert.equal(asked({ run: watchRun, runs: [watchRun, run({ run_number: 4 })] }).action, 'ask');
  refused({ run: watchRun, runs: [run({ run_number: 6 }), watchRun] }, /newer run of the watch/);
  refused({ run: watchRun, runs: undefined }, /newer run/);
  assert.equal(asked({ runs: [run({ run_number: 999 })] }).action, 'ask', 'only the watch cares for newer runs');
  // The watch's side jobs are no part of a release.
  assert.equal(asked({ run: watchRun, runs: [watchRun], jobs: [...tryOfWatch({ mac: 'dropped' }).slice(0, -1), job('finish', 'ok'), job('electron', 'red'), job('again', 'red')] }).action, 'ask');
  refused({ run: watchRun, runs: [watchRun], jobs: [job('desktop / mac', 'dropped'), job('finish', 'red')] }, /something other than/);
});

test('the tries, the two Mac pools and the workflow files are in step', () => {
  const even = Array.from({ length: TRIES / 2 }, (_, index) => String(2 * index + 2));
  for (const expression of [desktopYml.jobs.mac['runs-on'], verifyYml.jobs.verify['runs-on']]) {
    assert.deepEqual(JSON.parse(/fromJSON\('([^']*)'\)/.exec(expression)[1]), even, expression);
    assert.match(expression, /contains\(fromJSON\('[^']*'\), github\.run_attempt\) && 'macos-15' \|\|/);
  }
  assert.match(desktopYml.jobs.mac['runs-on'], /\|\| 'macos-latest' \}\}$/);
  // The matrix keeps its value, so the job keeps its name and its longer time on either pool.
  assert.match(verifyYml.jobs.verify['runs-on'], /^\$\{\{ matrix\.os == 'macos-latest' && .*\|\| matrix\.os \}\}$/);
  assert.match(String(verifyYml.jobs.verify['timeout-minutes']), /matrix\.os == 'macos-latest' && 40/);
  assert.match(readFileSync(path.join(workflows, 'upstream-watch.yml'), 'utf8'), new RegExp(`Up to ${TRIES} tries`));
});

test('the workflows: what each may do, and that asking again runs no code of the run it looks at', () => {
  assert.equal(watch.jobs.finish.permissions.actions, 'read');
  assert.deepEqual(watch.jobs.again.permissions, { actions: 'write' });
  assert.deepEqual(watch.jobs.again.needs, ['prepare', 'finish']);
  assert.equal(watch.jobs.again.if, "always() && needs.finish.outputs.again == 'true'");
  assert.ok(watch.jobs.again.steps.every((step) => !step.uses), 'no checkout');
  assert.deepEqual(Object.keys(ask.on), ['workflow_dispatch']);
  assert.equal(ask.name, 'Ask again for a machine');
  assert.deepEqual(ask.permissions, { actions: 'write', contents: 'read' });
  const [checkout] = ask.jobs.ask.steps;
  assert.equal(checkout.with.ref, '${{ github.event.repository.default_branch }}');
  for (const step of ask.jobs.ask.steps) {
    if (step.uses) assert.match(step.uses, /@[0-9a-f]{40}$/);
    else assert.doesNotMatch(step.run, /\$\{\{/, 'inputs reach the shell through variables only');
  }
});

// The story. A stand-in for GitHub (gh, with its state in one file), a scratch repository as origin, and the steps of the workflows
// run as written, with their conditions.
const STAND_IN = `#!/usr/bin/env node
const fs = require('fs');
const file = process.env.STATE;
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
const args = process.argv.slice(2);
const after = (name) => args[args.indexOf(name) + 1];
const out = (value) => process.stdout.write(typeof value === 'string' ? value : JSON.stringify(value));
const save = () => fs.writeFileSync(file, JSON.stringify(state));
const [first, second] = args;
if (first === 'release' && second === 'list') out((state.published || []).join('\\n') + '\\n');
else if (first === 'release' && second === 'view' && args.includes('targetCommitish')) out(state.targets[args[2]] + '\\n');
else if (first === 'release' && state.refuse && args.includes('--draft=false')) process.exit(1);
else if (first === 'api') {
  const address = args.find((each) => each.startsWith('repos/'));
  if (args.includes('POST')) { state.log.push('rerun ' + address.split('/').slice(-2)[0]); state.run.run_attempt += 1; state.run.status = 'queued'; save(); }
  else if (/\\/attempts\\/\\d+\\/jobs/.test(address)) {
    const jobs = state.jobs[address.match(/attempts\\/(\\d+)/)[1]];
    if (!jobs || state.lost) process.exit(1);
    out([{ total_count: jobs.length, jobs: jobs.slice(0, 3) }, { total_count: jobs.length, jobs: jobs.slice(3) }]);
  } else if (address.includes('/commits/heads/')) out({ sha: state.head });
  else if (address.includes('/workflows/')) out({ workflow_runs: state.runs.concat([state.run]) });
  else if (/\\/actions\\/runs\\/\\d+$/.test(address)) out(state.run);
  else process.exit(1);
} else if (first === 'issue') {
  if (second === 'list') {
    // gh's --jq: the workflow's own expression, run by jq over the open issues.
    if (args.includes('--jq')) out(require('child_process').execFileSync('jq', ['-r', after('--jq')], { input: JSON.stringify(state.issues.filter((each) => each.state === 'OPEN')), encoding: 'utf8' }).trim());
    else out(state.issues);
  } else if (second === 'create') {
    const number = state.issues.length + 1;
    state.issues.push({ number, title: after('--title'), state: 'OPEN', author: { login: 'app/github-actions', is_bot: true }, body: fs.readFileSync(after('--body-file'), 'utf8') });
    state.log.push('issue create ' + number); save();
  } else if (second === 'close') { state.issues.find((each) => String(each.number) === args[2]).state = 'CLOSED'; state.log.push('issue close ' + args[2]); save(); }
  else { state.log.push('issue comment ' + args[2]); save(); }
} else if (first === 'release') { state.log.push('release ' + args.slice(1).filter((each) => !each.startsWith('/') && each !== '--notes-file' && each !== '--repo' && each !== 'o/r').join(' ')); save(); }
else if (first === 'workflow') { state.dispatched = Object.fromEntries(args.flatMap((each, index) => (args[index - 1] === '-f' ? [each.split('=')] : []))); state.log.push('dispatch ' + args[2]); save(); }
else process.exit(1);
`;

// The part of GitHub's expression language these steps use.
function evaluate(expression, context) {
  const code = expression.replace(/'[^']*'|\b(?:needs|steps|vars|github|runner|inputs)(?:\.[A-Za-z0-9_-]+)+/g,
    (found) => (found.startsWith("'") ? found : JSON.stringify(found.split('.').reduce((value, key) => value?.[key], context) ?? '')));
  return Function('always', `return (${code.replace(/==/g, '===').replace(/!=/g, '!==')});`)(() => true);
}
const fill = (text, context) => String(text).replace(/\$\{\{(.*?)\}\}/g, (all, expression) => String(evaluate(expression, context)));

// Runs a job's `run` steps as GitHub would: in order, each if its condition holds, stopping at a failure that is not to be passed by.
function play(steps, context, { env, cwd, temp }) {
  let failed = false;
  context.steps = {};
  for (const [index, step] of steps.entries()) {
    const wanted = step.if ? evaluate(step.if, context) : true;
    if (!step.run || !wanted || failed) continue;
    const outputs = path.join(temp, `outputs-${index}`);
    writeFileSync(outputs, '');
    const own = Object.fromEntries(Object.entries(step.env ?? {}).map(([name, value]) => [name, fill(value, context)]));
    const result = spawnSync('bash', ['-e', '-c', step.run], { cwd, encoding: 'utf8', env: { ...env, ...own, GITHUB_OUTPUT: outputs } });
    const made = Object.fromEntries(readFileSync(outputs, 'utf8').split('\n').filter(Boolean).map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
    if (step.id) context.steps[step.id] = { outputs: made, outcome: result.status === 0 ? 'success' : 'failure' };
    if (result.status !== 0 && !step['continue-on-error']) {
      failed = true;
      context.stderr = `${step.name}: ${result.stderr}`;
    }
  }
  return !failed;
}

function github(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'opendoc-machines-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  mkdirSync(bin);
  for (const [name, text] of [['gh', STAND_IN], ['sleep', '#!/bin/sh\n']]) {
    writeFileSync(path.join(bin, name), text);
    chmodSync(path.join(bin, name), 0o755);
  }
  const identity = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const git = (cwd, ...args) => {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...identity } });
    assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  };
  const origin = path.join(root, 'origin.git');
  const work = path.join(root, 'work');
  git(root, 'init', '--quiet', '--bare', '-b', 'roadmap', origin);
  git(root, 'clone', '--quiet', origin, work);
  git(work, 'checkout', '--quiet', '-B', 'roadmap');
  git(work, 'commit', '--quiet', '--allow-empty', '-m', 'roadmap');
  git(work, 'push', '--quiet', 'origin', 'roadmap');
  // A copy, not a link: a script run through a link does not take itself for the one that was run.
  cpSync(path.join(desktop, 'release'), path.join(work, 'desktop', 'release'), { recursive: true });
  const branches = () => git(origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').sort();

  const stateFile = path.join(root, 'state.json');
  const state = () => JSON.parse(readFileSync(stateFile, 'utf8'));
  const set = (more) => writeFileSync(stateFile, JSON.stringify({ ...(existsSync(stateFile) ? state() : { issues: [], log: [], runs: [] }), ...more }));
  set({});
  const base = { PATH: `${bin}${path.delimiter}${process.env.PATH}`, HOME: root, STATE: stateFile, GITHUB_REPOSITORY: 'o/r', ...identity };

  // A run of the watch: prepare has pushed its candidate and said what it is.
  let number = 0;
  const start = (version, { kind = 'patch' } = {}) => {
    number += 1;
    const id = String(1000 + number);
    const branch = `watch/v${version}-r${id}`;
    const head = git(work, 'ls-remote', 'origin', 'refs/heads/roadmap').split('\t')[0];
    const sha = git(work, 'commit-tree', `${head}^{tree}`, '-p', head, '-m', `merge ${version}`);
    git(work, 'push', '--quiet', 'origin', `${sha}:refs/heads/${branch}`);
    const prepare = { result: 'success', outputs: { action: 'check', kind, version, build: '1', tag: `desktop-v${version}-1`, rehearsal: 'false', candidate_branch: branch, candidate_sha: sha, minor_published: 'true' } };
    // Under each tag is the draft the newest run of that version built: desktop.yml replaces an earlier one.
    set({
      targets: { ...state().targets, [`desktop-v${version}-1`]: sha }, head, jobs: {}, dispatched: null, runs: state().run ? [...state().runs, state().run] : [],
      run: { id: Number(id), path: '.github/workflows/upstream-watch.yml', status: 'queued', conclusion: null, run_attempt: 1, run_number: number, workflow_id: 9, head_branch: 'roadmap', head_sha: head, repository: { full_name: 'o/r' }, head_repository: { full_name: 'o/r' } },
    });
    return { id, prepare, branch, sha };
  };

  let last = '';
  // One try of that run: the finish job, then the again job, then the run ends. `jobs` is what the try's jobs came to.
  const attempt = (made, jobs) => {
    const now = state();
    const number = now.run.run_attempt;
    set({ jobs: { ...now.jobs, [number]: jobs }, dispatched: null, log: [] });
    const temp = mkdtempSync(path.join(root, 'try-'));
    const context = {
      needs: { prepare: made.prepare, verify: { result: resultOf(jobs, 'verify') }, desktop: { result: resultOf(jobs, 'desktop') } },
      vars: { DESKTOP_AUTO_PUBLISH: 'true' }, inputs: {}, runner: { temp },
      github: { token: 'x', repository_owner: 'owner', server_url: 'https://github.com', repository: 'o/r', run_id: made.id },
    };
    const env = { ...base, RUNNER_TEMP: temp, GITHUB_RUN_ID: made.id, GITHUB_RUN_ATTEMPT: String(number), GITHUB_STEP_SUMMARY: path.join(temp, 'summary') };
    const own = Object.fromEntries(Object.entries(watch.jobs.finish.env).map(([name, value]) => [name, fill(value, context)]));
    const finish = play(watch.jobs.finish.steps, context, { env: { ...env, ...own }, cwd: work, temp });
    const written = path.join(temp, 'report', 'issue.md');
    last = existsSync(written) ? readFileSync(written, 'utf8') : '';
    const outputs = Object.fromEntries(Object.entries(watch.jobs.finish.outputs).map(([name, value]) => [name, fill(value, context)]));
    const problem = context.stderr;
    context.needs.finish = { outputs };
    if (evaluate(watch.jobs.again.if, context)) assert.ok(play(watch.jobs.again.steps, context, { env, cwd: work, temp }), context.stderr);
    set({ run: { ...state().run, status: 'completed', conclusion: jobs.some((each) => each.conclusion === 'cancelled' || each.conclusion === 'failure') ? 'failure' : 'success' } });
    return { finish, problem, outputs, summary: existsSync(env.GITHUB_STEP_SUMMARY) ? readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8') : '', log: state().log };
  };

  // ask-again.yml, as started by the watch or by a person.
  const askFor = (inputs = state().dispatched) => {
    assert.ok(inputs, 'nothing was started');
    set({ log: [] });
    const temp = mkdtempSync(path.join(root, 'ask-'));
    const context = { inputs: { try: '', ...inputs }, github: { token: 'x' }, needs: {} };
    // Listed as the try's jobs now stand: finish and again have ended.
    const now = state();
    const jobs = now.jobs[now.run.run_attempt]?.map((each) => (each.name === 'finish' ? job('finish', 'ok') : each));
    set({ jobs: { ...now.jobs, [now.run.run_attempt]: jobs } });
    const env = { ...base, RUNNER_TEMP: temp, GITHUB_STEP_SUMMARY: path.join(temp, 'summary') };
    assert.ok(play(ask.jobs.ask.steps, context, { env, cwd: work, temp }), context.stderr);
    return { say: readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8').trim(), log: state().log };
  };
  return { start, attempt, askFor, state, set, branches, git, work, origin, lastReport: () => last };
}

test('the story: no Mac at all, then one of two, then both: published, with nobody asked to do anything', (t) => {
  const gh = github(t);
  gh.git(gh.work, 'push', '--quiet', 'origin', 'roadmap:refs/heads/watch/v0.6.1-r3', 'roadmap:refs/heads/watch/v0.6.3-r9', 'roadmap:refs/heads/watch-rehearsal/v0.6.1-r4');
  const made = gh.start('0.6.2');

  const first = gh.attempt(made, tryOfWatch({ mac: 'dropped', verifyMac: 'dropped' }));
  assert.ok(first.finish, first.problem);
  assert.equal(first.summary.trim(), `No Mac was free. This run asks again by itself; that was try 1 of ${TRIES}.`);
  assert.deepEqual(first.log, ['dispatch ask-again.yml'], 'no notes, no issue, nothing published');
  assert.deepEqual([first.outputs.published, first.outputs.again], ['false', 'true']);
  assert.ok(gh.branches().includes(made.branch), 'the candidate is kept for the next try');
  assert.deepEqual(gh.state().dispatched, { run: made.id, try: '1' });
  assert.deepEqual(gh.askFor().log, [`rerun ${made.id}`]);

  const second = gh.attempt(made, tryOfWatch({ mac: 'dropped' }));
  assert.ok(second.finish, second.problem);
  assert.match(second.summary, /try 2 of/);
  assert.deepEqual(second.log, ['dispatch ask-again.yml']);
  assert.equal(gh.askFor().say, `Asked for the jobs that got no machine: that will be try 3 of ${TRIES}.`);

  const third = gh.attempt(made, tryOfWatch());
  assert.ok(third.finish, third.problem);
  assert.deepEqual([third.outputs.published, third.outputs.again], ['true', 'false']);
  assert.deepEqual(third.log, ['release edit desktop-v0.6.2-1', 'release edit desktop-v0.6.2-1 --draft=false --latest', 'issue create 1']);
  assert.equal(gh.state().issues[0].title, '[upstream-watch] OpenDoc 0.6.2 published');
  assert.equal(gh.git(gh.origin, 'rev-parse', 'refs/heads/roadmap'), made.sha, 'the merge moved into the branch');
  assert.deepEqual(gh.branches(), ['roadmap', 'watch-rehearsal/v0.6.1-r4', 'watch/v0.6.3-r9'], 'its candidate and the older one are gone');
});

test('the story: a day’s tries used up, one notice, and the next daily run gets through', (t) => {
  const gh = github(t);
  const made = gh.start('0.6.2');
  // Only verify lacks its Mac: the draft exists.
  const blocked = () => gh.attempt(made, tryOfWatch({ verifyMac: 'dropped' }));
  const first = blocked();
  assert.ok(first.finish, first.problem);
  assert.deepEqual(first.log, ['dispatch ask-again.yml']);
  // The tries between are the same as the first.
  gh.set({ run: { ...gh.state().run, run_attempt: TRIES } });
  const last = blocked();
  assert.ok(last.finish, last.problem);
  assert.deepEqual(last.log, ['issue create 1']);
  const [open] = gh.state().issues;
  assert.equal(open.title, noticeTitle('0.6.2'));
  assert.match(open.body, /draft release for 0\.6\.2 may already be listed/);
  assert.equal(gh.askFor({ run: made.id }).say, `Not asked again: all ${TRIES} tries are used up.`);
  // A person presses Re-run failed jobs, in vain: no second notice and no comment.
  gh.set({ run: { ...gh.state().run, run_attempt: TRIES + 1 } });
  assert.deepEqual(gh.attempt(made, tryOfWatch({ verifyMac: 'dropped' })).log, []);
  // The next day: the notice holds nothing back.
  assert.equal(planWatch({ targetVersion: '0.6.1', upstreamVersion: '0.6.2', issues: gh.state().issues }).action, 'merge');
  const next = gh.start('0.6.2');
  const through = gh.attempt(next, tryOfWatch());
  assert.ok(through.finish, through.problem);
  assert.ok(through.log.includes('issue close 1'), through.log.join());
  assert.equal(through.outputs.published, 'true');
  assert.deepEqual(gh.branches(), ['roadmap'], 'the candidate of the day before went with it');
});

test('the story: a real failure beside a missing machine, and a retired label, are reported as before and never asked again', (t) => {
  for (const [name, jobs, title] of [
    ['red', tryOfWatch({ mac: 'dropped', verifyLinux: 'red' }), '[upstream-watch] OpenDoc 0.6.2: a check is red, nothing published'],
    ['retired', tryOfWatch({ mac: 'retired' }), '[upstream-watch] OpenDoc 0.6.2: a check is red, nothing published'],
  ]) {
    const gh = github(t);
    const made = gh.start('0.6.2');
    const report = gh.attempt(made, jobs);
    assert.equal(report.finish, false, `${name}: finish is red`);
    assert.equal(report.outputs.again, 'false', name);
    assert.deepEqual(report.log, ['issue create 1'], name);
    assert.equal(gh.state().issues[0].title, title, name);
    assert.ok(gh.branches().includes(made.branch));
    assert.match(gh.askFor({ run: made.id }).say, /something other than a missing machine/, name);
    assert.deepEqual(gh.state().log, []);
  }
});

test('the story: a list of jobs that does not arrive is a red check, never a wait', (t) => {
  const gh = github(t);
  const made = gh.start('0.6.2');
  gh.set({ lost: true });
  const report = gh.attempt(made, tryOfWatch({ mac: 'dropped', verifyMac: 'dropped' }));
  assert.equal(report.outputs.again, 'false');
  assert.equal(report.finish, false);
  assert.equal(gh.state().issues[0].title, '[upstream-watch] OpenDoc 0.6.2: a check is red, nothing published');
});

test('the story: a newer push, a fork’s pull request and a newer OpenDoc are left alone', (t) => {
  const gh = github(t);
  const made = gh.start('0.6.2');
  gh.set({ run: { ...gh.state().run, run_attempt: TRIES } });
  gh.attempt(made, tryOfWatch({ mac: 'dropped' }));
  assert.equal(gh.state().issues.length, 1, 'the older version is waiting, and said so');
  const newer = gh.start('0.6.3');
  const report = gh.attempt(newer, tryOfWatch({ mac: 'dropped' }));
  assert.deepEqual(report.log, ['issue close 1', 'dispatch ask-again.yml'], 'a newer version has taken its place');

  const mine = gh.state();
  const older = { ...mine.run, id: Number(made.id), run_number: mine.run.run_number - 1 };
  gh.set({ run: older, runs: [mine.run], jobs: { 1: tryOfWatch({ mac: 'dropped' }) } });
  assert.equal(gh.askFor({ run: made.id }).say, 'Not asked again: there is a newer run of the watch.');
  gh.set({ run: mine.run, runs: [older], head: 'a'.repeat(40) });
  assert.equal(gh.askFor({ run: newer.id }).say, 'Not asked again: roadmap has moved on since this run.');
  gh.set({ head: mine.head, run: { ...mine.run, head_repository: { full_name: 'stranger/r' } } });
  assert.equal(gh.askFor({ run: newer.id }).say, 'Not asked again: the run is of code from another repository.');
  gh.set({ run: { ...mine.run, status: 'in_progress', conclusion: null, run_attempt: 2 }, jobs: { 2: tryOfWatch() } });
  assert.match(gh.askFor({ run: newer.id, try: '1' }).say, /try 2 has been started meanwhile/);
  assert.deepEqual(gh.state().log, [], 'nothing was asked for');
});

test('the story: a draft that another run built is neither published nor rewritten, and the report says why', (t) => {
  for (const kind of ['patch', 'rebuild']) {
    const gh = github(t);
    const made = gh.start('0.6.2', { kind });
    gh.set({ targets: { 'desktop-v0.6.2-1': 'b'.repeat(40) } });
    const run = gh.attempt(made, tryOfWatch());
    assert.equal(run.finish, false, `${kind}: finish is red`);
    assert.equal(run.outputs.published, 'false', kind);
    assert.deepEqual(run.log, ['issue create 1'], `${kind}: no notes, nothing published`);
    assert.equal(gh.state().issues[0].title, '[upstream-watch] OpenDoc 0.6.2: the draft is from another run, nothing published');
    assert.match(gh.lastReport(), /desktop-v0\.6\.2-1 was built by another run/);
    assert.match(gh.lastReport(), /do not publish the draft desktop-v0\.6\.2-1/);
    assert.doesNotMatch(gh.lastReport(), /one click/);
  }
});

test('the story: an old run that a person runs again never publishes over a newer release', (t) => {
  const gh = github(t);
  const old = gh.start('0.6.2');
  // Its merge moved into the branch, but publishing failed.
  gh.set({ refuse: true });
  assert.equal(gh.attempt(old, tryOfWatch()).outputs.published, 'false');
  const oldRun = gh.state().run;
  const newer = gh.start('0.6.3');
  gh.set({ refuse: false });
  assert.equal(gh.attempt(newer, tryOfWatch()).outputs.published, 'true');
  gh.set({ published: ['desktop-v0.6.3-1'], run: { ...oldRun, run_attempt: 2 } });
  const again = gh.attempt(old, tryOfWatch());
  assert.equal(again.outputs.published, 'false');
  assert.ok(!again.log.some((line) => line.includes('--draft=false')), again.log.join());
  const told = gh.state().issues.findLast((issue) => issue.title.startsWith('[upstream-watch] OpenDoc 0.6.2:'));
  assert.ok(!again.finish);
  assert.match(gh.lastReport(), /desktop-v0\.6\.3-1 is already out/);
  assert.doesNotMatch(gh.lastReport(), /one click/);
  assert.ok(told);
});

test('one notice per version, whatever the missing machine was, and a version that is none closes nothing', () => {
  const issues = [{ number: 7, title: noticeTitle('0.6.2'), state: 'CLOSED', author: { is_bot: true, login: 'app/github-actions' } }];
  const decision = decideRelease({ kind: 'patch', version: '0.6.2', build: 1, gate: 'true', verify: 'cancelled', desktop: 'success', machines: 'waiting', attempt: TRIES, mac: false });
  assert.equal(finalReport(decision, { issues }).issue, 'none');
  const open = [{ ...issues[0], state: 'OPEN' }];
  // upstream's version need not be x.y.z when the mirror push fails: the report must still be written.
  const stopped = decideRelease({ kind: 'stopped', version: '0.7.0-beta.1', build: 0 });
  assert.deepEqual(finalReport(stopped, { issues: open }).close, []);
  // A run that stopped had no machines to speak of.
  const conflict = decideRelease({ kind: 'conflict', version: '0.6.3', build: 0 });
  assert.deepEqual(finalReport(conflict, { issues: open }).close, [7]);
  assert.doesNotMatch(finalReport(conflict, { issues: open }).closing, /had its machines/);
});

test('the story: a stranger’s issue under the notice’s title does not keep the notice from being opened', (t) => {
  const gh = github(t);
  const made = gh.start('0.6.2');
  gh.set({ issues: [{ number: 1, title: noticeTitle('0.6.2'), state: 'OPEN', author: { login: 'stranger', is_bot: false } }], run: { ...gh.state().run, run_attempt: TRIES } });
  assert.deepEqual(gh.attempt(made, tryOfWatch({ mac: 'dropped' })).log, ['issue create 2']);
});
