// The libraries in the runtime: how old a version has to be, what happens when something asks for a newer one, and the list of what changed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changedLibraries, changesAsMarkdown, tooNew, writeLock } from '../../runtime/libraries.mjs';

const refusal = (what) => `npm error code ETARGET\nnpm error notarget No matching version found for ${what} with a date before 12/24/2026, 3:00:00 PM.\nnpm error notarget In most cases you or one of your dependencies are requesting a package version that doesn't exist.\n`;

test('npm says which library has no version that is old enough', () => {
  assert.equal(tooNew(refusal('ws@^8.30.0')), 'ws');
  assert.equal(tooNew(refusal('@base-ui/react@>=1.8.0 <2')), '@base-ui/react');
  assert.equal(tooNew('npm error code ENOVERSIONS\nnpm error No versions available for left-pad\n'), 'left-pad');
  // A version that does not exist at all, and any other failure, are not about age.
  assert.equal(tooNew("npm error notarget No matching version found for ws@^99.0.0.\n"), null);
  assert.equal(tooNew('npm error code ENOTFOUND\nnpm error network request to https://registry.npmjs.org/ws failed\n'), null);
});

/** npm as a list of answers: what it is asked is kept. */
function scripted(...answers) {
  const calls = [];
  const npm = (args, cwd) => { calls.push({ args, cwd }); const output = answers.shift() ?? ''; return { status: output ? 1 : 0, output }; };
  return { npm, calls, limits: () => calls.map(({ args }) => args.at(-1)) };
}
const [folder, commitDate] = ['/runtime', '2026-12-31T14:51:46+03:00'];

test('a version has to be out for seven days, counted from the commit and not from the clock', () => {
  const { npm, calls } = scripted();
  assert.deepEqual(writeLock({ folder, commitDate, npm }), { before: '2026-12-24T11:51:46.000Z', days: 7, asked: [] });
  assert.deepEqual(calls, [{ args: ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund', '--before=2026-12-24T11:51:46.000Z'], cwd: folder }]);
  assert.throws(() => writeLock({ folder, commitDate: '', npm }), /Not a date/);
});

test('where something asks for a newer version, all wait a day less until it can be had', () => {
  const { npm, limits } = scripted(refusal('react@19.3.0'), refusal('react@19.3.0'), refusal('scheduler@^0.28.0'));
  assert.deepEqual(writeLock({ folder, commitDate, npm }), { before: '2026-12-27T11:51:46.000Z', days: 4, asked: ['react', 'scheduler'] });
  assert.deepEqual(limits(), [24, 25, 26, 27].map((day) => `--before=2026-12-${day}T11:51:46.000Z`));
});

test('no version from after the commit is taken, and any other failure of npm ends the build with what npm said', () => {
  const never = scripted(...Array(20).fill(refusal('react@19.3.0')));
  assert.throws(() => writeLock({ folder, commitDate, npm: never.npm }), /as they were when this commit was made:[^]*react@19\.3\.0/);
  assert.equal(never.limits().at(-1), '--before=2026-12-31T11:51:46.000Z');
  const offline = scripted('npm error code ENOTFOUND');
  assert.throws(() => writeLock({ folder, commitDate, npm: offline.npm }), /ENOTFOUND/);
  assert.equal(offline.calls.length, 1);
});

test('the list names what changed, came and went, and neither the runtime itself nor OpenDoc', () => {
  const last = { packages: {
    '': { version: '0.6.1' }, 'node_modules/opendoc': { version: '0.6.1' }, 'node_modules/vfile': { version: '6.0.3' }, 'node_modules/tsx': { version: '4.21.0' },
    'node_modules/gone': { version: '1.0.0' }, 'node_modules/@types/node': { version: '22.19.1' }, 'node_modules/twice': { version: '2.0.0' }, 'node_modules/a/node_modules/twice': { version: '1.0.0' },
  } };
  const next = { packages: {
    '': { version: '0.6.2' }, 'node_modules/opendoc': { version: '0.6.2' }, 'node_modules/vfile': { version: '6.0.4' }, 'node_modules/tsx': { version: '4.21.0' },
    'node_modules/@types/node': { version: '22.19.1' }, 'node_modules/twice': { version: '2.0.0' }, 'node_modules/new': { version: '1.0.0' },
  } };
  const changes = changedLibraries(last, next);
  assert.deepEqual(changes, [{ name: 'gone', from: '1.0.0', to: null }, { name: 'new', from: null, to: '1.0.0' }, { name: 'twice', from: '1.0.0, 2.0.0', to: '2.0.0' }, { name: 'vfile', from: '6.0.3', to: '6.0.4' }]);
  assert.match(changesAsMarkdown(changes), /\| vfile \| 6\.0\.3 \| 6\.0\.4 \|\n$/);
  assert.match(changesAsMarkdown(changes), /\| gone \| 1\.0\.0 \| none \|/);
  assert.match(changesAsMarkdown(changedLibraries(last, last)), /The same versions\./);
});
