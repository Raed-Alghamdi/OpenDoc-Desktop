// What CI's mac job proves, read from desktop.yml: the steps that only a Mac can run are there, in an order that keeps the test
// builds of the update run away from the release files.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { desktop, readYaml } from './builder-support.mjs';

const workflow = readYaml(path.join(desktop, '..', '.github', 'workflows', 'desktop.yml'));

test('the mac job builds, checks, starts the app and updates it for real, once, within its time', () => {
  const job = workflow.jobs.mac;
  assert.equal(job.strategy, undefined, 'one job, no matrix');
  const runs = job.steps.map((step) => step.run ?? step.uses);
  const at = (pattern) => {
    const found = runs.findIndex((run) => pattern.test(run));
    assert.notEqual(found, -1, `no step ${pattern}`);
    return found;
  };
  const order = [/dist\.mjs .*--mac zip dmg/, /check-packaged\.mjs --require mac --release/, /smoke\/run\.mjs/, /upload-artifact/, /shell\/updater\/mac-run\.mjs/].map(at);
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  for (const step of [order[2], order[4]]) assert.ok(job.steps[step]['timeout-minutes'] > 0, 'the steps that drive the app have their own limit');
  assert.ok(job['timeout-minutes'] >= job.steps[order[2]]['timeout-minutes'] + job.steps[order[4]]['timeout-minutes'] + 20);
});

test('the update run keeps its builds out of dist and refuses a machine it should not touch', () => {
  const script = readFileSync(path.join(desktop, 'tests', 'shell', 'updater', 'mac-run.mjs'), 'utf8');
  assert.match(script, /-c\.directories\.output=/);
  assert.match(script, /OPENDOC_DESKTOP_TEST_BUILD: '1'/);
  assert.match(script, /if \(process\.platform !== 'darwin'\) refuse/);
  assert.match(script, /if \(!process\.env\.CI && !values\['real-profile'\]\) refuse/);
});
